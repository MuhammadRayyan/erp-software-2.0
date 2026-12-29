import { ListToolbar } from "@/components/list-toolbar";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { getDocumentPdfAccess } from "@/core/permissions/document-pdf-access";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { statementAsOf, statementOptions, type StatementType } from "@/modules/document-templates/statement-data";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getCustomerStatement } from "./customer-statement-service";
import { getSupplierStatement } from "./supplier-statement-service";
import { StatementActions, StatementPeriodFilter } from "./statement-actions";
import { statementTotalsByCurrency } from "./statement-summary";

type Side = "customer" | "supplier";

/**
 * A customer's or supplier's statement: a period filter, every posted
 * movement with its running balance, and the statement's PDF and email, which
 * print with the default statement template (Settings > PDF templates). It is
 * the Statement tab of the party page and the statement reports.
 */
export function PartyStatementPanel({
  business,
  userId,
  side,
  partyId,
  filters,
}: {
  business: { id: string; name: string; currency: string };
  userId: string;
  side: Side;
  partyId: string;
  filters: { from?: string | string[]; to?: string | string[]; currency?: string | string[] };
}) {
  const businessId = business.id;
  const documentType: StatementType = `${side}-statement`;
  const options = statementOptions(filters);
  const period = { from: options.fromDate ?? undefined, to: options.toDate ?? undefined, currency: options.currencyCode ?? undefined };
  // Without an end date it runs to today, as it prints; later-dated documents are counted, not shown.
  const asOf = statementAsOf(options);
  const all = side === "customer"
    ? getCustomerStatement(businessId, userId, partyId, options)
    : getSupplierStatement(businessId, userId, partyId, options);
  const rows = all.filter((row) => row.date <= asOf);
  const later = all.length - rows.length;

  // One total per currency: amounts in different currencies are never added.
  const totals = statementTotalsByCurrency(rows);
  const foreign = totals.some((total) => total.currencyCode !== business.currency);
  const baseMovement = (row: (typeof rows)[number]) => (side === "customer" ? row.base_debit_minor - row.base_credit_minor : row.base_credit_minor - row.base_debit_minor);

  const view = getDocumentViewData(businessId, userId, business.name, business.currency, documentType, partyId, options);
  const partyEmail = view.data.customerEmail ?? "";
  const email = getDocumentPdfAccess(businessId, userId, documentType)
    ? buildDocumentEmailDefaults(
        {
          ...buildDocumentEmailContext(business.name, "Statement", {
            currencyCode: view.currency,
            documentNumber: "Statement",
            documentDate: asOf,
            dueDate: "-",
            partyName: view.data.customerName,
            totalMinor: view.totalMinor,
          }, partyEmail),
          total: view.balanceText!,
          balance: view.balanceText!,
          // Nothing owed, or a credit: the text doesn't ask for money.
          payment: side === "supplier" ? undefined : view.totalMinor > 0 ? "open" : "paid",
        },
        partyEmail,
        { businessId, userId, templateType: documentType },
      )
    : null;

  return (
    <div>
      <ListToolbar>
        <StatementPeriodFilter />
        {email && <StatementActions businessId={businessId} documentType={documentType} partyId={partyId} period={period} pdfHref={view.pdfUrl} emailDefaults={email} />}
      </ListToolbar>

      <section aria-label="Statement" className="data-panel overflow-hidden">
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="data-table sm:min-w-table-xl">
              <thead>
                <tr>
                  <th>Date</th>
                  <th className="max-sm:hidden">Type</th>
                  <th>Reference</th>
                  <th className="max-sm:hidden">Description</th>
                  <th className="text-right! max-sm:hidden">Debit</th>
                  <th className="text-right! max-sm:hidden">Credit</th>
                  <th className="text-right! sm:hidden">Amount</th>
                  <th className="text-right!">{side === "customer" ? "Running balance" : "Payable balance"}</th>
                  {foreign && <th className="text-right! max-sm:hidden">In {business.currency}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={`${row.date}-${row.entry_number}-${row.source_type}-${row.currency_code}`}
                    className={row.source_type === "opening_balance" ? "bg-surface-muted/40 font-medium italic" : undefined}
                  >
                    <td>{formatDate(row.date)}</td>
                    <td className="max-sm:hidden">{journalSourceLabel(row.source_type)}</td>
                    <td className="tabular">
                      {row.source_type === "opening_balance" ? "" : row.reference || row.entry_number}
                      <span className="block text-muted-foreground sm:hidden">{journalSourceLabel(row.source_type)}</span>
                    </td>
                    <td className="text-muted-foreground max-sm:hidden">{row.description}</td>
                    <td className="money text-right max-sm:hidden">{row.debit_minor ? formatMoney(row.debit_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right max-sm:hidden">{row.credit_minor ? formatMoney(row.credit_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right sm:hidden">{row.debit_minor || row.credit_minor ? formatMoney(side === "customer" ? row.debit_minor - row.credit_minor : row.credit_minor - row.debit_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right font-medium">{formatMoney(row.balanceMinor, row.currency_code)}</td>
                    {foreign && <td className="money text-right text-muted-foreground max-sm:hidden">{row.source_type === "opening_balance" ? "" : formatMoney(baseMovement(row), business.currency)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {totals.map((total, index) => (
                  <tr
                    key={total.currencyCode}
                    className={index === 0 ? "border-t-2 border-border bg-surface-muted/30 font-semibold" : "bg-surface-muted/30 font-semibold"}
                  >
                    <td className="max-sm:hidden" />
                    <td className="max-sm:hidden" />
                    <td colSpan={2} className="text-right max-sm:text-left">
                      {totals.length > 1 ? `Total in ${total.currencyCode}` : "Period total"} ({countLabel(total.transactionCount, "transaction")})
                    </td>
                    <td className="money text-right max-sm:hidden">{formatMoney(total.debitMinor, total.currencyCode)}</td>
                    <td className="money text-right max-sm:hidden">{formatMoney(total.creditMinor, total.currencyCode)}</td>
                    <td className="money text-right sm:hidden">{formatMoney(side === "customer" ? total.debitMinor - total.creditMinor : total.creditMinor - total.debitMinor, total.currencyCode)}</td>
                    <td className="money text-right font-bold text-primary">{formatMoney(total.balanceMinor, total.currencyCode)}</td>
                    {foreign && <td className="max-sm:hidden" />}
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium">No posted activity{period.from || period.to ? " in this period" : ""}</p>
          </div>
        )}
        {later > 0 && <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{countLabel(later, "later-dated transaction")} not shown. Set an end date to include {later === 1 ? "it" : "them"}.</p>}
      </section>
    </div>
  );
}
