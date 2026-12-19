// The only pages Muyiwa can open. Shared by the Edge Function (which builds the
// path) and the browser (which checks it again before calling the router).
// No imports, so the Next.js app can import it at runtime.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DESTINATION_PATHS = {
  assistant: "/assistant",
  records: "/records",
  sales_records: "/records?tab=sales",
  expense_records: "/records?tab=expenses",
  repayment_records: "/records?tab=repayments",
  customers: "/customers",
  summary: "/summary",
} as const;

export type FixedDestination = keyof typeof DESTINATION_PATHS;

export function customerPath(customerId: string): string {
  if (!UUID.test(customerId)) throw new Error("invalid customer id");
  return `/customers/${customerId.toLowerCase()}`;
}

const ALLOWED_PATH =
  /^\/(assistant|summary|customers(\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?|records(\?tab=(sales|expenses|repayments))?)$/;

/** True only for paths this app owns. Anything else (other origins, javascript:, //host…) is refused. */
export function isAllowedPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 64 && ALLOWED_PATH.test(path);
}
