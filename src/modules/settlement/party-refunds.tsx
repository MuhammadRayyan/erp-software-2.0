import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { DocumentNumberLink, PartyDocumentList } from "@/modules/shared/party-page";
import type { PartySide } from "./credit-sources";
import type { PartyRefundRow } from "./refund-service";

/** The Refunds view in the Transactions tab of a customer or supplier. */
export function PartyRefunds({ businessId, side, partyName, rows }: { businessId: string; side: PartySide; partyName: string; rows: PartyRefundRow[] }) {
  const base = `/b/${businessId}`;
  return <PartyDocumentList
    label="Refunds" rows={rows} emptyText="No refunds"
    // Money paid back to a customer is listed with the payments, money back from a supplier with the receipts.
    viewAllHref={`${base}/${side === "customer" ? "purchases/payments" : "sales/receipts"}?q=${encodeURIComponent(partyName)}`}
    columns={[
      { header: "Refund", cell: (row) => <DocumentNumberLink href={`${base}/${side === "customer" ? "sales" : "purchases"}/refunds/${row.id}`}>{row.number}</DocumentNumberLink> },
      { header: "Date", cell: (row) => formatDate(row.date) },
      { header: "Paid back", cell: (row) => <span className="tabular">{row.credits}</span> },
      { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
      { header: "Amount", align: "right", cell: (row) => formatMoney(row.amountMinor, row.currencyCode, row.minorUnit) },
      { header: "Status", cell: (row) => <StatusBadge status={row.status} /> },
    ]}
  />;
}
