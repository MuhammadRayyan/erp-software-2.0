import { RelatedDocuments } from "@/components/documents/related-documents";
import { formatMoney } from "@/core/format";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { creditSourcePath, type PartySide } from "./party-credit-service";
import { TakeOffButton } from "./take-off-button";

type Payment = { id: string; number: string; date: string; reference: string | null; allocatedMinor: number; allocationId: string };
type Note = { id: string; number: string; date: string; status: string; allocatedMinor: number | null; allocationId: string | null; issued: boolean };

/**
 * What settles an invoice, in one list: receipts or payments, and credit of
 * other invoices' notes, each with Remove. Notes made for this invoice are no
 * payment and stand in a list of their own (`notesOf`).
 */
export function PaidWith({ businessId, side, documentNumber, currency, payments, notes }: { businessId: string; side: PartySide; documentNumber: string; currency: string; payments: readonly Payment[]; notes: readonly Note[] }) {
  const used = [
    ...payments.map((payment) => ({ ...payment, kind: "payment" as const })),
    ...notes.flatMap((note) => (!note.issued && note.status === "posted" && note.allocationId && note.allocatedMinor ? [{ ...note, kind: "note" as const, reference: null, allocatedMinor: note.allocatedMinor, allocationId: note.allocationId }] : [])),
  ].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <RelatedDocuments
      title={DOCUMENT_WORDS.paidWith}
      numberLabel="Document"
      rows={used.map(({ id, kind, number, date, reference, allocatedMinor, allocationId }) => ({
        id, number, date, reference, allocatedMinor,
        href: `/b/${businessId}/${creditSourcePath(side, kind, id)}`,
        action: <TakeOffButton businessId={businessId} side={side} kind={kind} allocationId={allocationId} sourceNumber={number} documentNumber={documentNumber} amount={formatMoney(allocatedMinor, currency)} />,
      }))}
      columns={["reference", "allocated"]}
      allocatedLabel={DOCUMENT_WORDS.amount}
      currency={currency}
    />
  );
}

/** The credit or debit notes made for this invoice, drafts and voided ones too. */
export const notesOf = <Row extends Note>(notes: readonly Row[]) => notes.filter((note) => note.issued);
