"use client";

// Muyiwa's identity: the portrait (his cap rises above the disc — the silhouette
// that stays recognisable at 28 px), a status ring BEHIND the cap, and — in the
// hero size — the signature waveform line through him.
//
// Pure view of the derived agent lifecycle; it never keeps its own idea of what
// Muyiwa is doing. The waveform draws REAL audio only:
//   listening → microphone frequency bands; speaking → the TTS audio's loudness
//   at the playback position. Otherwise it is a still, calm dotted line.
// The canvas loop runs only while there is audio, and drops to a few frames a
// second under prefers-reduced-motion.

import { useEffect, useRef } from "react";
import { AlertTriangle, Check, Hand, Mic, Square, Moon } from "lucide-react";
import type { AgentSnapshot, AgentStage } from "@/lib/muyiwa/agent";
import { barsFromBands, barsFromEnvelope } from "@/lib/voice/eq";
import { cn } from "@/lib/utils";

/** Where the disc sits inside the portrait square (measured from the asset). */
const DISC = { cx: 0.499, cy: 0.6, r: 0.3964 } as const;

export type AudioLevels = { kind: "mic"; bands: ArrayLike<number> } | { kind: "speech"; envelope: Float32Array; time: number } | null;

const BADGE: Partial<Record<AgentStage, { icon: typeof Check; tone: string }>> = {
  listening: { icon: Mic, tone: "bg-[#0b8656]" },
  awaiting_confirmation: { icon: Hand, tone: "bg-[#c4730b]" },
  completed: { icon: Check, tone: "bg-[#0b8656]" },
  interrupted: { icon: Square, tone: "bg-[#5b6472]" },
  failed: { icon: AlertTriangle, tone: "bg-[#d92d20]" },
  sleeping: { icon: Moon, tone: "bg-[#3d4656]" },
};

export function AgentIdentity({
  agent,
  name,
  size = 40,
  variant = "compact",
  levels,
  onDark = false,
  className,
}: {
  agent: AgentSnapshot;
  name: string;
  size?: number;
  variant?: "compact" | "hero";
  /** Real audio for the waveform (hero only). Called every frame while listening/speaking. */
  levels?: () => AudioLevels;
  /** Drawn on a dark surface (Live): the calm line uses light dots. */
  onDark?: boolean;
  className?: string;
}) {
  const discR = DISC.r * size;
  const badge = BADGE[agent.stage];
  const src = size <= 48 ? "/agent/muyiwa-96.webp" : size <= 110 ? "/agent/muyiwa-192.webp" : "/agent/muyiwa-384.webp";
  const ring = {
    left: DISC.cx * size - discR,
    top: DISC.cy * size - discR,
    width: discR * 2,
    height: discR * 2,
  };
  const BadgeIcon = badge?.icon;
  const badgeSize = Math.max(12, Math.round(size * 0.26));

  const portrait = (
    <span className="ai relative inline-block shrink-0" data-stage={agent.stage} style={{ width: size, height: size, ["--lvl" as string]: agent.level.toFixed(3) }}>
      {/* Ring sits BEHIND the portrait so the cap overlaps it. */}
      <span className="ai-halo absolute rounded-full" style={ring} aria-hidden />
      <span className="ai-ring absolute rounded-full" style={ring} aria-hidden />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" width={size} height={size} draggable={false} className="ai-face relative select-none" style={{ width: size, height: size }} />
      {badge && BadgeIcon && (
        <span
          className={cn("ai-badge absolute flex items-center justify-center rounded-full text-white ring-2 ring-white", badge.tone)}
          style={{ width: badgeSize, height: badgeSize, left: DISC.cx * size + discR * 0.62, top: DISC.cy * size + discR * 0.5 }}
          aria-hidden
        >
          <BadgeIcon style={{ width: badgeSize * 0.58, height: badgeSize * 0.58 }} strokeWidth={2.6} />
        </span>
      )}
    </span>
  );

  if (variant === "compact") {
    return (
      <span role="img" aria-label={`${name}: ${agent.label}`} className={cn("inline-flex", className)}>
        {portrait}
      </span>
    );
  }
  return (
    <div role="img" aria-label={`${name}: ${agent.label}`} className={cn("relative flex items-center justify-center", className)}>
      <Waveform stage={agent.stage} levels={levels} discY={DISC.cy * size} portraitSize={size} onDark={onDark} />
      <div className="relative">{portrait}</div>
    </div>
  );
}

// ── The waveform line ────────────────────────────────────────────────────
const MAX_BARS_PER_SIDE = 18;
const COLOR: Partial<Record<AgentStage, string>> = {
  listening: "#12a36a",
  speaking: "#12a36a",
  understanding: "#e0a526",
  planning: "#e0a526",
  retrieving_context: "#3b8ef0",
  working: "#3b8ef0",
  executing: "#3b8ef0",
  awaiting_confirmation: "#e0a526",
  failed: "#f04438",
};

function Waveform({ stage, levels, discY, portraitSize, onDark }: { stage: AgentStage; levels?: () => AudioLevels; discY: number; portraitSize: number; onDark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = (stage === "listening" || stage === "speaking") && !!levels;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const color = COLOR[stage] ?? (onDark ? "rgba(255,255,255,0.22)" : "rgba(15,23,32,0.28)");
    const gap = portraitSize * 0.5 + 14; // keep clear of the disc
    // Fewer, evenly spaced bars on a narrow phone rather than a cramped line.
    const BARS_PER_SIDE = Math.max(6, Math.min(MAX_BARS_PER_SIDE, Math.floor((W / 2 - gap) / 9)));
    const step = (W / 2 - gap) / BARS_PER_SIDE;
    const barW = Math.max(2, Math.min(4, step * 0.42));
    const maxH = H * 0.9;
    const cur = new Float32Array(BARS_PER_SIDE * 2);

    const draw = (bars: number[] | null) => {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = color;
      for (let side = 0; side < 2; side++) {
        for (let j = 0; j < BARS_PER_SIDE; j++) {
          // j = 0 is next to the disc; the line fades toward the edges
          const idx = side === 0 ? BARS_PER_SIDE - 1 - j : BARS_PER_SIDE + j;
          const target = bars ? bars[idx] : 0;
          cur[idx] = reduced || !bars ? target : cur[idx] + (target - cur[idx]) * (target > cur[idx] ? 0.55 : 0.18);
          const h = Math.max(barW, 2 + cur[idx] * maxH * (1 - (j / BARS_PER_SIDE) * 0.45));
          const x = side === 0 ? W / 2 - gap - (j + 0.5) * step : W / 2 + gap + (j + 0.5) * step;
          ctx.globalAlpha = 1 - (j / BARS_PER_SIDE) * 0.65;
          const r = barW / 2;
          const y = H / 2 - h / 2;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(x - r, y, barW, h, r);
          else ctx.rect(x - r, y, barW, h);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    if (!live) {
      draw(null); // still dotted line — no loop
      return;
    }
    let raf = 0;
    let last = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (reduced && now - last < 125) return; // ~8 fps, no easing
      last = now;
      const lv = levels!();
      const n = BARS_PER_SIDE * 2;
      const bars = !lv ? null : lv.kind === "mic" ? barsFromBands(lv.bands, n) : barsFromEnvelope(lv.envelope, lv.time, n);
      draw(bars);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [live, stage, levels, portraitSize, onDark]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute left-1/2 w-[min(46rem,100vw)] -translate-x-1/2"
      style={{ top: discY - portraitSize * 0.22, height: portraitSize * 0.44 }}
    />
  );
}
