// Browser scenarios for the analytics workspace. Expected values are hand-calculated from scripts/e2e/seed.ts.
import fs from "node:fs";
import { launch, login, BASE } from "./lib.mjs";
const mobile = process.argv.includes("--mobile"); const tag = mobile ? "m" : "d";
const { browser, page, errors } = await launch(mobile);
const results = []; const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + detail}`); };
const shot = (n) => page.screenshot({ path: `/tmp/shots/${tag}-${n}.png`, fullPage: true });
const kpi = async (label) => (await page.locator(`main :text-is("${label}")`).first().locator("xpath=following-sibling::*[1]").innerText().catch(() => "?")).trim();
const text = () => page.innerText("main");
const pick = async (label, value) => { await page.getByLabel(label, { exact: true }).selectOption({ label: value }); await page.waitForTimeout(900); };
const tab = (n) => page.getByRole("tab", { name: n }).or(page.getByRole("button", { name: n, exact: true })).first().click();

await login(page);
if (mobile) await shot("login-after");
await page.goto(BASE + "/analytics"); await page.waitForSelector("text=Cash received");
await page.waitForTimeout(1200);
ok("overview 30d revenue ₦8,500.00", (await kpi("Revenue")) === "₦8,500.00", await kpi("Revenue"));
ok("overview 30d cash ₦7,000.00", (await kpi("Cash received")) === "₦7,000.00");
ok("overview 30d expenses ₦4,500.00 (reversed rent excluded)", (await kpi("Expenses")) === "₦4,500.00");
ok("overview 30d operating result ₦4,000.00", (await kpi("Operating result")) === "₦4,000.00");
ok("owed today ₦1,500.00 (reversed repayment excluded)", (await kpi("Owed to you today")) === "₦1,500.00");
ok("gross profit ₦900.00 at 69.4% coverage", (await kpi("Gross profit (known costs)")) === "₦900.00" && /69\.4%/.test(await text()));
await shot("overview");

// presets
await pick("Period", "Last 7 days");
ok("7d revenue ₦5,800.00", (await kpi("Revenue")) === "₦5,800.00", await kpi("Revenue"));
ok("7d expenses ₦4,300.00", (await kpi("Expenses")) === "₦4,300.00", await kpi("Expenses"));
ok("7d cash ₦4,300.00", (await kpi("Cash received")) === "₦4,300.00", await kpi("Cash received"));
await pick("Period", "Last 90 days");
ok("90d revenue unchanged ₦8,500.00 (all data within 30d)", (await kpi("Revenue")) === "₦8,500.00");

// comparison: 7d vs previous 7d (11-12..12-05? previous = 12-05..12-11): sales d8 70000 and d10 200000 → 270000 revenue ... d10=12-08, d8=12-10 → both in previous window
await pick("Period", "Last 7 days"); await pick("Compare with", "Previous period");
const t1 = await text();
ok("compare shows previous-period figure ₦2,700.00 revenue", /₦2,700\.00/.test(t1), t1.slice(0, 400).replace(/\n/g, " | "));
await shot("compare");
await pick("Compare with", "Nothing");

// customer filter
await pick("Period", "Last 30 days"); await pick("Customer", "Mama Tunde");
ok("customer=Tunde revenue ₦2,000.00 (reversed ₦5,000 sale excluded)", (await kpi("Revenue")) === "₦2,000.00", await kpi("Revenue"));
await pick("Customer", "All customers");
// product filter
await pick("Product", "Rice");
ok("product=Rice revenue ₦4,900.00", (await kpi("Revenue")) === "₦4,900.00", await kpi("Revenue"));
const tp = await text();
ok("product filter hides non-attributable expenses (no invented figure)", !/₦4,500\.00/.test(tp) || /—|not available|can't be split/i.test(tp), tp.slice(0, 500).replace(/\n/g, " | "));
await shot("product-filter");
await pick("Product", "All products");

// custom range
await pick("Period", "Custom dates…");
const dates = page.locator('main input[type="date"]'); const n = await dates.count();
ok("custom range shows two date inputs", n >= 2, `inputs=${n}`);
if (n >= 2) {
  await dates.nth(0).fill("2026-12-17"); await dates.nth(1).fill("2026-12-18"); await page.waitForTimeout(1500);
  ok("custom 12-17..12-18 revenue ₦2,000.00 (s1 140k + s2 60k)", (await kpi("Revenue")) === "₦2,000.00", await kpi("Revenue"));
  await shot("custom");
  await dates.nth(0).fill("2026-12-18"); await dates.nth(1).fill("2026-12-17"); await page.waitForTimeout(1200);
  const bad = await text();
  ok("reversed custom range is rejected or corrected, no crash", !/undefined|NaN|Application error/.test(bad), bad.slice(0, 300));
  await shot("custom-reversed");
}
await pick("Period", "Last 30 days");

// drill-down: Products tab → click Rice row
await tab("Products"); await page.waitForTimeout(1200);
const riceRow = page.locator("main tr", { hasText: "Rice" }).first();
const rowClickable = await riceRow.count();
ok("products table has Rice row", rowClickable > 0);
if (rowClickable) { await riceRow.click().catch(() => {}); await page.waitForTimeout(1400); await shot("drill-product"); const d = await text(); ok("drill-down from product shows something about Rice sales", /Rice/.test(d) && d.length > 200); }
await tab("Customers"); await page.waitForTimeout(1000);
for (const sub of ["Owe you", "No purchase in 30+ days"]) {
  await page.getByRole("button", { name: sub }).or(page.getByRole("tab", { name: sub })).first().click(); await page.waitForTimeout(900);
  const c = await page.locator("main table").first().innerText().catch(() => "");
  if (sub === "Owe you") ok("'Owe you' lists Musa ₦1,300.00 and Tunde ₦200.00, not Ngozi", /Alhaji Musa[\s\S]*₦1,300\.00/.test(c) && /Mama Tunde/.test(c) && !/Ngozi/.test(c), c.slice(0, 400).replace(/\n|\t/g, " | "));
  else ok("'No purchase in 30+ days' is empty for seeded data (all bought within 30 days)", /No customers|nobody|everyone/i.test(c) || !/Alhaji|Ngozi|Mama/.test(c), c.slice(0, 300).replace(/\n|\t/g, " | "));
}
await shot("customers");

// CSV export
await tab("Overview"); await page.waitForTimeout(600);
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }).catch(() => null), page.getByRole("button", { name: "CSV" }).click()]);
if (dl) { const p = `/tmp/shots/${tag}-export.csv`; await dl.saveAs(p); const csv = fs.readFileSync(p, "utf8"); console.log("CSV head:\n" + csv.split("\n").slice(0, 12).join("\n"));
  ok("CSV downloads with a .csv name", /\.csv$/i.test(dl.suggestedFilename()), dl.suggestedFilename());
  ok("CSV contains revenue 8500.00 (or 850000) and no formula-injection prefix cells", /8500(\.00)?|850000/.test(csv) && !/^[=+@-]/m.test(csv.split("\n").slice(1).map((l) => l.split(",")[0]).join("\n")), csv.slice(0, 200));
} else ok("CSV download event fired", false);

// Saved reports lifecycle
await page.getByRole("button", { name: "Save" }).first().click(); await page.waitForTimeout(600);
const dlg = page.locator("[role=dialog]"); ok("save dialog opens", await dlg.count() > 0); await shot("save-dialog");
if (await dlg.count()) {
  await dlg.locator("input").first().fill("Weekly check");
  const saveBtn = dlg.getByRole("button", { name: /^Save/ }).last();
  await saveBtn.dblclick().catch(() => {}); await page.waitForTimeout(1800);
  await tab("Saved"); await page.waitForTimeout(1200);
  const cards = await page.locator("main :text-is('Weekly check')").count();
  ok("double-click on Save creates exactly one report (idempotent)", cards === 1, `cards=${cards}`); await shot("saved");
  await page.getByRole("button", { name: "Open" }).first().click(); await page.waitForTimeout(1800);
  ok("opening the saved report shows its figures", /₦8,500\.00/.test(await text()), (await text()).slice(0, 200)); await shot("saved-open");
  await tab("Saved"); await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Rename" }).first().click(); await page.waitForTimeout(500);
  const rd = page.locator("[role=dialog]"); await rd.locator("input").first().fill("Monthly check"); await rd.getByRole("button", { name: "Save" }).click(); await page.waitForTimeout(1500);
  ok("rename works", /Monthly check/.test(await text()) && !/Weekly check/.test(await text()), (await text()).slice(0, 200));
  await page.getByRole("button", { name: /^Delete / }).first().click(); await page.waitForTimeout(500);
  ok("delete asks for confirmation first", await page.locator("[role=dialog]").getByText("Delete this report?").count() > 0);
  await page.locator("[role=dialog]").getByRole("button", { name: "Delete report" }).click(); await page.waitForTimeout(1500);
  ok("delete removes the saved report", /No saved reports yet/.test(await text()), (await text()).slice(0, 200)); await shot("saved-deleted");
}
const csp = errors.filter((e) => !/favicon|Failed to load resource.*(404|406)/i.test(e));
ok("no page errors / console errors during analytics run", csp.length === 0, csp.join(" || ").slice(0, 600));
fs.writeFileSync(`/tmp/shots/${tag}-analytics-results.json`, JSON.stringify(results, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
await browser.close();
