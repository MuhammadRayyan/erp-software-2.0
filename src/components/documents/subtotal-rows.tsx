import { formatMoney } from "@/core/format";

/**
 * The Subtotal row of a document's totals, or — with a discount on the total —
 * Subtotal (before it), the discount and the taxable amount. `subtotalMinor`
 * is the stored subtotal, i.e. the taxable amount.
 */
export function SubtotalRows({
  subtotalMinor,
  discount,
  currency,
  minorUnit,
}: {
  subtotalMinor: number;
  discount: { netMinor: number; label: string } | null;
  currency: string;
  minorUnit?: number;
}) {
  const row = (label: string, amountMinor: number, sign = "") => (
    <div className="flex justify-between">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="money">{sign}{formatMoney(amountMinor, currency, minorUnit)}</dd>
    </div>
  );
  if (!discount) return row("Subtotal", subtotalMinor);
  return (
    <>
      {row("Subtotal", subtotalMinor + discount.netMinor)}
      {row(discount.label, discount.netMinor, "-")}
      {row("Taxable amount", subtotalMinor)}
    </>
  );
}
