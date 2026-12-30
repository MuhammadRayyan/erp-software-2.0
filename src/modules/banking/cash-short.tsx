import { formatMoney } from "@/core/format";

/** Under "Paid from": the cash box holds less than is paid out of it. Said, never refused; nothing for a bank account. */
export function CashShort({ cash, accountId, name, amountMinor, ownMinor = 0, currency }: {
  /** `cashInHand`. */
  cash: Record<string, number>;
  accountId: string;
  name?: string;
  /** In the account's currency; null while it can't be told. */
  amountMinor: number | null;
  /** Of a posted one being edited: what it took from this account itself. */
  ownMinor?: number;
  currency: string;
}) {
  const held = cash[accountId];
  if (held === undefined || !amountMinor || amountMinor <= held + ownMinor) return null;
  return <p role="status" className="text-xs text-warning">{name ?? "It"} has only <span className="money">{formatMoney(Math.max(0, held + ownMinor), currency)}</span>.</p>;
}
