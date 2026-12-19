// Seeds the e2e database with two traders and hand-checkable ledgers (see docs/VALIDATION_1_2.md for the arithmetic).
// Dates are offsets from "today" in Africa/Lagos, so expected figures do not depend on the weekday.
import pg from "pg";
import { asUser, createTrader } from "../../tests/muyiwa/harness.ts";

export const USERS = { chib: { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "chib@e2e.test" }, ada: { id: "bbbbbbbb-0000-4000-8000-000000000002", email: "ada@e2e.test" } };
export const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
export const offset = (today: string, n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

export async function seed(pool: pg.Pool) {
  const today = lagosToday(); const d = (n: number) => offset(today, n);
  const bizC = await createTrader(pool, USERS.chib.id, "Chib Provisions");
  await pool.query("update auth.users set email = $2 where id = $1", [USERS.chib.id, USERS.chib.email]);
  const bizA = await createTrader(pool, USERS.ada.id, "Ada Foods");
  await pool.query("update auth.users set email = $2 where id = $1", [USERS.ada.id, USERS.ada.email]);
  const id = () => crypto.randomUUID();
  await asUser(pool, USERS.chib.id, async (c) => {
    const one = async (sql: string, v: unknown[] = []) => (await c.query(sql, v)).rows[0];
    const prod = async (name: string, unit: string, price: number, cost: number | null, stock: number, low: number) =>
      (await one("insert into public.products (business_id, name, unit, selling_price_kobo, purchase_cost_kobo, quantity_in_stock, low_stock_threshold) values ($1,$2,$3,$4,$5,$6,$7) returning id", [bizC, name, unit, price, cost, stock, low])).id as string;
    const rice = await prod("Rice", "bag", 70000, 60000, 2, 5), garri = await prod("Garri", "bag", 20000, null, 50, 5), soap = await prod("Soap", "carton", 100000, 80000, 0, 3);
    const cust = async (n: string) => (await one("insert into public.customers (business_id, name) values ($1,$2) returning id", [bizC, n])).id as string;
    const tunde = await cust("Mama Tunde"), musa = await cust("Alhaji Musa"), ngozi = await cust("Ngozi");
    const sale = async (cu: string, items: object[], paid: number, day: string) => (await one("select (public.record_sale($1,$2,$3::jsonb,$4,$5,null,null,null,$6::date)->>'transaction_id') as id", [bizC, id(), JSON.stringify(items), paid, cu, day])).id as string;
    const line = (desc: string, q: number, p: number, pid?: string) => ({ description: desc, quantity: q, unit_price_kobo: p, ...(pid ? { product_id: pid } : {}) });
    const s1 = await sale(tunde, [line("Rice", 2, 70000, rice)], 140000, d(0));
    const s2 = await sale(tunde, [line("Garri", 3, 20000, garri)], 20000, d(1));
    const s3 = await sale(musa, [line("Rice", 4, 70000, rice)], 100000, d(2));
    await sale(ngozi, [line("Soap", 1, 100000, soap)], 100000, d(5));
    await sale(musa, [line("Rice", 1, 70000, rice)], 70000, d(8));
    await sale(ngozi, [line("Garri", 10, 20000, garri)], 200000, d(10));
    const s7 = await sale(tunde, [line("Beans", 1, 500000)], 500000, d(3));
    await one("select public.reverse_sale($1,$2,'entered by mistake')", [bizC, s7]);
    const exp = async (cat: string, amt: number, day: string) => (await one("select (public.record_expense($1,$2,$3,$4,null,null,$5::date)->>'expense_id') as id", [bizC, id(), cat, amt, day])).id as string;
    await exp("transport", 30000, d(1)); await exp("stock_purchase", 400000, d(4)); await exp("transport", 20000, d(9));
    const e4 = await exp("rent", 1000000, d(2)); await one("select public.reverse_expense($1,$2,'wrong month')", [bizC, e4]);
    const rep = async (tx: string, amt: number, day: string) => (await one("select (public.record_repayment($1,$2,$3,$4,null,$5::date,null)->>'repayment_id') as id", [bizC, id(), tx, amt, day])).id as string;
    await rep(s2, 20000, d(0)); await rep(s3, 50000, d(1));
    const r3 = await rep(s3, 40000, d(2)); await one("select public.reverse_repayment($1,$2,'bounced')", [bizC, r3]);
    void s1;
  });
  // Ada: twelve weeks of steady sales (enough history to forecast) in a separate business.
  await asUser(pool, USERS.ada.id, async (c) => {
    const cu = (await c.query("insert into public.customers (business_id, name) values ($1,'Ada Customer') returning id", [bizA])).rows[0].id;
    for (let w = 0; w < 12; w++) await c.query("select public.record_sale($1,$2,$3::jsonb,$4,$5,null,null,null,$6::date)", [bizA, crypto.randomUUID(), JSON.stringify([{ description: "Goods", quantity: 1, unit_price_kobo: 100000 + (11 - w) * 5000 }]), 100000 + (11 - w) * 5000, cu, offset(today, w * 7 + 2)]);
  });
  return { today, bizC, bizA };
}
if (process.argv[1]?.endsWith("seed.ts")) {
  const { freshDatabase } = await import("../../tests/muyiwa/harness.ts");
  const pool = await freshDatabase(process.env.E2E_DB ?? "mta_e2e");
  console.log(JSON.stringify(await seed(pool)));
  await pool.end();
}
