"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { toLedgerError } from "@/lib/ledger/shared";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

const PHONE_RE = /^\+?[0-9][0-9 ()-]{6,19}$/;

/** Creates a customer row (RLS checks the business membership). */
export function AddCustomerDialog({ open, onClose, businessId }: { open: boolean; onClose: () => void; businessId: string }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  function clear() {
    setName("");
    setPhone("");
    setNotes("");
    setError(null);
    setSaved(null);
  }
  function close() {
    if (saving) return;
    clear();
    onClose();
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    if (!name.trim()) return setError("Enter the customer's name.");
    if (phone.trim() && !PHONE_RE.test(phone.trim())) return setError("Phone number doesn't look right. Use digits, e.g. 08031234567.");
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    inFlight.current = true;
    setSaving(true);
    setError(null);
    const { data, error: err } = await supabase
      .from("customers")
      .insert({ business_id: businessId, name: name.trim(), phone_number: phone.trim() || null, notes: notes.trim() || null })
      .select("id, name")
      .single();
    inFlight.current = false;
    setSaving(false);
    if (err || !data) {
      setError(toLedgerError(err).message);
      return;
    }
    setSaved(data.name);
    router.refresh();
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissible={!saving}
      title={saved ? "Customer added" : "Add a customer"}
      footer={
        saved ? (
          <>
            <Button variant="secondary" onClick={clear}>
              Add another
            </Button>
            <Button onClick={close}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="customer-form" loading={saving}>
              {saving ? "Saving…" : "Save customer"}
            </Button>
          </>
        )
      }
    >
      {saved ? (
        <p className="text-sm text-ink">
          <span className="font-medium">{saved}</span> was saved. You can now sell to them on credit and track what they owe.
        </p>
      ) : (
        <form id="customer-form" onSubmit={save} className="space-y-4" noValidate>
          {error && <Notice tone="danger">{error}</Notice>}
          <Input label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mama Bisi" />
          <Input label="Phone (optional)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="08031234567" />
          <Input label="Notes (optional)" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Shop 12, Oja Oba" />
        </form>
      )}
    </Dialog>
  );
}
