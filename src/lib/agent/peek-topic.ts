export type PeekTopic = "records" | "sales" | "expenses" | "repayments" | "customers" | "debts" | "stock";

/** Map spoken words to a topic ("my records", "debtors", "stock") or null. */
export function peekTopic(words: string): PeekTopic | null {
  const w = words.toLowerCase().replace(/\b(my|the|all|our|latest|recent|last|list of|page|tab|screen)\b/g, " ").replace(/\s+/g, " ").trim();
  if (/^(records?|transactions?|history|ledger)$/.test(w)) return "records";
  if (/^sales?$/.test(w)) return "sales";
  if (/^expenses?$/.test(w)) return "expenses";
  if (/^(repayments?|payments?)$/.test(w)) return "repayments";
  if (/^(customers?|people)$/.test(w)) return "customers";
  if (/^(debts?|debtors?|who owes( me)?|credit|outstanding)$/.test(w)) return "debts";
  if (/^(stock|inventory|products?|goods)$/.test(w)) return "stock";
  return null;
}

