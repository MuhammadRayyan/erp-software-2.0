import Link from "@/components/ui/link";

/** "Cancelled with credit note CN-0004": the line at the top of an invoice its credit (debit) notes cancel in full. */
export function CancelledWithNotes({ notes, noteLabel, basePath }: {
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
    </p>
  );
}
