import { CancelledWithNotes } from "@/components/documents/cancelled-with-notes";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import type { InvoiceLink } from "@/modules/documents/engine/cancel-or-correct";

/**
 * At the top of a sales or purchase invoice: the notes that cancel it in full,
 * its corrected copy, or the invoice it corrects, with the reason.
 */
export function InvoiceCorrectionNotice({ cancelledBy, noteLabel, notesPath, invoicesPath, links: { replaces, replacedBy } }: {
  cancelledBy: { id: string; number: string }[];
  /** "credit note" or "debit note". */
  noteLabel: string;
  notesPath: string;
  invoicesPath: string;
  links: { replaces: InvoiceLink | null; replacedBy: InvoiceLink | null };
}) {
  const line = replacedBy ? { label: "Corrected copy:", ...replacedBy } : replaces ? { label: "Corrects", ...replaces } : null;
  if (!cancelledBy.length && !line) return null;
  return (
    <Callout className="mb-5">
      {cancelledBy.length > 0 && <CancelledWithNotes notes={cancelledBy} noteLabel={noteLabel} basePath={notesPath} />}
      {line && (
        <p>{line.label} <Link href={`${invoicesPath}/${line.id}`} className="font-medium text-primary hover:underline">{line.number}</Link>{line.reason ? ` · ${line.reason}` : ""}</p>
      )}
    </Callout>
  );
}
