"use client";

// Prototype 1.5 settings: saving behaviour, how you work with Muyiwa, sound cues, business context.
// `auto_save` and `business_context` live in the account row (migration 17); until that migration is
// applied they can't be stored, and this panel says so instead of pretending.

import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { playCue } from "@/lib/audio/cues";
import { usePrefs } from "@/components/prefs/prefs-provider";

type Props = {
  Section: (p: { title: string; children: React.ReactNode }) => React.ReactNode;
  Row: (p: { label: string; help?: string; children: React.ReactNode }) => React.ReactNode;
  Segmented: <T extends string>(p: { value: T; options: { id: T; label: string }[]; onChange(v: T): void; label: string }) => React.ReactNode;
};

export function AgentSettings({ Section, Row, Segmented }: Props) {
  const { prefs, update, userId } = usePrefs();
  const [autoSave, setAutoSave] = useState<boolean | null>(null);
  const [context, setContext] = useState("");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const sb = getSupabaseBrowserClient();
    if (!sb || !userId) return;
    void sb.from("user_preferences").select("auto_save, business_context").maybeSingle().then(({ data, error }) => {
      if (error) return setNote("Saving-by-voice and business notes need the latest database update (migration 17) before they can be changed.");
      const r = data as { auto_save?: boolean; business_context?: string | null } | null;
      setAutoSave(r?.auto_save ?? true);
      setContext(r?.business_context ?? "");
    });
  }, [userId]);

  async function store(patch: Record<string, unknown>): Promise<boolean> {
    const sb = getSupabaseBrowserClient();
    if (!sb || !userId) return false;
    const { error } = await sb.from("user_preferences").upsert({ user_id: userId, ...patch }, { onConflict: "user_id" });
    setNote(error ? "Couldn't save that setting. It was not changed." : null);
    return !error;
  }

  return (
    <>
      <Section title="Saving records">
        <Row label="Save when I clearly tell Muyiwa to" help="“He paid 5,000, record it” saves straight away, same as the Save button. Questions, hedges, big amounts (over ₦1,000,000) and new customers still show a card first. Turn off to always tap Save.">
          <Segmented
            label="Save by instruction"
            value={autoSave === null ? "on" : autoSave ? "on" : "off"}
            options={[{ id: "on", label: "Save on instruction" }, { id: "off", label: "Always ask me" }]}
            onChange={(v) => { const next = v === "on"; void store({ auto_save: next }).then((ok) => ok && setAutoSave(next)); }}
          />
        </Row>
        <Row label="About my business" help="A line or two Muyiwa keeps in mind (what you sell, where). Not a place for private numbers.">
          <textarea
            value={context}
            maxLength={400}
            onChange={(e) => setContext(e.target.value)}
            onBlur={() => void store({ business_context: context.trim() || null })}
            rows={3}
            className="w-full rounded-xl border border-line bg-canvas p-3 text-[14px]"
            placeholder="e.g. I sell rice and beans in Ilorin market, mostly to regular customers on credit."
          />
        </Row>
        {note && <p className="px-5 py-3 text-[13px] text-warning-700" role="status">{note}</p>}
      </Section>

      <Section title="Working with Muyiwa">
        <Row label="Mode on this device" help="Text hides the microphone and live voice. Also switchable from the ⋯ button.">
          <Segmented label="Mode" value={prefs.interactionMode} options={[{ id: "voice", label: "Voice" }, { id: "text", label: "Text" }]} onChange={(v) => update({ interactionMode: v })} />
        </Row>
        <Row label="Interpreter direction" help="Which way the Interpreter translates by default.">
          <Segmented label="Direction" value={prefs.interpreterDirection} options={[{ id: "auto", label: "Auto-detect" }, { id: "en_yo", label: "English → Yoruba" }, { id: "yo_en", label: "Yoruba → English" }]} onChange={(v) => update({ interpreterDirection: v })} />
        </Row>
      </Section>

      <Section title="Sounds">
        <Row label="Sound cues" help="A soft tone when Muyiwa is listening, when the database confirms a save, and a lower one when something fails. Never plays over Muyiwa's voice.">
          <Segmented label="Sound cues" value={prefs.cuesEnabled ? "on" : "off"} options={[{ id: "on", label: "On" }, { id: "off", label: "Muted" }]} onChange={(v) => update({ cuesEnabled: v === "on" })} />
        </Row>
        <Row label="Cue volume">
          <input
            type="range" min={0} max={1} step={0.05} value={prefs.cueVolume} aria-label="Cue volume" className="w-full"
            onChange={(e) => update({ cueVolume: Number(e.target.value) })}
            onPointerUp={() => playCue("saved", { force: prefs.cuesEnabled })}
          />
        </Row>
        <Row label="Vibration" help="A short buzz with the cues, on phones that support it.">
          <Segmented label="Vibration" value={prefs.haptics ? "on" : "off"} options={[{ id: "on", label: "On" }, { id: "off", label: "Off" }]} onChange={(v) => update({ haptics: v === "on" })} />
        </Row>
      </Section>
    </>
  );
}
