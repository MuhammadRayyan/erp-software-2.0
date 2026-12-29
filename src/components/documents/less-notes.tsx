import { formatMoney } from "@/core/format";
import { andList } from "@/lib/and-list";

/** Beside the balance: "less debit note DN-0004 AED 168.00". Notes on the invoice itself lower what is due but pay nothing, so its badge doesn't say so. */
export function LessNotes({ kind, notes, currency }: { kind: "credit" | "debit"; notes: { numbers: string[]; totalMinor: number } | null; currency: string }) {
  if (!notes?.numbers.length) return null;
  return <> less {kind} {notes.numbers.length === 1 ? "note" : "notes"} {andList(notes.numbers)} {formatMoney(notes.totalMinor, currency)}</>;
}
