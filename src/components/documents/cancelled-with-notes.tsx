import { LinkedText } from "@/components/linked-text";
import type { DocumentLink } from "@/lib/document-links";
import Link from "@/components/ui/link";

/** "Cancelled with credit note CN-0004 · AED 3,000.00 paid back on 29 Dec 2026 (CRF-0001)": the line at the top of an invoice its credit (debit) notes cancel in full. */
export function CancelledWithNotes({ notes, noteLabel, basePath, money }: {
  /** Where the money that was paid on it went (`moneyAfterCancelling`). */
  money: { text: string; links: DocumentLink[] }[];
  notes: { id: string; number: string }[];
  /** "credit note" or "debit note". */
  noteLabel: string;
  basePath: string;
}) {
  return (
    <p>
      Cancelled with {noteLabel}{notes.length > 1 ? "s" : ""}{" "}
      {notes.map((note, index) => (
        <span key={note.id}>{index > 0 && ", "}<Link href={`${basePath}/${note.id}`} className="font-medium text-primary hover:underline">{note.number}</Link></span>
      ))}
      {money.map((entry) => <span key={entry.text}> · <LinkedText text={entry.text} links={entry.links} linkClassName="text-primary hover:underline" /></span>)}
    </p>
  );
}
