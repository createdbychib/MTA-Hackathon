// Muyiwa's hands on the page. Instead of watching a video of the screen (Skydive), he reads the page
// itself: the buttons, tabs, links, fields and list rows that are visible right now. He moves his own
// glowing cursor to the target, rings it, then acts. Human input always wins: a touch or click while
// his cursor is moving cancels the action; Esc twice (or "stop") halts him.
import { matchScore, type ScreenCommand } from "./screen-commands";

export type ScreenElement = { el: HTMLElement; label: string; kind: "button" | "link" | "tab" | "field" | "row" };
export type ScreenResult = { ok: boolean; say: string };

const SKIP = ".orb, .orb-panel, .agent-cursor, .agent-ring, [aria-hidden='true']";

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
}
function labelOf(el: HTMLElement): string {
  const a = el.getAttribute("aria-label") || el.getAttribute("title") || (el as HTMLInputElement).placeholder || "";
  const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  return (a && txt ? `${a} ${txt}` : a || txt).slice(0, 160);
}

/** What a person could press or read on the page right now (in page order). */
export function snapshotScreen(): ScreenElement[] {
  const root = document.body;
  const out: ScreenElement[] = [];
  const seen = new Set<HTMLElement>();
  const add = (el: HTMLElement, kind: ScreenElement["kind"]) => {
    if (seen.has(el) || el.closest(SKIP) || !visible(el)) return;
    seen.add(el);
    const label = labelOf(el);
    if (label) out.push({ el, label, kind });
  };
  root.querySelectorAll<HTMLElement>("[role=tab]").forEach((e) => add(e, "tab"));
  root.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, select").forEach((e) => add(e, "field"));
  root.querySelectorAll<HTMLElement>("a[href], button, [role=button], [role=menuitem]").forEach((e) => add(e, e.tagName === "A" ? "link" : "button"));
  // List rows: repeated cards/rows inside the page (records, customers, stock).
  root.querySelectorAll<HTMLElement>("main li, main [data-agent-item], main article").forEach((e) => add(e, "row"));
  return out;
}

export function scroller(): HTMLElement {
  const main = document.querySelector("main") as HTMLElement | null;
  if (main && main.scrollHeight > main.clientHeight + 4) return main;
  return (document.scrollingElement as HTMLElement) ?? document.body;
}

let cancelled = false;
let lastEsc = 0;
let installed = false;
/** Cancel whatever the cursor is doing (human input wins). */
export function cancelScreenAction() {
  cancelled = true;
  document.querySelectorAll(".agent-cursor, .agent-ring").forEach((n) => n.remove());
}
function installGuards(onHalt?: () => void) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const now = Date.now();
    if (now - lastEsc < 900) {
      cancelScreenAction();
      onHalt?.();
    }
    lastEsc = now;
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function orbCenter(): { x: number; y: number } {
  const o = document.querySelector(".orb") as HTMLElement | null;
  const r = o?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: window.innerWidth - 50, y: window.innerHeight - 140 };
}

/** Glide Muyiwa's cursor from the bubble to the element and ring it. Resolves false if a human interrupted. */
async function glideTo(el: HTMLElement, press: boolean): Promise<boolean> {
  cancelled = false;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let r = el.getBoundingClientRect();
  if (r.top < 70 || r.bottom > window.innerHeight - 90) {
    el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    await wait(reduced ? 50 : 420);
    r = el.getBoundingClientRect();
  }
  const from = orbCenter();
  const to = { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 };
  const cursor = document.createElement("div");
  cursor.className = "agent-cursor";
  document.body.appendChild(cursor);
  const ring = document.createElement("div");
  ring.className = "agent-ring";
  Object.assign(ring.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
  let human = false;
  const onHuman = (e: Event) => {
    if ((e as PointerEvent).isTrusted) human = true;
  };
  window.addEventListener("pointerdown", onHuman, true);
  try {
    const dur = reduced ? 1 : 620;
    // A gentle arc, as a hand would move: ease out, slight curve via the midpoint.
    const mid = { x: (from.x + to.x) / 2 + (to.y - from.y) * 0.12, y: (from.y + to.y) / 2 - Math.abs(to.x - from.x) * 0.12 };
    const anim = cursor.animate(
      [
        { transform: `translate(${from.x}px, ${from.y}px) scale(0.6)`, opacity: 0 },
        { transform: `translate(${mid.x}px, ${mid.y}px) scale(1)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${to.x}px, ${to.y}px) scale(1)`, opacity: 1 },
      ],
      { duration: dur, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    await anim.finished.catch(() => {});
    if (human || cancelled) return false;
    document.body.appendChild(ring);
    if (press) {
      cursor.classList.add("press");
      await wait(reduced ? 30 : 260);
    } else {
      await wait(1400);
    }
    return !(human || cancelled);
  } finally {
    window.removeEventListener("pointerdown", onHuman, true);
    setTimeout(() => {
      cursor.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: "forwards" });
      ring.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, delay: press ? 500 : 1200, fill: "forwards" });
      setTimeout(() => {
        cursor.remove();
        ring.remove();
      }, press ? 1000 : 1700);
    }, 120);
  }
}

