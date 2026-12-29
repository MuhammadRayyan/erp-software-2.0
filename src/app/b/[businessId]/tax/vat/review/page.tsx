import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { listCashPurchaseWarnings } from "@/modules/tax/cash-purchase-service";
import { listVatFromAbroad, listVatReviewItems } from "@/modules/tax/vat-report-service";
import { BackLink } from "@/components/back-link";

function sourceHref(businessId: string, type: string, id: string) {
  if (type === "sales_invoice") return `/b/${businessId}/sales/invoices/${id}/edit`;
  if (type === "sales_credit_note") return `/b/${businessId}/sales/credit-notes/${id}/edit`;
  if (type === "purchase_invoice") return `/b/${businessId}/purchases/invoices/${id}/edit`;
  if (type === "bank_transaction") return `/b/${businessId}/banking/transactions/${id}`;
  return "#";
}

export default async function VatReviewPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "reports");
  const rows = [
    ...listVatReviewItems(businessId, user.id),
    ...listVatFromAbroad(businessId, user.id),
    ...listCashPurchaseWarnings(businessId, user.id).map((entry) => ({ id: `cash:${entry.sourceId}`, tax_date: entry.taxDate, source_number: entry.number, source_type: entry.sourceType, source_id: entry.sourceId, issue_type: "paid_in_cash", details: entry.message })),
  ];
  return <div className="page-container"><BackLink href={`/b/${businessId}/tax/vat`}>VAT return</BackLink><PageHeader title="VAT data review"><Badge tone={rows.length ? "warning" : "success"}>{rows.length ? `${rows.length} to review` : "No open issues"}</Badge></PageHeader><div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Tax date</th><th>Document</th><th>Issue</th><th>Why it is flagged</th><th /></tr></thead><tbody>{rows.length ? rows.map((row) => <tr key={row.id}><td>{formatDate(row.tax_date)}</td><td className="font-medium">{row.source_number ?? row.source_type}</td><td><Badge tone="warning">{row.issue_type.replaceAll("_", " ")}</Badge></td><td className="max-w-lg text-muted-foreground">{row.details}</td><td className="text-right"><DetourLink className="text-sm font-medium text-primary" href={row.issue_type === "paid_in_cash" ? sourceHref(businessId, row.source_type, row.source_id).replace(/\/edit$/, "") : sourceHref(businessId, row.source_type, row.source_id)}>Open document</DetourLink></td></tr>) : <tr><td colSpan={5} className="py-8 text-center text-muted-foreground">Nothing needs review.</td></tr>}</tbody></table></div></div>;
}

