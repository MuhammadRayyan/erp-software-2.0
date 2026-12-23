import { ListDateFilter, STATEMENT_DATE_PRESETS } from "@/components/list-date-filter";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { getDocumentPdfAccess } from "@/core/permissions/document-pdf-access";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { statementAsOf, statementOptions, type StatementType } from "@/modules/document-templates/statement-data";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getCustomerStatement } from "./customer-statement-service";
import { getSupplierStatement } from "./supplier-statement-service";
import { StatementActions } from "./statement-actions";
import { statementTotalsByCurrency } from "./statement-summary";

type Side = "customer" | "supplier";

/** The open tab (the page as it prints, or its transactions): the party's page has tabs of its own in `tab`. */
const VIEW_PARAM = "view";

/**
 * A customer's or supplier's statement: a period filter, every posted
 * movement with its running balance, and the statement as it prints with its
 * template, fields, PDF and email. It is the Statement tab of the party page
 * and the statement reports; `pageHref` is that page's address, so the period
 * filter keeps it open.
 */
export function PartyStatementPanel({
  business,
  userId,
  side,
  partyId,
  pageHref,
  filters,
}: {
  business: { id: string; name: string; currency: string };
  userId: string;
  side: Side;
  partyId: string;
  /** The page this panel is on, with the query that opens it (e.g. `?tab=statement`). */
  pageHref: string;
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

  const [pathname, pageQuery = ""] = pageHref.split("?");
  const filterParams = new URLSearchParams(pageQuery);
  for (const [key, value] of Object.entries(period)) if (value) filterParams.set(key, value);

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
        },
        partyEmail,
        { businessId, userId, templateType: documentType },
      )
    : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center rounded-lg border border-border bg-surface lg:pr-3">
        <ListDateFilter
          className="min-w-0 basis-full overflow-x-auto border-b-0 bg-transparent lg:flex-1 lg:basis-0"
          pathname={pathname}
          searchParams={filterParams}
          initialFrom={period.from ?? ""}
          initialTo={period.to ?? ""}
          fromLabel="Period from"
          toLabel="Period to"
          presets={STATEMENT_DATE_PRESETS}
          keepParam={VIEW_PARAM}
        />
        {email && <StatementActions businessId={businessId} documentType={documentType} partyId={partyId} period={period} pdfHref={view.pdfUrl} emailDefaults={email} />}
      </div>

      <DocumentViewLayout
        data={view.data}
        settings={view.settings}
        variant={view.variant}
        templatePicker={view.templatePicker}
        defaultView="operations"
        tabParam={VIEW_PARAM}
        childrenLabel="Transactions"
      >
        <section aria-label="Statement" className="data-panel overflow-hidden">
          {rows.length ? (
            <div className="overflow-x-auto">
              <table className="data-table min-w-table-xl">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Reference</th>
                    <th>Description</th>
                    <th className="text-right!">Debit</th>
                    <th className="text-right!">Credit</th>
                    <th className="text-right!">{side === "customer" ? "Running balance" : "Payable balance"}</th>
                    {foreign && <th className="text-right!">In {business.currency}</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={`${row.date}-${row.entry_number}-${row.source_type}-${row.currency_code}`}
                      className={row.source_type === "opening_balance" ? "bg-surface-muted/40 font-medium italic" : undefined}
                    >
                      <td>{formatDate(row.date)}</td>
                      <td>{journalSourceLabel(row.source_type)}</td>
                      <td className="tabular">{row.source_type === "opening_balance" ? "" : row.reference || row.entry_number}</td>
                      <td className="text-muted-foreground">{row.description}</td>
                      <td className="money text-right">{row.debit_minor ? formatMoney(row.debit_minor, row.currency_code) : "—"}</td>
                      <td className="money text-right">{row.credit_minor ? formatMoney(row.credit_minor, row.currency_code) : "—"}</td>
                      <td className="money text-right font-medium">{formatMoney(row.balanceMinor, row.currency_code)}</td>
                      {foreign && <td className="money text-right text-muted-foreground">{row.source_type === "opening_balance" ? "" : formatMoney(baseMovement(row), business.currency)}</td>}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  {totals.map((total, index) => (
                    <tr
                      key={total.currencyCode}
                      className={index === 0 ? "border-t-2 border-border bg-surface-muted/30 font-semibold" : "bg-surface-muted/30 font-semibold"}
                    >
                      <td colSpan={4} className="text-right">
                        {totals.length > 1 ? `Total in ${total.currencyCode}` : "Period total"} ({countLabel(total.transactionCount, "transaction")})
                      </td>
                      <td className="money text-right">{formatMoney(total.debitMinor, total.currencyCode)}</td>
                      <td className="money text-right">{formatMoney(total.creditMinor, total.currencyCode)}</td>
                      <td className="money text-right font-bold text-primary">{formatMoney(total.balanceMinor, total.currencyCode)}</td>
                      {foreign && <td />}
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
      </DocumentViewLayout>
    </div>
  );
}
