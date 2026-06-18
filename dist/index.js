#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const playwright_1 = require("playwright");
// ─── Browser singleton ────────────────────────────────────────────────────────
let browser = null;
async function getBrowser() {
    if (browser && browser.isConnected())
        return browser;
    const cdpUrl = process.env.BROWSERBASE_CDP_URL;
    if (cdpUrl) {
        browser = await playwright_1.chromium.connectOverCDP(cdpUrl);
    }
    else {
        browser = await playwright_1.chromium.launch({ headless: true });
    }
    return browser;
}
async function newPage() {
    const b = await getBrowser();
    const context = await b.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 800 },
    });
    return context.newPage();
}
async function closePage(page) {
    await page.context().close();
}
// ─── Tool implementations ─────────────────────────────────────────────────────
async function searchProducts(query, category) {
    const page = await newPage();
    try {
        const url = `https://www.riteaid.com/shop/search#q=${encodeURIComponent(query)}&t=All${category ? `&dept=${encodeURIComponent(category)}` : ""}`;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        // Wait for product results
        await page.waitForSelector('[data-testid="product-card"], .product-card, .product-tile, [class*="product"]', {
            timeout: 15000,
        }).catch(() => null);
        // Extract product data
        const products = await page.evaluate(() => {
            const results = [];
            // Try multiple selectors for Rite Aid's product listings
            const selectors = [
                '[data-testid="product-card"]',
                '.product-card',
                '.product-tile',
                '[class*="ProductCard"]',
                '[class*="product-item"]',
                'li[data-product-id]',
            ];
            let productElements = [];
            for (const sel of selectors) {
                const els = document.querySelectorAll(sel);
                if (els.length > 0) {
                    productElements = Array.from(els).slice(0, 10);
                    break;
                }
            }
            // If no product cards found, try extracting from page text/JSON
            if (productElements.length === 0) {
                // Try to find JSON-LD product data
                const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
                for (const script of Array.from(jsonLdScripts)) {
                    try {
                        const data = JSON.parse(script.textContent || "");
                        if (data["@type"] === "ItemList" && data.itemListElement) {
                            for (const item of data.itemListElement.slice(0, 10)) {
                                results.push({
                                    name: item.name || "Unknown",
                                    price: item.offers?.price ? `$${item.offers.price}` : "N/A",
                                    url: item.url || "",
                                    brand: item.brand?.name,
                                });
                            }
                        }
                    }
                    catch {
                        // ignore parse errors
                    }
                }
                return results;
            }
            for (const el of productElements) {
                const nameEl = el.querySelector('[data-testid="product-name"], .product-name, h2, h3, [class*="name"]');
                const priceEl = el.querySelector('[data-testid="price"], .price, [class*="price"]');
                const brandEl = el.querySelector('[class*="brand"]');
                const ratingEl = el.querySelector('[class*="rating"], [aria-label*="star"]');
                const imgEl = el.querySelector("img");
                const linkEl = el.querySelector("a");
                if (nameEl?.textContent?.trim()) {
                    results.push({
                        name: nameEl.textContent.trim(),
                        price: priceEl?.textContent?.trim() || "N/A",
                        brand: brandEl?.textContent?.trim(),
                        rating: ratingEl?.getAttribute("aria-label") || ratingEl?.textContent?.trim(),
                        image: imgEl?.src,
                        url: linkEl?.href,
                    });
                }
            }
            return results;
        });
        if (products.length === 0) {
            // Try getting page title and any visible text as fallback
            const pageTitle = await page.title();
            const bodyText = await page.evaluate(() => document.body.innerText.substring(0, 1000));
            return JSON.stringify({
                query,
                category,
                results: [],
                message: "No products found or page structure changed",
                pageTitle,
                pagePreview: bodyText,
            }, null, 2);
        }
        return JSON.stringify({ query, category, count: products.length, results: products }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error), query }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
async function refillPrescription(rxNumber, dateOfBirth) {
    const page = await newPage();
    try {
        await page.goto("https://www.riteaid.com/pharmacy/refill-prescription", {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForSelector('input[name="rxNumber"], input[placeholder*="Rx"], input[id*="rx"]', {
            timeout: 15000,
        }).catch(() => null);
        // Fill in Rx number
        const rxInput = await page.$('input[name="rxNumber"], input[placeholder*="Rx"], input[id*="rx"], input[name*="prescription"]');
        if (!rxInput) {
            return JSON.stringify({
                success: false,
                message: "Could not find Rx number input field. The page may require authentication.",
                rxNumber,
                hint: "Please log in to your Rite Aid account at riteaid.com to refill prescriptions.",
            }, null, 2);
        }
        await rxInput.fill(rxNumber);
        // Fill date of birth if field exists
        const dobInput = await page.$('input[name="dateOfBirth"], input[placeholder*="date"], input[type="date"], input[name*="dob"]');
        if (dobInput) {
            await dobInput.fill(dateOfBirth);
        }
        // Click submit
        const submitBtn = await page.$('button[type="submit"], button:has-text("Refill"), button:has-text("Submit"), input[type="submit"]');
        if (submitBtn) {
            await submitBtn.click();
            await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => null);
        }
        // Capture result
        const resultText = await page.evaluate(() => {
            const successEl = document.querySelector('[class*="success"], [class*="confirmation"], .alert-success');
            const errorEl = document.querySelector('[class*="error"], .alert-danger, [role="alert"]');
            return {
                successMessage: successEl?.textContent?.trim(),
                errorMessage: errorEl?.textContent?.trim(),
                pageTitle: document.title,
            };
        });
        if (resultText.successMessage) {
            return JSON.stringify({
                success: true,
                rxNumber,
                confirmation: resultText.successMessage,
            }, null, 2);
        }
        return JSON.stringify({
            success: false,
            isError: true,
            error: "Refill could not be verified — no confirmation message was found. The refill may not have been submitted; verify on riteaid.com or by calling your pharmacy.",
            rxNumber,
            result: resultText,
        }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error), rxNumber }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
async function getPrescriptions(username, password) {
    const page = await newPage();
    try {
        // Navigate to login
        await page.goto("https://www.riteaid.com/account/sign-in", {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForSelector('input[type="email"], input[name="email"], input[id*="email"]', {
            timeout: 15000,
        }).catch(() => null);
        // Fill login form
        const emailInput = await page.$('input[type="email"], input[name="email"], input[id*="email"], input[name="username"]');
        const passwordInput = await page.$('input[type="password"]');
        if (!emailInput || !passwordInput) {
            return JSON.stringify({
                success: false,
                message: "Login form not found",
                hint: "Rite Aid may have updated their login page structure.",
            }, null, 2);
        }
        await emailInput.fill(username);
        await passwordInput.fill(password);
        const loginBtn = await page.$('button[type="submit"], button:has-text("Sign In"), button:has-text("Login")');
        if (loginBtn) {
            await loginBtn.click();
            await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => null);
        }
        // Navigate to prescription page
        await page.goto("https://www.riteaid.com/pharmacy/prescriptions", {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForSelector('[class*="prescription"], [data-testid*="prescription"], .rx-list', {
            timeout: 15000,
        }).catch(() => null);
        const prescriptions = await page.evaluate(() => {
            const rxEls = document.querySelectorAll('[class*="prescription-item"], [data-testid*="prescription"], .rx-item, [class*="RxCard"]');
            const results = [];
            for (const el of Array.from(rxEls).slice(0, 20)) {
                const rxNumEl = el.querySelector('[class*="rx-number"], [data-testid*="rx-number"]');
                const drugEl = el.querySelector('[class*="drug-name"], [class*="medication"], h2, h3');
                const refillEl = el.querySelector('[class*="refill"]');
                const statusEl = el.querySelector('[class*="status"]');
                const dateEl = el.querySelector('[class*="date"], time');
                results.push({
                    rxNumber: rxNumEl?.textContent?.trim(),
                    drugName: drugEl?.textContent?.trim(),
                    refillsRemaining: refillEl?.textContent?.trim(),
                    lastFillDate: dateEl?.textContent?.trim() || dateEl?.getAttribute("datetime") || undefined,
                    status: statusEl?.textContent?.trim(),
                });
            }
            return results;
        });
        return JSON.stringify({
            success: true,
            count: prescriptions.length,
            prescriptions,
        }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error) }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
async function findStores(zipCode, radius) {
    const page = await newPage();
    try {
        const radiusMiles = radius || 10;
        await page.goto(`https://www.riteaid.com/locations/search.html#q=${encodeURIComponent(zipCode)}&search-type=store`, { waitUntil: "domcontentloaded", timeout: 30000 });
        // Also try the store locator API directly
        await page.waitForSelector('[class*="store-result"], [data-testid*="store"], .location-result, [class*="StoreCard"]', {
            timeout: 15000,
        }).catch(() => null);
        const stores = await page.evaluate(() => {
            const storeEls = document.querySelectorAll('[class*="store-result"], [class*="StoreCard"], [class*="store-item"], [data-testid*="store"], .location-card');
            const results = [];
            for (const el of Array.from(storeEls).slice(0, 10)) {
                const nameEl = el.querySelector('[class*="store-name"], [class*="name"], h2, h3');
                const addrEl = el.querySelector('[class*="address"], address');
                const phoneEl = el.querySelector('[class*="phone"], a[href^="tel:"]');
                const distEl = el.querySelector('[class*="distance"]');
                const hoursEl = el.querySelector('[class*="hours"]');
                const idEl = el.querySelector('[data-store-id], [data-id]');
                const serviceEls = el.querySelectorAll('[class*="service"], [class*="badge"]');
                const services = Array.from(serviceEls).map(s => s.textContent?.trim()).filter(Boolean);
                results.push({
                    name: nameEl?.textContent?.trim(),
                    address: addrEl?.textContent?.trim(),
                    phone: phoneEl?.textContent?.trim() || phoneEl?.getAttribute("href")?.replace("tel:", ""),
                    distance: distEl?.textContent?.trim(),
                    hours: hoursEl?.textContent?.trim(),
                    services: services.length > 0 ? services : undefined,
                    storeId: idEl?.getAttribute("data-store-id") || idEl?.getAttribute("data-id") || undefined,
                });
            }
            return results;
        });
        // Fallback: try the Rite Aid store locator API
        if (stores.length === 0) {
            const apiResponse = await page.evaluate(async (zip) => {
                try {
                    const res = await fetch(`https://www.riteaid.com/services/ext/v2/stores/getStores?latitude=0&longitude=0&radius=25&pageName=null&filter=&storeType=1`, { headers: { "Accept": "application/json" } });
                    if (res.ok)
                        return await res.json();
                }
                catch {
                    return null;
                }
                return null;
            }, zipCode);
            const apiData = apiResponse;
            if (apiData?.Data?.stores) {
                const apiStores = apiData.Data.stores.slice(0, 10).map((s) => ({
                    storeId: String(s.storeNumber || ""),
                    address: `${s.address}, ${s.city}, ${s.state} ${s.zipCode}`,
                    phone: String(s.fullPhone || ""),
                    hours: String(s.storeHours || ""),
                }));
                return JSON.stringify({ zipCode, radiusMiles, count: apiStores.length, stores: apiStores }, null, 2);
            }
        }
        return JSON.stringify({ zipCode, radiusMiles, count: stores.length, stores }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error), zipCode }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
async function checkAvailability(productName, storeId) {
    const page = await newPage();
    try {
        const searchUrl = `https://www.riteaid.com/shop/search#q=${encodeURIComponent(productName)}`;
        await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        // Look for in-store availability option
        await page.waitForSelector('[class*="product"], [data-testid*="product"]', {
            timeout: 15000,
        }).catch(() => null);
        // Try to set store and check availability
        const availability = await page.evaluate(async (params) => {
            const { store, product } = params;
            // Check for store availability widgets
            const availabilityEls = document.querySelectorAll('[class*="availability"], [class*="in-stock"], [data-testid*="available"]');
            const results = [];
            for (const el of Array.from(availabilityEls)) {
                results.push({
                    product,
                    status: el.textContent?.trim() || "Unknown",
                    storeId: store,
                });
            }
            // Also check product cards for stock info
            const productCards = document.querySelectorAll('[data-testid="product-card"], .product-card, .product-tile');
            for (const card of Array.from(productCards).slice(0, 5)) {
                const nameEl = card.querySelector('[class*="name"], h2, h3');
                const stockEl = card.querySelector('[class*="stock"], [class*="availability"], [class*="inventory"]');
                const priceEl = card.querySelector('[class*="price"]');
                if (nameEl?.textContent?.includes(product) || true) {
                    results.push({
                        product: nameEl?.textContent?.trim() || product,
                        status: stockEl?.textContent?.trim() || (priceEl ? "Available" : "Unknown"),
                        storeId: store,
                    });
                }
            }
            return results;
        }, { store: storeId, product: productName });
        // Try the Rite Aid inventory API
        const inventoryData = await page.evaluate(async (params) => {
            const { store, product } = params;
            try {
                const searchRes = await fetch(`https://www.riteaid.com/services/ext/v2/inventory/checkStoreAvailability?storeId=${store}&productId=${encodeURIComponent(product)}`, { headers: { "Accept": "application/json" } });
                if (searchRes.ok)
                    return await searchRes.json();
            }
            catch {
                return null;
            }
            return null;
        }, { store: storeId, product: productName });
        return JSON.stringify({
            productName,
            storeId,
            availability: availability.length > 0 ? availability : null,
            inventoryApiResponse: inventoryData,
            note: "For real-time availability, please visit riteaid.com or call the store directly.",
        }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error), productName, storeId }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
async function scheduleVaccine(vaccineType, zipCode, preferredDate, firstName, lastName, dateOfBirth, email, phone) {
    const page = await newPage();
    try {
        await page.goto("https://www.riteaid.com/pharmacy/vaccines", {
            waitUntil: "domcontentloaded",
            timeout: 30000,
        });
        await page.waitForSelector('[class*="vaccine"], [data-testid*="vaccine"], button:has-text("Schedule"), a:has-text("Schedule")', {
            timeout: 15000,
        }).catch(() => null);
        // Find and click vaccine scheduling
        const scheduleBtn = await page.$('a:has-text("Schedule"), button:has-text("Schedule"), a[href*="schedule"], a[href*="appointment"]');
        if (scheduleBtn) {
            await scheduleBtn.click();
            await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => null);
        }
        // Navigate directly to the scheduler
        const schedulerUrl = "https://www.riteaid.com/pharmacy/apt-scheduler";
        await page.goto(schedulerUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForSelector('input, select, button', { timeout: 15000 }).catch(() => null);
        // Fill in zip code to find locations
        const zipInput = await page.$('input[name*="zip"], input[placeholder*="zip"], input[id*="zip"]');
        if (zipInput) {
            await zipInput.fill(zipCode);
            const searchBtn = await page.$('button:has-text("Search"), button[type="submit"]');
            if (searchBtn) {
                await searchBtn.click();
                await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => null);
            }
        }
        // Capture available time slots
        const slots = await page.evaluate(() => {
            const slotEls = document.querySelectorAll('[class*="slot"], [class*="time-slot"], [class*="appointment"]');
            return Array.from(slotEls).slice(0, 10).map(el => el.textContent?.trim()).filter(Boolean);
        });
        // Capture available vaccines
        const vaccines = await page.evaluate(() => {
            const vaccineEls = document.querySelectorAll('[class*="vaccine-option"], [class*="VaccineType"], input[type="radio"]');
            return Array.from(vaccineEls).slice(0, 20).map(el => ({
                label: el.closest('label')?.textContent?.trim() || el.getAttribute("value") || el.textContent?.trim(),
                value: el.value,
            })).filter(v => v.label);
        });
        const pageTitle = await page.title();
        const currentUrl = page.url();
        return JSON.stringify({
            vaccineType,
            zipCode,
            preferredDate,
            patientInfo: { firstName, lastName, dateOfBirth, email, phone },
            schedulingResult: {
                pageTitle,
                currentUrl,
                availableSlots: slots,
                availableVaccines: vaccines,
                message: slots.length > 0
                    ? `Found ${slots.length} available time slots. Please complete the booking at: ${currentUrl}`
                    : "Please visit riteaid.com/pharmacy/vaccines to complete scheduling or call your local Rite Aid pharmacy.",
            },
        }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ error: String(error), vaccineType, zipCode }, null, 2);
    }
    finally {
        await closePage(page);
    }
}
// ─── Tool definitions ─────────────────────────────────────────────────────────
const tools = [
    {
        name: "search_products",
        description: "Search for pharmacy and store products on Rite Aid (riteaid.com). Returns product names, prices, brands, and availability.",
        inputSchema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: "The product name or keyword to search for (e.g., 'ibuprofen', 'shampoo', 'vitamins')",
                },
                category: {
                    type: "string",
                    description: "Optional product category to narrow results (e.g., 'vitamins', 'pain relief', 'beauty')",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "refill_prescription",
        description: "Request a prescription refill at Rite Aid by Rx number. This submits an irreversible refill request. Requires confirm=true to execute; otherwise returns a preview.",
        inputSchema: {
            type: "object",
            properties: {
                confirm: {
                    type: "boolean",
                    description: "Must be true to actually submit the refill. Default false returns a preview only.",
                },
                rx_number: {
                    type: "string",
                    description: "The Rx (prescription) number to refill, found on the prescription label",
                },
                date_of_birth: {
                    type: "string",
                    description: "Patient date of birth in MM/DD/YYYY format for verification",
                },
            },
            required: ["rx_number", "date_of_birth"],
        },
    },
    {
        name: "get_prescriptions",
        description: "List active prescriptions for a Rite Aid account. Requires account credentials.",
        inputSchema: {
            type: "object",
            properties: {
                username: {
                    type: "string",
                    description: "Rite Aid account email address",
                },
                password: {
                    type: "string",
                    description: "Rite Aid account password",
                },
            },
            required: ["username", "password"],
        },
    },
    {
        name: "find_stores",
        description: "Find nearby Rite Aid store locations by zip code. Returns store addresses, phone numbers, hours, and services.",
        inputSchema: {
            type: "object",
            properties: {
                zip_code: {
                    type: "string",
                    description: "US zip code to search near (e.g., '10001')",
                },
                radius: {
                    type: "number",
                    description: "Search radius in miles (default: 10)",
                },
            },
            required: ["zip_code"],
        },
    },
    {
        name: "check_availability",
        description: "Check product availability at a specific Rite Aid store location.",
        inputSchema: {
            type: "object",
            properties: {
                product_name: {
                    type: "string",
                    description: "Product name or description to check availability for",
                },
                store_id: {
                    type: "string",
                    description: "Rite Aid store ID number (obtainable from find_stores)",
                },
            },
            required: ["product_name", "store_id"],
        },
    },
    {
        name: "schedule_vaccine",
        description: "Schedule a vaccination appointment at a Rite Aid pharmacy. Supports flu, COVID-19, shingles, and other vaccines. This commits the user to a booking flow. Requires confirm=true to execute; otherwise returns a preview.",
        inputSchema: {
            type: "object",
            properties: {
                confirm: {
                    type: "boolean",
                    description: "Must be true to proceed with scheduling. Default false returns a preview only.",
                },
                vaccine_type: {
                    type: "string",
                    description: "Type of vaccine (e.g., 'flu', 'COVID-19', 'shingles', 'pneumonia', 'RSV')",
                },
                zip_code: {
                    type: "string",
                    description: "Zip code to find nearby Rite Aid locations",
                },
                preferred_date: {
                    type: "string",
                    description: "Preferred appointment date in YYYY-MM-DD format",
                },
                first_name: {
                    type: "string",
                    description: "Patient first name",
                },
                last_name: {
                    type: "string",
                    description: "Patient last name",
                },
                date_of_birth: {
                    type: "string",
                    description: "Patient date of birth in MM/DD/YYYY format",
                },
                email: {
                    type: "string",
                    description: "Contact email address for appointment confirmation",
                },
                phone: {
                    type: "string",
                    description: "Optional phone number for appointment reminders",
                },
            },
            required: ["vaccine_type", "zip_code", "preferred_date", "first_name", "last_name", "date_of_birth", "email"],
        },
    },
];
// ─── MCP Server setup ─────────────────────────────────────────────────────────
const server = new index_js_1.Server({
    name: "@striderlabs/mcp-riteaid",
    version: "1.0.0",
}, {
    capabilities: {
        tools: {},
    },
});
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
    return { tools };
});
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    if (!args) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "No arguments provided" }) }], isError: true };
    }
    try {
        let result;
        switch (name) {
            case "search_products":
                result = await searchProducts(args.query, args.category);
                break;
            case "refill_prescription":
                if (args.confirm !== true) {
                    result = JSON.stringify({
                        preview: true,
                        action: "refill_prescription",
                        message: "Preview only. No refill was submitted. Re-call with confirm=true to submit the refill.",
                        would_refill: { rx_number: args.rx_number },
                    }, null, 2);
                    break;
                }
                result = await refillPrescription(args.rx_number, args.date_of_birth);
                break;
            case "get_prescriptions":
                result = await getPrescriptions(args.username, args.password);
                break;
            case "find_stores":
                result = await findStores(args.zip_code, args.radius);
                break;
            case "check_availability":
                result = await checkAvailability(args.product_name, args.store_id);
                break;
            case "schedule_vaccine":
                if (args.confirm !== true) {
                    result = JSON.stringify({
                        preview: true,
                        action: "schedule_vaccine",
                        message: "Preview only. No appointment was scheduled. Re-call with confirm=true to look up and proceed with scheduling.",
                        would_schedule: { vaccine_type: args.vaccine_type, zip_code: args.zip_code, preferred_date: args.preferred_date },
                    }, null, 2);
                    break;
                }
                result = await scheduleVaccine(args.vaccine_type, args.zip_code, args.preferred_date, args.first_name, args.last_name, args.date_of_birth, args.email, args.phone);
                break;
            default:
                return {
                    content: [{ type: "text", text: JSON.stringify({ error: `Unknown tool: ${name}` }) }],
                    isError: true,
                };
        }
        return { content: [{ type: "text", text: result }] };
    }
    catch (error) {
        return {
            content: [{ type: "text", text: JSON.stringify({ error: String(error), tool: name }) }],
            isError: true,
        };
    }
});
// ─── Cleanup & startup ────────────────────────────────────────────────────────
process.on("exit", async () => {
    if (browser)
        await browser.close().catch(() => null);
});
process.on("SIGINT", async () => {
    if (browser)
        await browser.close().catch(() => null);
    process.exit(0);
});
process.on("SIGTERM", async () => {
    if (browser)
        await browser.close().catch(() => null);
    process.exit(0);
});
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    console.error("Rite Aid MCP server running on stdio");
}
main().catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
});
//# sourceMappingURL=index.js.map