import { chromium } from "playwright-core";
export const BASE = "http://localhost:3100";
export async function launch(mobile = false) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--proxy-bypass-list=<-loopback>;localhost;127.0.0.1"], proxy: undefined });
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" } : { viewport: { width: 1360, height: 860 } });
  const page = await ctx.newPage(); const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 200)); });
  return { browser, ctx, page, errors };
}
export async function login(page, email = "chib@e2e.test") {
  await page.goto(BASE + "/login"); await page.waitForLoadState("networkidle");
  const dlg = page.locator("[role=dialog][aria-labelledby=welcome-title]");
  if (await dlg.waitFor({ timeout: 4000 }).then(() => true, () => false)) { await dlg.locator("button").first().click(); await dlg.getByText("Continue", { exact: true }).click(); await dlg.waitFor({ state: "detached", timeout: 8000 }).catch(() => {}); }
  if (await dlg.count()) { await dlg.getByRole("button", { name: /^English/ }).first().click(); await dlg.getByRole("button", { name: "Continue" }).click(); await dlg.waitFor({ state: "detached", timeout: 8000 }).catch(() => {}); }
  await page.fill('input[type="email"]', email); await page.fill('input[type="password"]', "Passw0rd!");
  await page.click('button[type="submit"]'); await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
}
