"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export type TabOption<T extends string> = { value: T; label: string };

type SegmentedTabsProps<T extends string> = {
  options: TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  idPrefix: string;
};

/** Accessible tab list (arrow-key navigation). Panels use `${idPrefix}-panel-${value}`. */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  label,
  idPrefix,
}: SegmentedTabsProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  // Keep the selected tab visible when the strip scrolls (many tabs on a narrow phone).
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const list = listRef.current;
    if (!el || !list || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2, behavior: "smooth" });
  }, [value]);

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = (i + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
    onChange(options[next].value);
    document.getElementById(`${idPrefix}-tab-${options[next].value}`)?.focus();
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="inline-flex w-full max-w-full overflow-x-auto rounded-lg border border-line bg-canvas p-1 [scrollbar-width:none] sm:w-auto [&::-webkit-scrollbar]:hidden"
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            id={`${idPrefix}-tab-${option.value}`}
            role="tab"
            type="button"
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${option.value}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex-1 shrink-0 whitespace-nowrap rounded-md px-4 py-1.5 text-sm font-medium transition-colors sm:flex-none",
              selected ? "bg-surface text-ink shadow-sm ring-1 ring-line" : "text-ink-muted hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
