import { shownNumber } from "@/lib/document-name";
import { CancelledWithNotes } from "@/components/documents/cancelled-with-notes";
import { Callout } from "@/components/ui/callout";
import type { DocumentLink } from "@/lib/document-links";
import Link from "@/components/ui/link";
import type { CorrectionLinks } from "@/modules/documents/engine/cancel-or-correct";

/**
 * At the top of a sales or purchase invoice: the notes that cancel it in full,
 * its corrected copy, or the invoice it corrects, with the reason.
 */
export function InvoiceCorrectionNotice({ cancelledBy, money, noteLabel, notesPath, invoicesPath, links: { replaces, replacedBy } }: {
  cancelledBy: { id: string; number: string }[];
  money: { text: string; links: DocumentLink[] }[];
  /** "credit note" or "debit note". */
  noteLabel: string;
  notesPath: string;
  invoicesPath: string;
  links: CorrectionLinks;
}) {
  const line = replacedBy ? { label: "Corrected copy:", reason: null, ...replacedBy } : replaces ? { label: "Corrects", ...replaces } : null;
  if (!cancelledBy.length && !line) return null;
  return (
    <Callout className="mb-5">
      {cancelledBy.length > 0 && <CancelledWithNotes notes={cancelledBy} noteLabel={noteLabel} basePath={notesPath} money={money} />}
      {line && (
        <p>{line.label} <Link href={`${invoicesPath}/${line.id}`} className="font-medium text-primary hover:underline">{shownNumber(line.number)}</Link>{line.reason ? ` · ${line.reason}` : ""}</p>
      )}
    </Callout>
  );
}

/** The total of a void sales or purchase invoice: struck out, with why it was voided and the entry that reversed it. */
export function VoidInvoiceTotal({ total, reason, reversal }: { total: string; reason: string | null; reversal: { number: string; href: string } | null }) {
  return (
    <>
      <span className="money text-xl font-semibold line-through text-muted-foreground">{total}</span>
      <span className="text-sm text-muted-foreground">
        {reason}{reason && reversal && " · "}
        {reversal && <>Reversal <Link href={reversal.href} className="tabular text-primary hover:underline">{reversal.number}</Link></>}
      </span>
    </>
  );
}
