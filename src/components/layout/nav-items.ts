import { BarChart3, ChartLine, History, House, Languages, MessageCircle, ReceiptText, Users } from "lucide-react";
import type { NavItem } from "@/types";

/** Desktop sidebar: every destination. */
export const NAV_ITEMS: NavItem[] = [
  { href: "/home", label: "Home", description: "Yesterday, the week and stock", icon: House },
  { href: "/assistant", label: "Muyiwa", description: "Your AI shop manager", icon: MessageCircle },
  { href: "/interpreter", label: "Interpreter", description: "English ⇄ Yoruba at the counter", icon: Languages },
  { href: "/records", label: "Records", description: "Sales, expenses, repayments", icon: ReceiptText },
  { href: "/customers", label: "Customers & Stock", description: "People and products", icon: Users },
  { href: "/analytics", label: "Analytics", description: "Trends, products, customers, forecasts", icon: ChartLine },
  { href: "/summary", label: "Summary", description: "Today and this week", icon: BarChart3 },
  { href: "/history", label: "Conversations", description: "Past chats with Muyiwa", icon: History },
];

const byHref = (h: string) => NAV_ITEMS.find((n) => n.href === h)!;
/** Mobile floating bar: four daily destinations (Muyiwa himself floats as a bubble). The rest live behind the "⋯" button. */
export const MOBILE_ITEMS: NavItem[] = ["/home", "/records", "/customers", "/summary"].map(byHref);
export const MORE_ITEMS: NavItem[] = ["/interpreter", "/assistant", "/history", "/analytics"].map(byHref);

export function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}
