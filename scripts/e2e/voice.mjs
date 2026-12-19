// Voice plumbing checks in headless Chrome with a FAKE microphone (synthetic beep stream). These verify permission,
// track lifecycle, disconnect handling and UI state. They say NOTHING about recognition accuracy with human speech.
import fs from "node:fs";
import { launch, login } from "./lib.mjs";
const results = []; const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + String(detail).slice(0, 400)}`); };
const INSTRUMENT = () => {
  window.__gum = { calls: 0, streams: [], denied: false };
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    window.__gum.calls++;
    if (window.__gum.denied) { const e = new DOMException("Permission denied", "NotAllowedError"); throw e; }
    const s = await orig(c); window.__gum.streams.push(s); return s;
  };
};
const live = (page) => page.evaluate(() => window.__gum.streams.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === "live").length);
const body = (page) => page.innerText("body");

async function run(mobile) {
  const tag = mobile ? "m" : "d";
  const { browser, ctx, page, errors } = await launch(mobile);
  await ctx.addInitScript(INSTRUMENT);
  await login(page); await page.waitForTimeout(2500);
  ok(`[${tag}] no microphone is opened just by loading the assistant (no hidden listening)`, (await page.evaluate(() => window.__gum.calls)) === 0, await page.evaluate(() => window.__gum.calls));
  // push-to-talk
  await page.getByRole("button", { name: "Speak to Muyiwa" }).click(); await page.waitForTimeout(2500);
  const during = await live(page); ok(`[${tag}] tapping the mic opens exactly one live audio track`, during === 1, during);
  await page.screenshot({ path: `/tmp/shots/${tag}-voice-listening.png` });
  const txt = await body(page); ok(`[${tag}] UI shows a listening state while the mic is open`, /listening|Listening|Tap to stop|Stop/i.test(txt), txt.slice(-300));
  await page.getByRole("button", { name: "Cancel" }).last().click(); await page.waitForTimeout(2500);
  const after = await live(page); ok(`[${tag}] after Cancel nothing is sent and no audio track remains live (mic released)`, after === 0, after);
  // headset disconnection: the OS ends the track while we are listening
  await page.getByRole("button", { name: "Speak to Muyiwa" }).click(); await page.waitForTimeout(2000);
  const opened = await live(page); ok(`[${tag}] (setup) listening again with one live track`, opened === 1, opened);
  await page.evaluate(() => window.__gum.streams.at(-1).getAudioTracks().forEach((t) => { t.stop(); t.dispatchEvent(new Event("ended")); })); await page.waitForTimeout(2500);
  const t2 = await body(page); await page.screenshot({ path: `/tmp/shots/${tag}-voice-disconnect.png` });
  ok(`[${tag}] disconnect: UI says the microphone disconnected and that nothing was sent`, /microphone disconnected/i.test(t2) && /nothing was sent/i.test(t2), t2.slice(-300));
  ok(`[${tag}] disconnect: UI no longer says 'Listening' and the listening panel is gone`, !/Listening… speak now|Nothing is sent until you finish/i.test(t2), t2.slice(-300));
  ok(`[${tag}] disconnect: no audio track left live`, (await live(page)) === 0);
  ok(`[${tag}] disconnect: the mic button is tappable again`, await page.getByRole("button", { name: "Speak to Muyiwa" }).isEnabled());
  // permission denied
  await page.evaluate(() => { window.__gum.denied = true; }); const before = await page.evaluate(() => window.__gum.calls);
  await page.getByRole("button", { name: "Speak to Muyiwa" }).click({ timeout: 8000 }); await page.waitForTimeout(2000);
  const t3 = await body(page); await page.screenshot({ path: `/tmp/shots/${tag}-voice-denied.png` });
  ok(`[${tag}] microphone permission denied: a clear message is shown and nothing crashes`, (await page.evaluate(() => window.__gum.calls)) > before && /microphone|permission|allow/i.test(t3), t3.slice(-400));
  ok(`[${tag}] permission denied leaves no live track`, (await live(page)) === 0);
  const real = errors.filter((e) => !/favicon|Failed to load resource.*(404|406)|NotAllowed|Permission denied/i.test(e));
  ok(`[${tag}] no unexpected page errors during voice flows`, real.length === 0, real.join(" || "));
  await browser.close();
}
await run(false); await run(true);
fs.writeFileSync("/tmp/shots/voice-results.json", JSON.stringify(results, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
