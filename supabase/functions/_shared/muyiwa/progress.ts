// Truthful task progress. An event is emitted only at the moment the matching
// backend step starts or finishes (the call sites sit next to the real RPCs).
// Events are codes — never names, amounts or text — and are written in order
// without blocking the turn; `flush()` is awaited before the turn completes so
// the final event always comes last. A progress write can never fail a turn.
import type { Lang, MuyiwaStore, ProgressStage } from "./types.ts";

export interface ProgressSink {
  emit(stage: ProgressStage, detail?: string | null, lang?: Lang | null): void;
  flush(): Promise<void>;
}

export const NO_PROGRESS: ProgressSink = { emit() {}, flush: () => Promise.resolve() };

export class TurnProgress implements ProgressSink {
  private readonly store: Pick<MuyiwaStore, "reportProgress">;
  private readonly turnId: string;
  private chain: Promise<void> = Promise.resolve();
  private last = "";
  /** Every event in emission order (metrics and tests). */
  readonly emitted: { stage: ProgressStage; detail: string | null; at: number }[] = [];

  constructor(store: Pick<MuyiwaStore, "reportProgress">, turnId: string) {
    this.store = store;
    this.turnId = turnId;
  }

  emit(stage: ProgressStage, detail: string | null = null, lang: Lang | null = null): void {
    const key = `${stage}:${detail ?? ""}`;
    if (key === this.last) return; // identical state: no write
    this.last = key;
    this.emitted.push({ stage, detail, at: Date.now() });
    this.chain = this.chain
      .then(() => this.store.reportProgress(this.turnId, stage, detail, lang))
      .catch(() => {});
  }

  flush(): Promise<void> {
    return this.chain;
  }
}
