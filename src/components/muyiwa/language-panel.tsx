"use client";

// Which languages Muyiwa supports, from the shared capability registry, and a
// way to change the reply language. Changing it SENDS the request to Muyiwa
// ("Please speak Yoruba from now on"): the backend stays the only place that
// decides the conversation language, and the conversation is kept.

import { ChevronDown, Languages } from "lucide-react";
import { LANGUAGE_CAPABILITIES, TIER_LABEL, type LanguageCapability, type Verified } from "../../../supabase/functions/_shared/muyiwa/capabilities";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { cn } from "@/lib/utils";

const REQUEST: Partial<Record<LanguageCapability["id"], string>> = {
  en: "Please speak English from now on",
  yo: "Please speak Yoruba from now on",
  pcm: "Please speak Pidgin from now on",
  ig: "Please speak Igbo from now on",
  ha: "Please speak Hausa from now on",
};
const NAMES = { en: "English", pcm: "Pidgin", yo: "Yoruba" } as const;

function Flag({ on, label }: { on: Verified; label: string }) {
  return (
    <span
      title={on === "live" ? "Checked live" : on === "unit" ? "Built and tested, not yet checked live" : "Not available"}
      className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", on === "none" ? "bg-canvas text-ink-subtle line-through" : on === "live" ? "bg-brand-50 text-brand-700" : "bg-canvas text-ink-muted")}
    >
      {label}
    </span>
  );
}

export function LanguagePanel() {
  const m = useMuyiwa();
  const current = m.replyLanguage;
  const busy = m.agent.busy;
  return (
    <details className="group relative">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30">
        <Languages className="h-3.5 w-3.5" aria-hidden />
        {current ? `Replying in ${NAMES[current]}` : "Languages"}
        <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="absolute left-0 top-6 z-30 w-[19rem] rounded-xl border border-line bg-surface p-3 shadow-lg">
        {(["primary", "beta"] as const).map((tier) => (
          <div key={tier} className="mb-2 last:mb-0">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">{TIER_LABEL[tier]}</p>
            <ul className="space-y-2">
              {LANGUAGE_CAPABILITIES.filter((c) => c.tier === tier).map((c) => {
                const selectable = c.id !== "en-NG" && REQUEST[c.id];
                const isCurrent = (c.id === "en" && current === "en") || c.id === current;
                return (
                  <li key={c.id} className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink">
                        {c.name}
                        {tier === "beta" && <span className="ml-1.5 rounded bg-warning-50 px-1 py-0.5 text-[10px] font-semibold text-warning-700">BETA</span>}
                      </span>
                      {selectable &&
                        (isCurrent ? (
                          <span className="text-[11px] font-medium text-brand-700">Current</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || !m.configured}
                            onClick={() => void m.sendText(REQUEST[c.id]!)}
                            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50"
                          >
                            {c.replies === "none" ? "Try" : "Use"}
                          </button>
                        ))}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Flag on={c.stt.gemini === "none" && c.stt.naijallm === "none" ? "none" : c.stt.naijallm !== "none" ? c.stt.naijallm : c.stt.gemini} label="Listen" />
                      <Flag on={c.understanding} label="Understand" />
                      <Flag on={c.replies} label="Reply" />
                      <Flag on={c.tts.gemini !== "none" ? c.tts.gemini : c.tts.naijallm} label="Speak" />
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-ink-muted">{c.note}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        <p className="mt-2 border-t border-line pt-2 text-[11px] leading-snug text-ink-subtle">
          Other languages aren&apos;t supported yet. Names of customers never change the reply language.
        </p>
      </div>
    </details>
  );
}
