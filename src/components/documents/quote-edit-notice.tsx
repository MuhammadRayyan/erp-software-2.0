import { Callout } from "@/components/ui/callout";
import { formatDate } from "@/core/format";
import { andList } from "@/lib/and-list";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";

/** Above a quote's edit form: that the customer has the version that was sent, and what an accepted quote needs before more can change. */
export function QuoteEditNotice({ party, accepted, state, emailedAt }: { party: "customer" | "supplier"; accepted: boolean; state: Pick<TradeDocumentState, "reopen" | "delivered" | "heldByDeliveries">; emailedAt: string | null }) {
  const { reopen, delivered, heldByDeliveries } = state;
  const whatToDo = reopen ? "This quote is accepted. Reopen it to change more."
    : heldByDeliveries ? `${andList(delivered.map((note) => note.number))} ${delivered.length === 1 ? "was" : "were"} ${party === "customer" ? "delivered" : "received"} on this quote. Prices and lines are changed in a new revision.`
    : "This quote is accepted. Prices and lines are changed in what was made from it.";
  const lines = [
    ...(accepted ? [whatToDo] : []),
    ...(emailedAt ? [`Emailed on ${formatDate(emailedAt)}: the ${party} has the earlier version.`] : []),
  ];
  if (!lines.length) return null;
  return <Callout className="mb-5">{lines.map((line) => <p key={line}>{line}</p>)}</Callout>;
}
