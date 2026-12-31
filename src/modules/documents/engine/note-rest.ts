import "server-only";

import type Database from "better-sqlite3";
import { minorToDecimalString } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { normalizeDocumentDiscount, type DocumentDiscount } from "@/modules/accounting/calculations/document-pricing";
import {
  amountLineKey, amountsKey, applyKnownAmounts, restOfInvoice,
  type KnownAmounts, type NoteRest, type RestSource, type RestSourceLine,
} from "@/modules/accounting/calculations/note-rest";
import type { StoredLine } from "@/modules/accounting/services/document-line-calculator";
import type { RichDoc } from "@/modules/document-sections/rich-text";
import { formattedDescription } from "@/modules/documents/line-description";
import { lineFieldsOf } from "@/modules/custom-fields/carry-custom-fields";
import type { NoteSide } from "@/modules/documents/engine/invoice-notes";
import { isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";

/**
 * What is left to credit (debit) on an invoice, for everything that takes the
 * rest: a new note, "Refund or cancel" and the save of either. Counted from
 * the posted notes issued against it.
 */

type Sqlite = Database.Database;

const LINES = {
  sales_credit_notes: { lines: "sales_credit_note_lines", parent: "credit_note_id", account: "sales_account_id", purchases: false },
  debit_notes: { lines: "debit_note_lines", parent: "debit_note_id", account: "expense_account_id", purchases: true },
} as const;
const tablesOf = (side: NoteSide) => LINES[side.notes as keyof typeof LINES];

function loadSource(sqlite: Sqlite, side: NoteSide, document: { table: string; lines: string; parent: string; id: string }): RestSource {
  const { account, purchases } = tablesOf(side);
  const header = sqlite.prepare(`SELECT amounts_include_tax AS inclusive, document_discount_type AS type, document_discount_value AS value, document_discount_minor AS minor FROM ${document.table} WHERE id = ?`)
    .get(document.id) as { inclusive: number; type: string | null; value: string | null; minor: number | null };
  const rows = sqlite.prepare(`SELECT l.id, l.item_id AS itemId, l.description, l.description_rich AS descriptionRich, l.quantity_micros AS quantityMicros, l.unit_price_minor AS unitPriceMinor,
      l.discount_type AS discountType, l.discount_value AS discountValue, l.${account} AS accountId, l.tax_code_id AS taxCodeId, l.project_id AS projectId,
      l.net_amount_minor AS netAmountMinor, l.tax_amount_minor AS taxAmountMinor, l.gross_amount_minor AS grossAmountMinor, t.rate_basis_points AS rateBasisPoints, t.vat_category AS category
    FROM ${document.lines} l INNER JOIN tax_codes t ON t.id = l.tax_code_id WHERE l.${document.parent} = ? ORDER BY l.position`).all(document.id) as (Omit<RestSourceLine, "groupKey" | "selfAssessed"> & { category: string | null })[];
  return {
    amountsIncludeTax: Boolean(header.inclusive),
    discount: normalizeDocumentDiscount(header.type, header.value),
    discountMinor: header.minor ?? 0,
    lines: rows.map(({ category, ...line }) => {
      const selfAssessed = purchases && isSelfAssessedVatCategory(category);
      return { ...line, selfAssessed, groupKey: `${category}|${line.rateBasisPoints}|${selfAssessed ? "self" : "charged"}` };
    }),
  };
}

const invoiceSource = (sqlite: Sqlite, side: NoteSide, invoiceId: string) =>
  loadSource(sqlite, side, { table: side.order.invoices, lines: side.order.invoiceLines, parent: side.order.invoiceLineInvoice, id: invoiceId });
const noteSource = (sqlite: Sqlite, side: NoteSide, noteId: string) =>
  loadSource(sqlite, side, { table: side.notes, lines: tablesOf(side).lines, parent: tablesOf(side).parent, id: noteId });

/** What a note for everything that is left takes off; null when nothing is left, or when it can't be told. `excludeNoteId`: the note being edited. */
export function restToNote(sqlite: Sqlite, side: NoteSide, invoiceId: string, excludeNoteId?: string): NoteRest | null {
  const { order } = side;
  const header = sqlite.prepare(`SELECT i.${order.invoiceNumber} AS number, ${side.notes === "debit_notes" ? "NULLIF(i.supplier_invoice_number, '')" : "NULL"} AS theirs, i.calculation_version AS version, c.minor_unit AS minorUnit
    FROM ${order.invoices} i INNER JOIN currencies c ON c.code = i.currency_code WHERE i.id = ? AND i.document_status = 'posted'`).get(invoiceId) as { number: string; theirs: string | null; version: number; minorUnit: number } | undefined;
  if (!header) return null;
  const noteIds = sqlite.prepare(`SELECT id FROM ${side.notes} WHERE ${side.invoiceColumn} = ? AND document_status = 'posted' AND id <> ? ORDER BY ${side.dateColumn}, created_at`).pluck().all(invoiceId, excludeNoteId ?? "") as string[];
  return restOfInvoice(invoiceSource(sqlite, side, invoiceId), noteIds.map((id) => noteSource(sqlite, side, id)), {
    calculationVersion: header.version, minorUnit: header.minorUnit, name: `Rest of ${header.theirs ?? header.number}`,
  });
}

/** The amounts a posted note was posted with: they stay while its lines do, also when an earlier note was voided since. */
function amountsOfNote(sqlite: Sqlite, side: NoteSide, noteId: string): KnownAmounts {
  const note = noteSource(sqlite, side, noteId);
  const rates: KnownAmounts["rates"] = {};
  for (const line of note.lines) {
    const rate = (rates[line.groupKey] ??= { netMinor: 0, taxMinor: 0 });
    rate.netMinor += line.netAmountMinor;
    rate.taxMinor += line.taxAmountMinor;
  }
  return { key: amountsKey(note.lines, note), rates };
}

/** What the totals in the form know beside the lines (`computeDocumentTotals`). */
export function knownNoteAmounts(sqlite: Sqlite, side: NoteSide, note: { id: string; documentStatus: string; invoiceId: string | null }): KnownAmounts[] {
  const rest = note.invoiceId ? restToNote(sqlite, side, note.invoiceId, note.id)?.known : undefined;
  return [...(note.documentStatus === "posted" ? [amountsOfNote(sqlite, side, note.id)] : []), ...(rest ? [rest] : [])];
}

/**
 * Settles the calculated lines of a note on save: a posted one whose lines stay
 * keeps their amounts to the fil, and one that takes all that is left takes
 * exactly that.
 */
export function settleNoteLines(
  sqlite: Sqlite,
  side: NoteSide,
  lines: StoredLine[],
  note: { invoiceId: string | null; noteId?: string; posted: boolean; amountsIncludeTax: boolean; discount: DocumentDiscount },
) {
  const { amountsIncludeTax, discount } = note;
  const key = amountsKey(lines, { amountsIncludeTax, discount });
  if (note.posted && note.noteId) {
    const { lines: table, parent } = tablesOf(side);
    const stored = noteSource(sqlite, side, note.noteId);
    if (amountsKey(stored.lines, stored) === key) {
      const rows = sqlite.prepare(`SELECT quantity_micros AS quantityMicros, unit_price_minor AS unitPriceMinor, discount_type AS discountType, discount_value AS discountValue, tax_code_id AS taxCodeId,
          net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor, gross_amount_minor AS grossAmountMinor, document_discount_net_minor AS documentDiscountNetMinor,
          document_discount_tax_minor AS documentDiscountTaxMinor, document_discount_gross_minor AS documentDiscountGrossMinor
        FROM ${table} WHERE ${parent} = ? ORDER BY position`).all(note.noteId) as (Parameters<typeof amountLineKey>[0] & Pick<StoredLine, "netAmountMinor" | "taxAmountMinor" | "grossAmountMinor" | "documentDiscountNetMinor" | "documentDiscountTaxMinor" | "documentDiscountGrossMinor">)[];
      const left = Map.groupBy(rows, amountLineKey);
      for (const line of lines) {
        const { netAmountMinor, taxAmountMinor, grossAmountMinor, documentDiscountNetMinor, documentDiscountTaxMinor, documentDiscountGrossMinor } = left.get(amountLineKey(line))!.shift()!;
        Object.assign(line, { netAmountMinor, taxAmountMinor, grossAmountMinor, documentDiscountNetMinor, documentDiscountTaxMinor, documentDiscountGrossMinor });
      }
      return;
    }
  }
  const rest = note.invoiceId ? restToNote(sqlite, side, note.invoiceId, note.noteId) : null;
  if (!rest) return;
  const codes = new Map((sqlite.prepare("SELECT id, rate_basis_points AS rate, vat_category AS category FROM tax_codes").all() as { id: string; rate: number; category: string | null }[]).map((code) => [code.id, code]));
  const { purchases } = tablesOf(side);
  applyKnownAmounts(lines, (index) => {
    const code = codes.get(lines[index].taxCodeId)!;
    const selfAssessed = purchases && isSelfAssessedVatCategory(code.category);
    return { groupKey: `${code.category}|${code.rate}|${selfAssessed ? "self" : "charged"}`, selfAssessed };
  }, { key, amountsIncludeTax, discounted: discount.type !== "none" }, rest.known);
}

export type NoteLineStart = {
  itemId: string; description: string; descriptionRich?: RichDoc; quantity: string; unitPrice: string;
  discountType: "none" | "percentage" | "fixed"; discountValue: string; accountId: string; taxCodeId: string; projectId: string;
  /** Of the invoice's line, under the ids of its fields (`carryLineFields`). */
  customFields?: Record<string, string>;
};
/** What a note made from an invoice starts with: all that is left of it. */
export type NoteStart = {
  lines: NoteLineStart[];
  amountsIncludeTax: boolean;
  documentDiscountType: DocumentDiscount["type"];
  documentDiscountValue: string;
  known: KnownAmounts[];
  /** It takes off all that is left. False when notes took more off a VAT rate than the invoice has there: then the invoice's own lines are given (`restUnclear`). */
  complete: boolean;
  /** Every line is a line of the invoice at its own price, so pieces of it can come back. After a lower price only amounts are left. */
  inPieces: boolean;
};

/** Why the rest of an invoice can't be worked out, and what to do. */
export const restUnclear = (note: "credit note" | "debit note") =>
  `Its ${note}s take off more at one VAT rate than the invoice has there, so the rest can't be worked out. Cancel them first, or make a new ${note} yourself.`;

export function noteStart(sqlite: Sqlite, side: NoteSide, invoiceId: string): NoteStart {
  const invoice = invoiceSource(sqlite, side, invoiceId);
  const rest = restToNote(sqlite, side, invoiceId);
  const discount = rest?.discount ?? invoice.discount;
  const minorUnit = sqlite.prepare(`SELECT c.minor_unit FROM ${side.order.invoices} i INNER JOIN currencies c ON c.code = i.currency_code WHERE i.id = ?`).pluck().get(invoiceId) as number;
  const { purchases } = tablesOf(side);
  // A debit note doesn't take stock back. The line of an item in stock starts on the account of stock adjustments, where the adjustment that takes the goods out meets it; one that was a cost goes back there.
  const stockAccountId = purchases ? sqlite.prepare("SELECT a.id FROM business_accounting_settings s INNER JOIN accounts a ON a.id = s.inventory_adjustment_account_id WHERE s.id = 'default' AND a.is_active = 1").pluck().get() as string | undefined : undefined;
  const lines = rest?.lines ?? invoice.lines;
  const onInventory = new Set(purchases ? sqlite.prepare("SELECT id FROM accounts WHERE type <> 'expense'").pluck().all() as string[] : []);
  // A line that stands for several ("Rest of INV-0004") has none of its own.
  const words = new Map(invoice.lines.map((line) => [line.id, line.description]));
  const fields = lineFieldsOf(sqlite, purchases ? "purchase_invoice_line" : "sales_invoice_line", lines.flatMap((line) => (line.id && words.get(line.id) === line.description ? [line.id] : [])));
  return {
    amountsIncludeTax: invoice.amountsIncludeTax,
    documentDiscountType: discount.type,
    documentDiscountValue: discount.type === "none" ? "" : discount.value,
    known: rest ? [rest.known] : [],
    complete: rest !== null,
    inPieces: lines.every((line) => invoice.lines.some((own) => own.id === line.id && own.unitPriceMinor === line.unitPriceMinor && own.description === line.description)),
    lines: lines.map((line) => ({
      itemId: line.itemId ?? "",
      description: line.description,
      ...formattedDescription(line),
      quantity: quantityMicrosToInput(line.quantityMicros),
      unitPrice: minorToDecimalString(line.unitPriceMinor, undefined, minorUnit),
      discountType: (line.discountType || "none") as NoteLineStart["discountType"],
      discountValue: line.discountValue || "0",
      accountId: purchases && line.itemId && onInventory.has(line.accountId) ? stockAccountId ?? "" : line.accountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId ?? "",
      ...(fields.has(line.id ?? "") ? { customFields: fields.get(line.id!) } : {}),
    })),
  };
}
