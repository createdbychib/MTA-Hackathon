"use client";

import { useId, useMemo, useRef, useState } from "react";
import type { Bucket } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import type { ForecastPoint } from "../../../supabase/functions/_shared/muyiwa/analytics/forecast";
import { formatKobo } from "@/lib/utils";

// Categorical slots 1–3 of the validated default palette; text always uses ink tokens, never series colours.
export const SERIES_COLOR = { revenue: "#257de0", expenses: "#f47230", cash: "#00b894" } as const;

export type SeriesDef = { key: string; label: string; color: string; value: (b: Bucket) => number | null };

export function compactKobo(kobo: number): string {
  const n = kobo / 100;
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${+(a / 1e6).toFixed(1)}m` : a >= 1e3 ? `${+(a / 1e3).toFixed(1)}k` : `${Math.round(a)}`;
  return `${n < 0 ? "-" : ""}₦${s}`;
}

const W = 640, H = 260, M = { l: 52, r: 12, t: 12, b: 28 };

function niceMax(v: number): number {
  if (v <= 0) return 100_00; // ₦100 floor so an empty chart still has a scale
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

function labelFor(iso: string, bucket: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-NG", bucket === "month" ? { month: "short", year: "2-digit", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
}

/**
 * Line chart over buckets. The last bucket is dashed when it is still in progress.
 * `compare` (same length as buckets, aligned by position) draws the first series' earlier period as a faint dashed line.
 * `projection` draws a forecast band after the actuals, clearly separated by a divider.
 */
export function TrendChart(props: {
  buckets: Bucket[];
  series: SeriesDef[];
  bucketKind: "day" | "week" | "month";
  compare?: { label: string; values: (number | null)[] } | null;
  projection?: { points: ForecastPoint[]; color: string; label: string } | null;
  onSelect?: (index: number) => void;
}) {
  const { buckets, series, bucketKind, compare, projection, onSelect } = props;
  const uid = useId();
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const nProj = projection?.points.length ?? 0;
  const total = buckets.length + nProj;
  const visible = series.filter((s) => !hidden.has(s.key));

  const yMax = useMemo(() => {
    let m = 0;
    for (const b of buckets) for (const s of visible) m = Math.max(m, s.value(b) ?? 0);
    for (const v of compare?.values ?? []) m = Math.max(m, v ?? 0);
    for (const p of projection?.points ?? []) m = Math.max(m, p.high);
    return niceMax(m);
  }, [buckets, visible, compare, projection]);

  const x = (i: number) => M.l + (total <= 1 ? (W - M.l - M.r) / 2 : (i * (W - M.l - M.r)) / (total - 1));
  const y = (v: number) => M.t + (1 - v / yMax) * (H - M.t - M.b);

  function path(vals: (number | null)[], from = 0, to = vals.length): string {
    let d = "";
    let pen = false;
    for (let i = from; i < to; i++) {
      const v = vals[i];
      if (v === null || v === undefined) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  }

  const lastComplete = buckets.length > 0 && buckets[buckets.length - 1].complete;
  // yMax is 1, 2, 5 or 10 times a power of ten; pick a tick count that gives round steps (0.2, 0.5, 1 or 2 units).
  const lead = yMax / Math.pow(10, Math.floor(Math.log10(yMax)));
  const tickCount = lead === 2 ? 4 : 5;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => (i * yMax) / tickCount);
  const xEvery = Math.max(1, Math.ceil(total / 7));

  function indexFromPointer(clientX: number): number {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return 0;
    const px = ((clientX - r.left) / r.width) * W;
    const i = Math.round(((px - M.l) / (W - M.l - M.r)) * (total - 1));
    return Math.min(total - 1, Math.max(0, i));
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight") { e.preventDefault(); setHover((h) => Math.min(total - 1, (h ?? -1) + 1)); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setHover((h) => Math.max(0, (h ?? total) - 1)); }
    else if (e.key === "Enter" && hover !== null && hover < buckets.length) onSelect?.(hover);
    else if (e.key === "Escape") setHover(null);
  }

  const hb = hover !== null && hover < buckets.length ? buckets[hover] : null;
  const hp = hover !== null && hover >= buckets.length ? projection?.points[hover - buckets.length] : null;

  return (
    <figure className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1" role="group" aria-label="Chart legend">
        {series.map((s) => {
          const off = hidden.has(s.key);
          return (
            <button
              key={s.key}
              type="button"
              aria-pressed={!off}
              onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(s.key)) n.delete(s.key); else n.add(s.key); return n; })}
              className="flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
            >
              <span aria-hidden className="h-0.5 w-4 rounded" style={{ background: s.color, opacity: off ? 0.25 : 1, height: 3 }} />
              <span className={off ? "line-through opacity-60" : ""}>{s.label}</span>
            </button>
          );
        })}
        {compare && <span className="flex items-center gap-1.5 text-sm text-ink-muted"><span aria-hidden className="w-4 border-t-2 border-dashed border-ink-subtle" />{compare.label}</span>}
        {projection && <span className="flex items-center gap-1.5 text-sm text-ink-muted"><span aria-hidden className="h-2.5 w-4 rounded-sm" style={{ background: projection.color, opacity: 0.2 }} />{projection.label}</span>}
      </div>

      <div className="relative">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 rounded-lg"
          role="img"
          tabIndex={0}
          aria-labelledby={`${uid}-t`}
          onKeyDown={onKey}
          onPointerMove={(e) => setHover(indexFromPointer(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => { const i = indexFromPointer(e.clientX); if (i < buckets.length) onSelect?.(i); }}
        >
          <title id={`${uid}-t`}>{series.map((s) => s.label).join(" and ")} by {bucketKind}. Use the arrow keys to read each period; press Enter to open its records.</title>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} stroke="#e6e8ec" strokeWidth={1} />
              <text x={M.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#5b6472" className="tabular">{compactKobo(t)}</text>
            </g>
          ))}
          {Array.from({ length: total }, (_, i) => i).filter((i) => i % xEvery === 0).map((i) => {
            const start = i < buckets.length ? buckets[i].bucket_start : projection!.points[i - buckets.length].start;
            return <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="#5b6472">{labelFor(start, bucketKind)}</text>;
          })}

          {projection && nProj > 0 && (
            <g>
              <line x1={x(buckets.length - 0.5)} x2={x(buckets.length - 0.5)} y1={M.t} y2={H - M.b} stroke="#8a93a0" strokeDasharray="3 3" />
              <text x={x(buckets.length - 0.5) + 4} y={M.t + 10} fontSize={10} fill="#5b6472">forecast →</text>
              <path
                d={`${projection.points.map((p, i) => `${i ? "L" : "M"}${x(buckets.length + i).toFixed(1)},${y(p.high).toFixed(1)}`).join("")}${[...projection.points].reverse().map((p, i) => `L${x(buckets.length + nProj - 1 - i).toFixed(1)},${y(p.low).toFixed(1)}`).join("")}Z`}
                fill={projection.color} opacity={0.18}
              />
              <path d={projection.points.map((p, i) => `${i ? "L" : "M"}${x(buckets.length + i).toFixed(1)},${y(p.point).toFixed(1)}`).join("")} stroke={projection.color} strokeWidth={2} strokeDasharray="5 4" fill="none" strokeLinecap="round" />
            </g>
          )}

          {compare && <path d={path(compare.values.slice(0, buckets.length))} stroke="#8a93a0" strokeWidth={2} strokeDasharray="4 4" fill="none" strokeLinecap="round" />}
          {visible.map((s) => {
            const vals = buckets.map((b) => s.value(b));
            const solidTo = lastComplete ? vals.length : vals.length - 1;
            return (
              <g key={s.key}>
                <path d={path(vals, 0, Math.max(solidTo, 0))} stroke={s.color} strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
                {!lastComplete && vals.length > 1 && <path d={path(vals, vals.length - 2, vals.length)} stroke={s.color} strokeWidth={2} strokeDasharray="3 3" fill="none" />}
                {buckets.length <= 45 && vals.map((v, i) => v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 4.5 : 2.5} fill={s.color} stroke="#fff" strokeWidth={hover === i ? 2 : 1} />)}
              </g>
            );
          })}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={M.t} y2={H - M.b} stroke="#8a93a0" strokeWidth={1} />}
        </svg>

        {(hb || hp) && hover !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-1 z-10 min-w-40 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-md"
            style={{ left: `${Math.min(70, Math.max(0, (x(hover) / W) * 100 - 12))}%` }}
          >
            {hb && (
              <>
                <p className="font-semibold text-ink">{hb.from === hb.to ? labelFor(hb.from, "day") : `${labelFor(hb.from, "day")} – ${labelFor(hb.to, "day")}`}{!hb.complete && " · in progress"}</p>
                {visible.map((s) => (
                  <p key={s.key} className="mt-1 flex items-center justify-between gap-3 text-ink-muted">
                    <span className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.label}</span>
                    <span className="tabular text-ink">{s.value(hb) === null ? "—" : formatKobo(s.value(hb)!)}</span>
                  </p>
                ))}
                {compare && <p className="mt-1 flex justify-between gap-3 text-ink-muted"><span>{compare.label}</span><span className="tabular text-ink">{compare.values[hover!] == null ? "—" : formatKobo(compare.values[hover!]!)}</span></p>}
                <p className="mt-1 text-ink-subtle">{hb.sales_count} {hb.sales_count === 1 ? "sale" : "sales"}</p>
              </>
            )}
            {hp && (
              <>
                <p className="font-semibold text-ink">{labelFor(hp.start, bucketKind)} · forecast</p>
                <p className="mt-1 text-ink-muted">Expected <span className="tabular text-ink">{formatKobo(hp.point)}</span></p>
                <p className="text-ink-muted">Likely range <span className="tabular text-ink">{formatKobo(hp.low)} – {formatKobo(hp.high)}</span></p>
              </>
            )}
          </div>
        )}
      </div>
    </figure>
  );
}

/** Horizontal bars for rankings (products, customers). Value text sits in the ink colour. */
export function BarList(props: { rows: { key: string; label: string; value: number; sub?: string; onClick?: () => void }[]; color?: string; format?: (v: number) => string }) {
  const { rows, color = SERIES_COLOR.revenue, format = formatKobo } = props;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => {
        const inner = (
          <>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-ink">{r.label}</span>
              <span className="tabular shrink-0 text-ink">{format(r.value)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-canvas" aria-hidden>
              <div className="h-2 rounded-full" style={{ width: `${Math.max(2, (r.value / max) * 100)}%`, background: color }} />
            </div>
            {r.sub && <p className="mt-0.5 text-xs text-ink-subtle">{r.sub}</p>}
          </>
        );
        return (
          <li key={r.key}>
            {r.onClick ? <button type="button" onClick={r.onClick} className="block w-full rounded-md px-1 py-0.5 text-left hover:bg-canvas">{inner}</button> : inner}
          </li>
        );
      })}
    </ul>
  );
}
