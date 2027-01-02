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

/** Under the title of a cancelled invoice: why, and the entry that took it out on a later day. Nothing when there is nothing to say. */
export function CancelledBecause({ reason, reversal }: { reason: string | null; reversal: { number: string; href: string } | null }) {
  if (!reason && !reversal) return null;
  return (
    <p className="mt-1 text-sm text-muted-foreground">
      {reason}{reason && reversal && " · "}
      {reversal && <>Reversal <Link href={reversal.href} className="tabular text-primary hover:underline">{reversal.number}</Link></>}
    </p>
  );
}
