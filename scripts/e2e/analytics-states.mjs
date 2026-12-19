// Browser scenarios for the analytics loading / stale / error states (Prototype 1.3, Phase 2).
// Failures are produced by blocking or delaying the REAL network calls the page makes to the (stand-in) API,
// so this exercises the component, the loader hook and the status helper together. Values come from scripts/e2e/seed.ts
// and match analytics.mjs: 30 days revenue ₦8,500.00, 7 days ₦5,800.00, previous 7 days ₦2,700.00.
import { launch, login, BASE } from "./lib.mjs";
const mobile = process.argv.includes("--mobile"); const tag = mobile ? "m" : "d";
const { browser, page, errors } = await launch(mobile);
let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { if (cond) pass++; else fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + detail}`); };
const shot = (n) => page.screenshot({ path: `/tmp/shots/states-${tag}-${n}.png`, fullPage: true });
const kpi = async (label) => (await page.locator(`main :text-is("${label}")`).first().locator("xpath=following-sibling::*[1]").innerText({ timeout: 1500 }).catch(() => "?")).trim();
const text = () => page.innerText("main");
const pick = async (label, value) => { await page.getByLabel(label, { exact: true }).selectOption({ label: value }); };
const tab = (n) => page.getByRole("tab", { name: n }).or(page.getByRole("button", { name: n, exact: true })).first().click();
const visible = (t) => page.getByText(t, { exact: false }).first().isVisible().catch(() => false);
const waitText = (t, ms = 8000) => page.getByText(t, { exact: false }).first().waitFor({ timeout: ms }).then(() => true, () => false);
const gone = (t, ms = 8000) => page.getByText(t, { exact: false }).first().waitFor({ state: "detached", timeout: ms }).then(() => true, () => false);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
const body = (r) => { try { return r.request().postDataJSON() ?? {}; } catch { return {}; } };
/** Install a rule for one database function; returns a function that removes it. `when(body)` decides which calls the rule applies to. */
async function rule(fn, action, when = () => true) {
  const h = async (route) => {
    if (route.request().method() === "OPTIONS" || !when(body(route))) return route.continue();
    if (action.fail) return route.abort("failed");
    if (action.delay) { await new Promise((r) => setTimeout(r, action.delay)); return route.continue().catch(() => {}); }
    return route.continue();
  };
  await page.route(new RegExp(`/rpc/${fn}(\\?|$)`), h);
  return () => page.unroute(new RegExp(`/rpc/${fn}(\\?|$)`), h);
}
const OFFLINE_MSG = "We couldn't load this right now. Please try again.";
const WARN_REFRESH = "We couldn't refresh these figures";
const WARN_OTHER = "We couldn't load figures for what you chose";
const PARTIAL = "Part of this page couldn't be loaded";

await login(page);

// ── A. First load fails: a clear message, no figures, and Try again recovers ─────────────────────────────
let off = await rule("analytics_overview", { fail: true });
await page.goto(BASE + "/analytics");
ok("A1 first load fails: a clear message is shown", await waitText("Try again") && /couldn't (be )?load/.test(await text()), (await text()).slice(0, 200));
ok("A2 ...with a Try again button and no figures", (await page.getByRole("button", { name: "Try again" }).count()) >= 1 && (await kpi("Revenue")) === "?");
ok("A3 ...and the panel is not left marked busy", (await page.locator('[role=tabpanel]').first().getAttribute("aria-busy")) === "false");
await shot("A-error");
await off();
await page.getByRole("button", { name: "Try again" }).first().click();
ok("A4 Try again recovers: figures appear", await waitText("Cash received") && (await kpi("Revenue")) === "₦8,500.00", await kpi("Revenue"));
ok("A5 ...and the error is gone", !(await visible("Try again")));

// ── B. A failed refresh keeps the last figures and says which kind of stale they are ────────────────────
off = await rule("analytics_overview", { fail: true });
await pick("Period", "Last 7 days");
ok("B1 failed load for new filters: warning says these are the PREVIOUS choice's figures", await waitText(WARN_OTHER), (await text()).slice(0, 250));
ok("B2 ...the earlier figures stay visible", (await kpi("Revenue")) === "₦8,500.00", await kpi("Revenue"));
await shot("B-previous-choice");
await off();
await page.getByRole("button", { name: "Try again" }).first().click();
ok("B3 Try again loads the new choice (7 days ₦5,800.00)", await gone(WARN_OTHER) && (await kpi("Revenue")) === "₦5,800.00", await kpi("Revenue"));
off = await rule("analytics_overview", { fail: true });
await tab("Products"); await tab("Overview");               // coming back reloads the same filters
ok("B4 failed refresh of the SAME filters: warning says the figures may be out of date", await waitText(WARN_REFRESH), (await text()).slice(0, 250));
ok("B5 ...the last figures are still shown", (await kpi("Revenue")) === "₦5,800.00", await kpi("Revenue"));
await off();
await page.getByRole("button", { name: "Try again" }).first().click();
ok("B6 retry clears the warning", await gone(WARN_REFRESH));

// ── C. A SECONDARY load fails (the trend chart): reported, not silently missing ─────────────────────────
await pick("Period", "Last 30 days");
await waitText("Cash received"); await page.waitForTimeout(800);
off = await rule("analytics_timeseries", { fail: true });
await page.goto(BASE + "/analytics"); await waitText("Cash received");
ok("C1 chart load fails: the page says part of it could not load", await waitText(PARTIAL), (await text()).slice(0, 250));
ok("C2 ...the figures that did load are still shown", (await kpi("Revenue")) === "₦8,500.00");
ok("C2b ...and the generic wording is not repeated", ((await text()).match(/couldn't (be )?load/g) ?? []).length === 1, (await text()).slice(0, 300));
await shot("C-partial");
await off();
await page.getByRole("button", { name: "Try again" }).first().click();
ok("C3 retry brings the chart back and clears the message", await gone(PARTIAL) && await waitText("by week", 6000).then((v) => v || waitText("by day", 2000)).then((v) => v || waitText("by month", 2000)));

// ── D. The comparison fails: the user asked for it, so its absence must be explained ────────────────────
await pick("Period", "Last 7 days"); await page.waitForTimeout(1000);
off = await rule("analytics_overview", { fail: true }, (b) => b.p_to && b.p_to !== today);
await pick("Compare with", "Previous period");
ok("D1 comparison load fails: reported", await waitText(PARTIAL), (await text()).slice(0, 250));
ok("D2 ...the current figures remain", (await kpi("Revenue")) === "₦5,800.00");
await off();
await page.getByRole("button", { name: "Try again" }).first().click();
ok("D3 retry shows the comparison (previous 7 days ₦2,700.00)", await gone(PARTIAL) && await waitText("₦2,700.00", 6000), (await text()).slice(0, 250));
await pick("Compare with", "Nothing");

// ── E. Loading and updating are visible ─────────────────────────────────────────────────────────────────
off = await rule("analytics_overview", { delay: 1800 });
await page.goto(BASE + "/analytics");
ok("E1 first load shows 'Calculating from your records…'", await waitText("Calculating from your records", 4000));
ok("E2 ...and the panel is marked busy", (await page.locator('[role=tabpanel]').first().getAttribute("aria-busy")) === "true");
await shot("E-calculating");
ok("E3 figures replace it", await waitText("Cash received", 8000) && !(await visible("Calculating from your records")));
await pick("Period", "Last 90 days");
ok("E4 changing the period shows 'Updating…' while the old figures stay", await waitText("Updating…", 3000) && (await kpi("Revenue")) !== "?");
ok("E5 ...the old figures are dimmed while updating", (await page.locator("main .opacity-60").count()) >= 1);
await shot("E-updating");
ok("E6 updating ends", await gone("Updating…", 8000));
await off();

// ── F. Out-of-order replies: a slow earlier request never overwrites a newer choice ─────────────────────
await pick("Period", "Last 30 days"); await page.waitForTimeout(1000);
const sevenFrom = (() => { const d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 6); return d.toISOString().slice(0, 10); })();
off = await rule("analytics_overview", { delay: 3000 }, (b) => b.p_from === sevenFrom);
await pick("Period", "Last 7 days");                        // slow (3 s) ...
await page.waitForTimeout(200);
await pick("Period", "Last 90 days");                       // ... then a newer choice that answers first
await page.waitForTimeout(800);
const early = await kpi("Revenue");
await page.waitForTimeout(3600);                            // the slow 7-day answer arrives now
ok("F1 the newer choice's figures are shown (₦8,500.00)", early === "₦8,500.00", early);
ok("F2 the late reply for the older choice did not overwrite them", (await kpi("Revenue")) === "₦8,500.00", await kpi("Revenue"));
await off();

// ── G. No script errors (blocked requests log network errors by design; those are ignored) ──────────────
const real = errors.filter((e) => !/Failed to load resource|net::ERR|Failed to fetch|NetworkError/i.test(e));
ok("G1 no page errors", real.length === 0, real.join(" | ").slice(0, 300));
console.log(`\n${pass}/${pass + fail} passed`);
await browser.close();
process.exit(fail ? 1 : 0);
