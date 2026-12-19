// Prototype 1.5 shell checks against the local stand-in stack (not Supabase, not Gemini): the bottom bar never moves,
// the page never scrolls, "⋯" opens the voice/text switch, text mode removes the mic, pages render.
import { launch, login, BASE } from "./lib.mjs";
const mobile = process.argv.includes("--mobile") || true;
const { browser, page, errors } = await launch(true);
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { (ok ? pass++ : fail++); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${extra}`); };
await login(page);
await page.goto(BASE + "/home"); await page.waitForLoadState("networkidle");
await page.screenshot({ path: "/tmp/shell_home.png" });
const nav = page.locator("nav[aria-label=Primary]").last();
const box0 = await nav.boundingBox();
const vh = page.viewportSize().height;
check("bottom bar sits at the bottom of the viewport", box0 && Math.abs(box0.y + box0.height - vh) < 30, JSON.stringify(box0));
await page.evaluate(() => { document.querySelector("main").scrollTop = 99999; window.scrollTo(0, 99999); });
await page.waitForTimeout(300);
const box1 = await nav.boundingBox();
check("bottom bar does not move when the page scrolls", box1 && Math.abs(box1.y - box0.y) < 1);
check("document itself does not scroll", await page.evaluate(() => document.scrollingElement.scrollTop === 0));
const hasYesterday = await page.getByText("Yesterday", { exact: true }).first().isVisible();
check("home shows yesterday card", hasYesterday);
await page.screenshot({ path: "/tmp/shell_home_scrolled.png" });
await page.getByRole("button", { name: "More" }).click();
await page.waitForTimeout(200);
await page.screenshot({ path: "/tmp/shell_more.png" });
check("more menu offers voice/text, interpreter, conversations", (await page.getByRole("button", { name: "Text", exact: true }).isVisible()) && (await page.getByRole("menuitem", { name: /Interpreter|Atúmọ̀/ }).isVisible()) && (await page.getByRole("menuitem", { name: /Conversations|Chats/ }).isVisible()));
await page.getByRole("button", { name: "Text", exact: true }).click();
await page.keyboard.press("Escape").catch(() => {});
await page.goto(BASE + "/assistant"); await page.waitForLoadState("networkidle");
check("text mode hides the microphone", (await page.getByRole("button", { name: /Speak to Muyiwa/ }).count()) === 0);
await page.screenshot({ path: "/tmp/shell_assistant_text.png" });
for (const p of ["/history", "/interpreter", "/records", "/settings"]) {
  await page.goto(BASE + p); await page.waitForLoadState("networkidle");
  const b = await page.locator("nav[aria-label=Primary]").last().boundingBox();
  check(`${p} renders with the bar fixed`, b && Math.abs(b.y + b.height - vh) < 30);
  await page.screenshot({ path: `/tmp/shell_${p.slice(1)}.png` });
}
console.log("errors:", errors.filter((e) => !/favicon|Failed to load resource/.test(e)).slice(0, 5));
console.log(`${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
