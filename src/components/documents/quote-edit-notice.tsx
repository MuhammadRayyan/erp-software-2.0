import { Callout } from "@/components/ui/callout";
import { formatDate } from "@/core/format";

/** Above a quote's edit form: that the customer has the version that was sent, and what an accepted quote needs before more can change. */
export function QuoteEditNotice({ party, accepted, reopen, emailedAt }: { party: "customer" | "supplier"; accepted: boolean; /** Nothing is made from it, so it can be reopened. */ reopen: boolean; emailedAt: string | null }) {
  const lines = [
    ...(accepted ? [reopen ? "This quote is accepted. Reopen it to change more." : "This quote is accepted. Prices and lines are changed in what was made from it."] : []),
    ...(emailedAt ? [`Emailed on ${formatDate(emailedAt)}: the ${party} has the earlier version.`] : []),
  ];
  if (!lines.length) return null;
  return <Callout className="mb-5">{lines.map((line) => <p key={line}>{line}</p>)}</Callout>;
}
