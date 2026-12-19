import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Customer, Product } from "@/types/database";

export type CustomerListItem = Pick<Customer, "id" | "name" | "phone_number" | "notes">;
export type ProductListItem = Pick<
  Product,
  "id" | "name" | "unit" | "selling_price_kobo" | "quantity_in_stock" | "low_stock_threshold"
>;

export type CatalogResult =
  | { ok: true; customers: CustomerListItem[]; products: ProductListItem[] }
  | { ok: false; message: string };

const LIST_LIMIT = 500;

/**
 * Customers and products for one business, read with the user's session.
 * RLS restricts rows to businesses the user belongs to; the explicit
 * business_id filter scopes the result to the active business.
 */
export async function getCatalog(businessId: string): Promise<CatalogResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: "Supabase is not configured." };

  const [customers, products] = await Promise.all([
    supabase
      .from("customers")
      .select("id, name, phone_number, notes")
      .eq("business_id", businessId)
      .order("name", { ascending: true })
      .limit(LIST_LIMIT),
    supabase
      .from("products")
      .select("id, name, unit, selling_price_kobo, quantity_in_stock, low_stock_threshold")
      .eq("business_id", businessId)
      .order("name", { ascending: true })
      .limit(LIST_LIMIT),
  ]);

  if (customers.error || products.error) {
    return { ok: false, message: "We couldn't load your customers and stock. Please refresh to try again." };
  }

  return {
    ok: true,
    customers: customers.data,
    // numeric columns arrive as numbers from PostgREST; coerce defensively.
    products: products.data.map((p) => ({
      ...p,
      quantity_in_stock: p.quantity_in_stock === null ? null : Number(p.quantity_in_stock),
      low_stock_threshold: p.low_stock_threshold === null ? null : Number(p.low_stock_threshold),
    })),
  };
}