function best(items: ScreenElement[], target: string): ScreenElement | null {
  let top: ScreenElement | null = null;
  let score = 0;
  for (const it of items) {
    let s = matchScore(it.label, target);
    if (s && (it.kind === "tab" || it.kind === "button" || it.kind === "link")) s += 3; // prefer pressables on ties
    if (s && it.label.length > 90) s -= 8; // a long row only when nothing tighter matches
    if (s > score) {
      score = s;
      top = it;
    }
  }
  return score >= 40 ? top : null;
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Can this command be done on the current page? (So typed words that aren't screen actions still go to Muyiwa.) */
export function canHandle(cmd: ScreenCommand): boolean {
  if (cmd.kind === "scroll" || cmd.kind === "back" || cmd.kind === "peek") return true;
  const items = snapshotScreen();
  if (cmd.kind === "tap" && cmd.ordinal) return items.some((i) => i.kind === "row");
  if (cmd.kind === "type") return items.some((i) => i.kind === "field" && (!cmd.field || matchScore(i.label, cmd.field) > 0 || cmd.field === "search"));
  return best(items, cmd.target) !== null;
}

export async function runScreenCommand(cmd: ScreenCommand, onHalt?: () => void): Promise<ScreenResult> {
  installGuards(onHalt);
  if (cmd.kind === "peek") return { ok: false, say: "" }; // handled by the provider (data in the bubble)
  if (cmd.kind === "back") {
    history.back();
    return { ok: true, say: "Going back." };
  }
  if (cmd.kind === "scroll") {
    const s = scroller();
    const top = cmd.dir === "top" ? 0 : cmd.dir === "bottom" ? s.scrollHeight : s.scrollTop + (cmd.dir === "down" ? 1 : -1) * s.clientHeight * 0.72;
    s.scrollTo({ top, behavior: "smooth" });
    return { ok: true, say: cmd.dir === "top" ? "Back to the top." : cmd.dir === "bottom" ? "At the bottom." : cmd.dir === "down" ? "Scrolling down." : "Scrolling up." };
  }
  const items = snapshotScreen();
  if (cmd.kind === "type") {
    const fields = items.filter((i) => i.kind === "field");
    const f = (cmd.field && cmd.field !== "search" ? best(fields, cmd.field) : null) ?? fields.find((i) => /search|find/i.test(i.label)) ?? fields[0];
    if (!f) return { ok: false, say: "I can't see a box to type in on this page." };
    if (!(await glideTo(f.el, true))) return { ok: false, say: "Stopped." };
    (f.el as HTMLInputElement).focus();
    setFieldValue(f.el as HTMLInputElement, cmd.text);
    return { ok: true, say: `Searching for “${cmd.text}”.` };
  }
  let target: ScreenElement | null = null;
  if (cmd.kind === "tap" && cmd.ordinal) {
    const rows = items.filter((i) => i.kind === "row");
    target = cmd.ordinal === -1 ? rows[rows.length - 1] ?? null : rows[cmd.ordinal - 1] ?? null;
  } else target = best(items, cmd.target);
  if (!target) return { ok: false, say: "I can't find that on this page." };
  const name = target.label.split(/(?<=[a-z])(?=[A-Z₦])| · |\n/)[0].slice(0, 48);
  if (cmd.kind === "point") {
    const ok = await glideTo(target.el, false);
    return { ok, say: ok ? `It's here: ${name}.` : "Stopped." };
  }
  if (!(await glideTo(target.el, true))) return { ok: false, say: "Stopped. You're in control." };
  // A row is pressed through its own link if it has one; otherwise it is only shown (never a hidden button).
  const pressable = target.kind === "row" ? (target.el.querySelector("a[href]") as HTMLElement | null) : target.el;
  if (pressable) {
    pressable.click();
    return { ok: true, say: `Opened ${name}.` };
  }
  return { ok: true, say: `Here it is: ${name}.` };
}
