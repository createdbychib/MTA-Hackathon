"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toLedgerError, type LedgerError } from "@/lib/ledger/shared";

export type Phase = "edit" | "review" | "saving" | "done";

function newKey() {
  return crypto.randomUUID();
}

type RpcResponse = { data: unknown; error: { code?: string; message?: string; hint?: string | null } | null };

/**
 * Drives the edit → review → save → done flow for a financial form.
 * - One idempotency key per form session: retries and double-taps reuse it, so
 *   the database records the operation at most once.
 * - Success is shown only after the database returns the saved record.
 */
export function useLedgerSubmit<T>() {
  const router = useRouter();
  const keyRef = useRef<string>(newKey());
  const inFlight = useRef(false);
  const [phase, setPhase] = useState<Phase>("edit");
  const [error, setError] = useState<LedgerError | null>(null);
  const [result, setResult] = useState<T | null>(null);

  const submit = useCallback(
    async (call: (idempotencyKey: string) => PromiseLike<RpcResponse>, parse: (data: unknown) => T) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setPhase("saving");
      setError(null);
      try {
        const { data, error: rpcError } = await call(keyRef.current);
        if (rpcError) {
          setError(toLedgerError(rpcError));
          setPhase("review");
          return;
        }
        setResult(parse(data));
        setPhase("done");
        router.refresh(); // reload server data so lists/summary reflect the database
      } catch (e) {
        setError(toLedgerError({ message: e instanceof Error ? e.message : String(e) }));
        setPhase("review");
      } finally {
        inFlight.current = false;
      }
    },
    [router],
  );

  /** Start a brand-new operation (new idempotency key). */
  const reset = useCallback(() => {
    keyRef.current = newKey();
    setPhase("edit");
    setError(null);
    setResult(null);
  }, []);

  return { phase, setPhase, error, setError, result, submit, reset, saving: phase === "saving" };
}
