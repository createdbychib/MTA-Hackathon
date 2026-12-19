import type { ExpenseCategory, Json, PaymentMethod, PaymentStatus } from "@/types/database";

// ── Labels ───────────────────────────────────────────────────────────────
export const EXPENSE_CATEGORIES: { value: ExpenseCategory; label: string }[] = [
  { value: "stock_purchase", label: "Stock purchase" },
  { value: "transport", label: "Transportation" },
  { value: "rent", label: "Rent" },
  { value: "electricity", label: "Electricity / fuel" },
  { value: "staff", label: "Staff payments" },
  { value: "packaging", label: "Packaging" },
  { value: "other", label: "Other" },
];
export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "transfer", label: "Bank transfer" },
  { value: "pos", label: "POS" },
  { value: "other", label: "Other" },
];
export const categoryLabel = (c: string | null) => EXPENSE_CATEGORIES.find((x) => x.value === c)?.label ?? "—";
export const methodLabel = (m: string | null) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? null;
export const STATUS_LABEL: Record<PaymentStatus, string> = {
  paid: "Paid",
  partial: "Part-paid",
  unpaid: "Unpaid",
  reversed: "Reversed",
};

// ── RPC result shapes (returned and verified by the database) ───────────
export type SaleResult = {
  transaction_id: string;
  reference_number: string;
  customer_id: string | null;
  customer_name: string | null;
  transaction_date: string;
  total_amount_kobo: number;
  amount_paid_kobo: number;
  repaid_kobo: number;
  outstanding_kobo: number;
  payment_status: PaymentStatus;
  status: string;
  items: { description: string; quantity: number; unit_price_kobo: number; line_total_kobo: number }[];
  replayed: boolean;
};
export type RepaymentResult = {
  repayment_id: string;
  reference_number: string;
  transaction_reference: string;
  amount_kobo: number;
  payment_date: string;
  sale_outstanding_kobo: number;
  customer_outstanding_kobo: number;
  replayed: boolean;
};
export type ExpenseResult = {
  expense_id: string;
  reference_number: string;
  category: ExpenseCategory;
  amount_kobo: number;
  expense_date: string;
  replayed: boolean;
};
export type PeriodTotals = {
  from: string;
  to: string;
  sales_count: number;
  sales_revenue_kobo: number;
  paid_at_sale_kobo: number;
  credit_given_kobo: number;
  repayments_received_kobo: number;
  cash_received_kobo: number;
  expenses_kobo: number;
};
export type FinancialSummary = {
  as_of: string;
  timezone: string;
  today: PeriodTotals;
  week: PeriodTotals;
  week_days: { date: string; sales_revenue_kobo: number; expenses_kobo: number; is_future: boolean }[];
  outstanding_debt_kobo: number;
  total_repayments_kobo: number;
  profit: { available: boolean; reason: string };
};
export type CustomerBalance = {
  customer_id: string;
  name: string;
  phone_number: string | null;
  total_sales_kobo: number;
  credit_given_kobo: number;
  repaid_kobo: number;
  outstanding_kobo: number;
  sales_count: number;
  open_sales_count: number;
};

/** Narrow a jsonb RPC result after checking the identifying key is present. */
export function asResult<T>(data: Json | null, key: keyof T & string): T {
  if (!data || typeof data !== "object" || Array.isArray(data) || !(key in data)) {
    throw new Error("Unexpected response from the server.");
  }
  return data as unknown as T;
}

// ── Errors ───────────────────────────────────────────────────────────────
export type LedgerError = { message: string; kind: "validation" | "auth" | "forbidden" | "network" | "unknown" };

/** Turns a PostgREST/RPC error into a trader-friendly message. */
export function toLedgerError(error: { code?: string; message?: string; hint?: string | null } | null | undefined): LedgerError {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  if (code === "28000" || code === "PGRST301" || /jwt/i.test(message)) {
    return { kind: "auth", message: "Your session has ended. Please sign in again." };
  }
  if (code === "42501") return { kind: "forbidden", message: "You don't have access to this business record." };
  if (code === "22023" || code === "55000") {
    if (error?.hint === "idempotency_conflict") {
      return {
        kind: "validation",
        message: "An earlier attempt with different details may already have been saved. Check Records before trying again.",
      };
    }
    return { kind: "validation", message }; // messages are written for traders in the database
  }
  if (/failed to fetch|network|load failed/i.test(message)) {
    return { kind: "network", message: "Couldn't reach the server. Your entry was kept — tap Retry. It won't be saved twice." };
  }
  return { kind: "unknown", message: "Something went wrong and nothing was confirmed. Please try again." };
}

/** Africa/Lagos calendar date, YYYY-MM-DD. */
export function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
}

const dateFormatter = new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "2026-12-16" → "16 Dec 2026" (date-only values, no timezone shift). */
export function formatDate(isoDate: string): string {
  return dateFormatter.format(new Date(`${isoDate}T00:00:00Z`));
}
