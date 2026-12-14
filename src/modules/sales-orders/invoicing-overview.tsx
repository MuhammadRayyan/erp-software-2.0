import type { AmountBreakdown } from "./order-invoicing-math";

type Amounts = { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };

function amountText(minor: number, minorUnit: number) {
  return (minor / 10 ** minorUnit).toLocaleString("en", { minimumFractionDigits: minorUnit, maximumFractionDigits: minorUnit });
}

/**
 * A sales order's invoicing at a glance: the order, what is invoiced (posted),
 * in draft and left, each excluding VAT, its VAT and the total; optionally
 * this invoice (convert dialog) and what the customer has paid (order page).
 */
export function InvoicingOverview({
  currencyCode,
  minorUnit,
  amounts,
  thisInvoice,
  payments,
  paymentLabels = { received: "Received", credited: "Credited" },
  noun = "order",
}: {
  currencyCode: string;
  minorUnit: number;
  amounts: Amounts;
  /** The invoice about to be made; "pending" while it is worked out. */
  thisInvoice?: AmountBreakdown | "pending" | null;
  /** Received, credited by credit notes and still due on the posted invoices (order page). */
  payments?: { receivedMinor: number; creditedMinor?: number; dueMinor: number };
  /** Purchases: "Paid" and "Debited" in place of "Received" and "Credited". */
  paymentLabels?: { received: string; credited: string };
  /** What is being invoiced: "order", or "pro forma" for one with no order. */
  noun?: string;
}) {
  const above = {
    net: Math.max(0, amounts.invoiced.net + amounts.inDraft.net - amounts.ordered.net),
    vat: Math.max(0, amounts.invoiced.vat + amounts.inDraft.vat - amounts.ordered.vat),
  };
  const rows: { label: string; value: AmountBreakdown; strong?: boolean }[] = [
    { label: noun.charAt(0).toUpperCase() + noun.slice(1), value: amounts.ordered },
    { label: "Invoiced", value: amounts.invoiced },
    ...(amounts.inDraft.total !== 0 || amounts.inDraft.net !== 0 ? [{ label: "In draft", value: amounts.inDraft }] : []),
    { label: "Remaining", value: amounts.remaining, strong: true },
    ...(above.net > 0 ? [{ label: `Above the ${noun}`, value: { net: above.net, vat: above.vat, total: above.net + above.vat } }] : []),
  ];
  const cell = (minor: number) => <td className="money py-1 pl-3 text-right">{amountText(minor, minorUnit)}</td>;
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-surface-muted/50 px-3 py-2">
      <table className="w-full text-sm" aria-label="Invoicing of the order">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="py-1 text-left font-normal">{currencyCode}</th>
            <th className="py-1 pl-3 text-right font-normal">Excl. VAT</th>
            <th className="py-1 pl-3 text-right font-normal">VAT</th>
            <th className="py-1 pl-3 text-right font-normal">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className={row.strong ? "font-semibold" : undefined}>
              <th scope="row" className={`py-1 text-left ${row.strong ? "" : "font-normal text-muted-foreground"}`}>{row.label}</th>
              {cell(row.value.net)}{cell(row.value.vat)}{cell(row.value.total)}
            </tr>
          ))}
          {thisInvoice !== undefined && thisInvoice !== null && (
            <tr className="border-t border-border font-semibold">
              <th scope="row" className="py-1.5 text-left">This invoice</th>
              {thisInvoice === "pending"
                ? <td colSpan={3} className="py-1.5 pl-3 text-right text-muted-foreground">…</td>
                : <>{cell(thisInvoice.net)}{cell(thisInvoice.vat)}{cell(thisInvoice.total)}</>}
            </tr>
          )}
          {thisInvoice === null && (
            <tr className="border-t border-border font-semibold">
              <th scope="row" className="py-1.5 text-left">This invoice</th>
              <td colSpan={3} className="py-1.5 pl-3 text-right text-muted-foreground">—</td>
            </tr>
          )}
          {payments && (
            <>
              <tr className="border-t border-border">
                <th scope="row" className="py-1 text-left font-normal text-muted-foreground">{paymentLabels.received}</th>
                <td colSpan={2} />{cell(payments.receivedMinor)}
              </tr>
              {(payments.creditedMinor ?? 0) > 0 && (
                <tr>
                  <th scope="row" className="py-1 text-left font-normal text-muted-foreground">{paymentLabels.credited}</th>
                  <td colSpan={2} />{cell(payments.creditedMinor ?? 0)}
                </tr>
              )}
              <tr className="font-semibold">
                <th scope="row" className="py-1 text-left">Balance due</th>
                <td colSpan={2} />{cell(payments.dueMinor)}
              </tr>
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}
