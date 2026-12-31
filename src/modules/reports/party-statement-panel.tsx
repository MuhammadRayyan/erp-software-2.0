import Link from "@/components/ui/link";
import { LaterEntries, ReportBody } from "@/components/reports/report-notes";
import { ListToolbar } from "@/components/list-toolbar";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { getDocumentPdfAccess } from "@/core/permissions/document-pdf-access";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { statementAsOf, statementOptions, type StatementType } from "@/modules/document-templates/statement-data";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getCustomerStatement } from "./customer-statement-service";
import { getSupplierStatement } from "./supplier-statement-service";
import { StatementActions, StatementPeriodFilter } from "./statement-actions";
import { datesReversed } from "./report-periods";
import { statementTotalsByCurrency, transactionName } from "./statement-summary";

type Side = "customer" | "supplier";

/** The amounts in the words of somebody without bookkeeping; the paper that is sent keeps debit and credit. */
const COLUMNS = {
  customer: { invoiced: "Invoiced", settled: "Paid", balance: "Owes you" },
  supplier: { invoiced: "Billed", settled: "Paid", balance: "You owe" },
};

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
  const words = COLUMNS[side];
  const links = openableLinks(businessId, userId);
  const documentType: StatementType = `${side}-statement`;
  const options = statementOptions(filters);
  const period = { from: options.fromDate ?? undefined, to: options.toDate ?? undefined, currency: options.currencyCode ?? undefined };
  const asked = { dateFrom: period.from, dateTo: period.to };
  if (datesReversed(asked)) return <div><ListToolbar><StatementPeriodFilter /></ListToolbar><ReportBody query={asked}>{null}</ReportBody></div>;
  // Without an end date it runs to today, as it prints; later-dated documents are counted, not shown.
  const asOf = statementAsOf(options);
  const all = side === "customer"
    ? getCustomerStatement(businessId, userId, partyId, options)
    : getSupplierStatement(businessId, userId, partyId, options);
  const rows = all.filter((row) => row.date <= asOf);
  const later = all.filter((row) => row.date > asOf && row.source_type !== "opening_balance").length;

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
            <table className="data-table min-w-table-md">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Document</th>
                  <th className="max-sm:hidden">Reference</th>
                  <th className="text-right! max-sm:hidden">{words.invoiced}</th>
                  <th className="text-right! max-sm:hidden">{words.settled}</th>
                  <th className="text-right! sm:hidden">Amount</th>
                  <th className="text-right!">{words.balance}</th>
                  {foreign && <th className="text-right! max-sm:hidden">In {business.currency}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const opening = row.source_type === "opening_balance";
                  const href = opening ? null : links.source(row.source_type, row.source_id);
                  const name = transactionName(row.description);
                  const [invoiced, settled] = side === "customer" ? [row.debit_minor, row.credit_minor] : [row.credit_minor, row.debit_minor];
                  return (
                    <tr key={`${row.source_type}-${row.source_id}-${row.currency_code}-${row.description}`} className={opening ? "text-muted-foreground" : undefined}>
                      <td className="sm:whitespace-nowrap">{formatDate(row.date)}</td>
                      <td className="tabular">{href ? <Link href={href} className="font-medium text-primary hover:underline">{name}</Link> : name}</td>
                      <td className="tabular text-muted-foreground max-sm:hidden">{row.reference}</td>
                      <td className="money text-right max-sm:hidden">{invoiced ? formatMoney(invoiced, row.currency_code) : "—"}</td>
                      <td className="money text-right max-sm:hidden">{settled ? formatMoney(settled, row.currency_code) : "—"}</td>
                      <td className="money text-right sm:hidden">{opening ? "—" : formatMoney(invoiced - settled, row.currency_code)}</td>
                      <td className="money text-right font-medium">{formatMoney(row.balanceMinor, row.currency_code)}</td>
                      {foreign && <td className="money text-right text-muted-foreground max-sm:hidden">{opening ? "" : formatMoney(baseMovement(row), business.currency)}</td>}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                {totals.map((total, index) => {
                  const [invoiced, settled] = side === "customer" ? [total.debitMinor, total.creditMinor] : [total.creditMinor, total.debitMinor];
                  return (
                    <tr
                      key={total.currencyCode}
                      className={index === 0 ? "border-t-2 border-border bg-surface-muted/30 font-semibold" : "bg-surface-muted/30 font-semibold"}
                    >
                      <td colSpan={2}>
                        {totals.length > 1 ? `Total in ${total.currencyCode}` : "Period total"} ({countLabel(total.transactionCount, "transaction")})
                      </td>
                      <td className="max-sm:hidden" />
                      <td className="money text-right max-sm:hidden">{formatMoney(invoiced, total.currencyCode)}</td>
                      <td className="money text-right max-sm:hidden">{formatMoney(settled, total.currencyCode)}</td>
                      <td className="money text-right sm:hidden">{formatMoney(invoiced - settled, total.currencyCode)}</td>
                      <td className="money text-right font-bold text-primary">{formatMoney(total.balanceMinor, total.currencyCode)}</td>
                      {foreign && <td className="max-sm:hidden" />}
                    </tr>
                  );
                })}
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium">No posted activity{period.from || period.to ? " in this period" : ""}</p>
          </div>
        )}
        <LaterEntries count={later} className="mt-0 border-t border-border px-4 py-2.5" />
      </section>
    </div>
  );
}
