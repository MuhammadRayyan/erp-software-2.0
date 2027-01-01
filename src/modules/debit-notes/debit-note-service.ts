import { assertHasLines } from "@/modules/documents/document-lines";
import { chosenVoidDay, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { keepVersion } from "@/modules/history/history-service";
import { carryHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { assertUnchanged } from "@/modules/shared/record-version";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertBillStillHoldsNumber, getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { syncPurchaseOrderOfBill } from "@/modules/purchase-orders/order-billing";
import { assignLineUnits } from "@/modules/units-of-measure/line-units";
import { assertMutationPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as businessSchema from "@/core/db/business-schema";
import { debitNotes, debitNoteLines } from "@/core/db/business-schema";
import { getBusinessDb } from "@/core/db/business";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { DebitNoteInput } from "./debit-note-input";
import { allocateDocumentNumber, assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { keepLineIds, postingChangeBetween, takeBackPosting } from "@/modules/accounting/services/posting-amendment-service";
import { calculateLines, postedLinesOf, calculationVersionForNote, totalsForLines, documentDiscountLineFields, documentDiscountOf, saveDocumentDiscountHeader, saveDocumentSections, type StoredLine } from "@/modules/accounting/services/document-line-calculator";
import { rememberTypedRate, resolveRateSnapshot, sameRate, storedRateSnapshot } from "@/modules/currency/validation";
import { convertDocumentLinesToBase, convertToBase, proportionalCarryingRelease } from "@/modules/currency/conversion";
import { assertMayPostAlone } from "@/modules/approvals/approval-policy";
import { assertNoteNotNeeded, debitNoteStockBlock, noteBaseTotal, PURCHASE_NOTES } from "@/modules/documents/engine/invoice-notes";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";
import { assertNotAfterVoidedRefund } from "@/modules/settlement/credit-sources";
import { takeBackClosedRests } from "@/modules/settlement/closed-rest-service";
import { coverWithSourceNotes, takeOutSourceNoteFx, undoSourceNoteFx } from "@/modules/settlement/note-credit";
import { LinkedError } from "@/lib/document-links";
import { assertNoteEditable, noteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { noteStart, restUnclear, settleNoteLines } from "@/modules/documents/engine/note-rest";
import { effectiveProjectId } from "@/modules/projects/project-validation";
import { moveTaxEntriesToProjects, replaceTaxEntries } from "@/modules/tax/tax-entry-service";
import {
  assertVatDateUnlocked,
  assertVatSourceUnlocked,
} from "@/modules/tax/tax-lock-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { settleStock } from "@/modules/inventory/stock-settling";
import { postDebitNote, settleDebitedGoods } from "@/modules/accounting/services/debit-note-posting-service";
import { quantityMicrosToInput, minorToInput } from "@/modules/accounting/calculations/money";
import { getBusinessTodayIso, moneyText } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { customFieldValuesForEntitiesInDb, saveLineCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { saveDocumentExtrasInTransaction } from "@/modules/documents/document-extras";


export type DebitNoteStatus = "draft" | "posted" | "void";

/**
 * How much of a purchase invoice can still be debited: its total less earlier
 * posted debit notes against it. Payment does not reduce this, so a fully paid
 * bill can still receive a debit note; the excess becomes supplier credit.
 */
export function debitableBillAmount(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], purchaseInvoiceId: string, excludeNoteId?: string) {
  const bill = sqlite.prepare("SELECT total_minor FROM purchase_invoices WHERE id = ? AND document_status = 'posted'").get(purchaseInvoiceId) as { total_minor: number } | undefined;
  if (!bill) return 0;
  const debited = (sqlite.prepare(`
    SELECT COALESCE(SUM(total_minor), 0) AS amount FROM debit_notes
    WHERE purchase_invoice_id = ? AND document_status = 'posted' AND (? IS NULL OR id <> ?)
  `).get(purchaseInvoiceId, excludeNoteId ?? null, excludeNoteId ?? null) as { amount: number }).amount;
  return Math.max(0, bill.total_minor - debited);
}

/** Open balance of a bill ignoring one debit note's own allocation (for re-posting that note). */
function billOpenExcludingNote(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], purchaseInvoiceId: string, excludeNoteId?: string) {
  const row = sqlite.prepare(`
    SELECT pi.total_minor
      - COALESCE((SELECT SUM(spa.foreign_amount_allocated) FROM supplier_payment_allocations spa
          INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted'
          WHERE spa.purchase_invoice_id = pi.id), 0)
      - COALESCE((SELECT SUM(dna.amount_minor) FROM debit_note_allocations dna
          INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
          WHERE dna.purchase_invoice_id = pi.id AND (? IS NULL OR dn.id <> ?)), 0) AS open_minor
    FROM purchase_invoices pi WHERE pi.id = ?
  `).get(excludeNoteId ?? null, excludeNoteId ?? null, purchaseInvoiceId) as { open_minor: number } | undefined;
  return Math.max(0, row?.open_minor ?? 0);
}

/** A bill's open amount and remaining base carrying, ignoring one debit note's own allocation. */
function billOpenStateExcludingNote(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], purchaseInvoiceId: string, excludeNoteId?: string) {
  const row = sqlite.prepare(`
    SELECT pi.total_minor
      - COALESCE((SELECT SUM(spa.foreign_amount_allocated) FROM supplier_payment_allocations spa
          INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted'
          WHERE spa.purchase_invoice_id = pi.id), 0)
      - COALESCE((SELECT SUM(dna.amount_minor) FROM debit_note_allocations dna
          INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
          WHERE dna.purchase_invoice_id = pi.id AND (? IS NULL OR dn.id <> ?)), 0) AS open_minor,
      pi.base_total_minor
      - COALESCE((SELECT SUM(spa.base_carrying_amount_released) FROM supplier_payment_allocations spa
          INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted'
          WHERE spa.purchase_invoice_id = pi.id), 0)
      - COALESCE((SELECT SUM(dna.base_carrying_amount_released) FROM debit_note_allocations dna
          INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
          WHERE dna.purchase_invoice_id = pi.id AND (? IS NULL OR dn.id <> ?)), 0) AS carrying_minor
    FROM purchase_invoices pi WHERE pi.id = ?
  `).get(excludeNoteId ?? null, excludeNoteId ?? null, excludeNoteId ?? null, excludeNoteId ?? null, purchaseInvoiceId) as { open_minor: number; carrying_minor: number } | undefined;
  return { foreignOpenMinor: Math.max(0, row?.open_minor ?? 0), baseCarryingMinor: row?.carrying_minor ?? 0 };
}

/**
 * `debitableBillAmount` of every posted bill, by bill id, in one query: the
 * picker of a debit note asks for all of them. `excludeNoteId`: the note being
 * edited, which does not count against its own bill.
 */
export function listDebitableBillAmounts(businessId: string, userId: string, excludeNoteId?: string, supplierId: string | null = null): Map<string, number> {
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT pi.id, MAX(0, pi.total_minor - COALESCE(debited.amount, 0)) AS amount
    FROM purchase_invoices pi
    LEFT JOIN (
      SELECT purchase_invoice_id, SUM(total_minor) AS amount FROM debit_notes
      WHERE document_status = 'posted' AND id <> @note GROUP BY purchase_invoice_id
    ) debited ON debited.purchase_invoice_id = pi.id
    WHERE pi.document_status = 'posted' AND (@supplier IS NULL OR pi.supplier_id = @supplier)
  `).all({ note: excludeNoteId ?? "", supplier: supplierId }) as { id: string; amount: number }[];
  return new Map(rows.map((row) => [row.id, row.amount]));
}

export function getDebitableBillAmount(businessId: string, userId: string, purchaseInvoiceId: string, excludeNoteId?: string) {
  return debitableBillAmount(getBusinessDb(businessId, userId).sqlite, purchaseInvoiceId, excludeNoteId);
}

/**
 * The bill a new debit note may be made from (`?invoiceId=`): posted and with
 * something left to debit. A draft or void bill is no source: the form would
 * be filled while its bill picker (posted bills only) stays empty.
 */
export function debitableSourceBill(businessId: string, userId: string, purchaseInvoiceId: string | undefined) {
  if (!purchaseInvoiceId) return null;
  const source = getPurchaseInvoice(businessId, userId, purchaseInvoiceId);
  if (!source || source.invoice.documentStatus !== "posted") return null;
  return getDebitableBillAmount(businessId, userId, source.invoice.id) > 0 ? source : null;
}
export type DebitNoteIntent = "draft" | "post";

/** List all debit notes for a business, newest first, with optional date range. */
export function listDebitNotes(
  businessId: string,
  userId: string,
  filters?: { supplierId?: string; from?: string; to?: string },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const where: string[] = [];
  const params: string[] = [];
  if (filters?.supplierId) {
    where.push("n.supplier_id = ?");
    params.push(filters.supplierId);
  }
  if (filters?.from) {
    where.push("n.debit_note_date >= ?");
    params.push(filters.from);
  }
  if (filters?.to) {
    where.push("n.debit_note_date <= ?");
    params.push(filters.to);
  }
  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = sqlite
    .prepare(
      `SELECT n.id, n.debit_note_number, n.supplier_id, s.name AS supplier_name,
        n.debit_note_date, n.reference, n.document_status,
        n.subtotal_minor, n.tax_minor, n.total_minor,
        n.currency_code, cur.minor_unit AS currency_minor_unit,
        (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, n.project_id)) FROM debit_note_lines l WHERE l.debit_note_id = n.id) AS project_ids
       FROM debit_notes n
       INNER JOIN suppliers s ON s.id = n.supplier_id
       INNER JOIN currencies cur ON cur.code = n.currency_code
       ${whereClause}
       ORDER BY n.debit_note_date DESC, n.created_at DESC, n.rowid DESC`,
    )
    .all(...params) as {
    id: string;
    debit_note_number: string;
    supplier_id: string;
    supplier_name: string;
    debit_note_date: string;
    reference: string | null;
    document_status: DebitNoteStatus;
    subtotal_minor: number;
    tax_minor: number;
    total_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    project_ids: string | null;
  }[];
  const projects = sqlite.prepare("SELECT id, name FROM projects").all() as { id: string; name: string }[];
  const projectById = new Map(projects.map((p) => [p.id, p.name]));
  return rows.map((row) => {
    const projectIds = row.project_ids?.split(",").filter(Boolean) ?? [];
    return {
      ...row,
      projectIds,
      projectNames: projectIds.map((id) => projectById.get(id) ?? id),
    };
  });
}

const editedNote = (note: typeof debitNotes.$inferSelect) => ({
  id: note.id, number: note.debitNoteNumber, documentStatus: note.documentStatus, date: note.debitNoteDate, taxDate: note.taxDate, invoiceId: note.purchaseInvoiceId ?? null, currencyCode: note.currencyCode,
});

/** What saving a posted note with these lines changes in the books; refused when its period, or credit that is used, holds it. */
function editOf(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  note: typeof debitNotes.$inferSelect,
  data: { supplierId: string; purchaseInvoiceId?: string | null; projectId?: string; date: string; taxDate: string; totalMinor: number },
  lines: StoredLine[],
) {
  const previous = sqlite.prepare("SELECT id, expense_account_id AS accountId, tax_code_id AS taxCodeId, project_id AS projectId, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor, gross_amount_minor AS grossAmountMinor FROM debit_note_lines WHERE debit_note_id = ? ORDER BY position")
    .all(note.id) as { id: string; accountId: string; taxCodeId: string; projectId: string | null; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }[];
  const before = previous.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, note.projectId) }));
  const after = lines.map((line) => ({ accountId: line.expenseAccountId, taxCodeId: line.taxCodeId, projectId: effectiveProjectId(line.projectId, data.projectId), netAmountMinor: line.netAmountMinor, taxAmountMinor: line.taxAmountMinor }));
  const dates = { date: note.debitNoteDate, taxDate: note.taxDate };
  const old = { partyId: note.supplierId, ...dates, lines: before };
  const change = postingChangeBetween(old, { partyId: data.supplierId, date: data.date, taxDate: data.taxDate, lines: after });
  const used = assertNoteEditable(sqlite, PURCHASE_NOTES, editedNote(note), {
    posting: change, invoiceId: data.purchaseInvoiceId || null, partyChanged: data.supplierId !== note.supplierId, dateChanged: data.date !== note.debitNoteDate || data.taxDate !== note.taxDate, totalMinor: data.totalMinor,
  });
  return { change, used, before, after, linesChanged: postingChangeBetween(old, { partyId: data.supplierId, ...dates, lines: after }) !== "none" };
}

export function saveDebitNote(businessId: string, userId: string, data: DebitNoteInput, intent: DebitNoteIntent, noteId?: string, options?: { /** A draft posted as it was saved: nothing in `data` is new. */ asSaved?: boolean }) {
  if (options?.asSaved && noteId) assertMutationPermission(businessId, userId, "purchases", "post");
  else assertSavePermission(businessId, userId, "purchases", noteId, intent);
  const context = getBusinessDb(businessId, userId);
  const existingNote = noteId ? context.db.select().from(debitNotes).where(eq(debitNotes.id, noteId)).get() : undefined;
  const posted = existingNote?.documentStatus === "posted";
  if (posted || intent === "post") assertHasLines(data.lines);
  if (posted && (existingNote.purchaseInvoiceId ?? null) !== (data.purchaseInvoiceId || null)) {
    assertNoteEditable(context.sqlite, PURCHASE_NOTES, editedNote(existingNote), { posting: "none", invoiceId: data.purchaseInvoiceId || null, partyChanged: false, dateChanged: false, totalMinor: existingNote.totalMinor });
  }
  const status = intent === "post" ? "posted" : "draft";

  const taxDate = data.taxDate || data.date;
  // A debit note against a bill reverses its cost and VAT at the bill's rate (as
  // a credit note does against its invoice); only a standalone note takes its own.
  const linkedBill = data.purchaseInvoiceId
    ? context.sqlite.prepare(`
        SELECT currency_code AS currencyCode, exchange_rate_to_base AS exchangeRateToBase,
          exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource, calculation_version AS calculationVersion
        FROM purchase_invoices WHERE id = ?
      `).get(data.purchaseInvoiceId) as { currencyCode: string; exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: string; calculationVersion: number } | undefined
    : undefined;
  // Posted debit notes keep their VAT rounding method (D3); drafts and new notes round as their bill did.
  const calculationVersion = calculationVersionForNote(existingNote, linkedBill);
  if (linkedBill && data.currencyCode && data.currencyCode.toUpperCase() !== linkedBill.currencyCode) {
    throw new Error(`This debit note must use the linked ${linkedBill.currencyCode} purchase invoice currency.`);
  }
  const rateInput = {
    currencyCode: data.currencyCode ?? "AED",
    follows: [existingNote?.currencyCode],
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    relevantDate: taxDate,
    taxCodeIds: data.lines.map((l) => l.taxCodeId),
    enforceVatPolicy: !posted,
    draft: !posted && intent === "draft",
  };
  // A posted note keeps its rate, whatever became of the rates list or its purchase invoice since; one of its own can get another typed.
  const keepsRate = posted && existingNote.currencyCode === rateInput.currencyCode && (Boolean(linkedBill) || sameRate(rateInput.exchangeRateToBase ?? "", existingNote.exchangeRateToBase));
  const rate = keepsRate || linkedBill
    ? storedRateSnapshot(context.sqlite, keepsRate ? existingNote : linkedBill!)
    : resolveRateSnapshot(context.sqlite, rateInput);
  const lines = calculateLines(context.sqlite, data.lines, rate.currencyMinorUnit, {
    accountTypeFilter: "expense",
    taxDirection: "purchases",
    supportItems: false,
    accountFieldOnLine: "expenseAccountId",
    amountsIncludeTax: data.amountsIncludeTax ?? false, documentDiscount: documentDiscountOf(data),
    calculationVersion,
    // What the bill has can be taken back, in full or in part, and a posted note keeps what it has.
    postedLines: postedLinesOf(context.sqlite, "debit_note_lines", existingNote?.documentStatus === "posted" ? noteId : null),
    takesBack: postedLinesOf(context.sqlite, "purchase_invoice_lines", data.purchaseInvoiceId),
  });
  // The item only says what the line is for: it posts to the line's own account and moves no stock.
  const billItems = data.lines.some((line) => line.itemId) && data.purchaseInvoiceId
    ? new Set(context.sqlite.prepare("SELECT item_id FROM purchase_invoice_lines WHERE purchase_invoice_id = ? AND item_id IS NOT NULL").pluck().all(data.purchaseInvoiceId) as string[]) : null;
  const itemOf = (line: StoredLine) => { const itemId = data.lines[line.lineIndex]?.itemId; return itemId && billItems?.has(itemId) ? itemId : null; };
  settleNoteLines(context.sqlite, PURCHASE_NOTES, lines, { invoiceId: data.purchaseInvoiceId || null, noteId, posted, amountsIncludeTax: Boolean(data.amountsIncludeTax), discount: documentDiscountOf(data) });
  const amounts = totalsForLines(lines);
  const base = convertDocumentLinesToBase(lines, rate);

  // What the edit of a posted note changes in the books, and whether it may.
  const edit = posted ? editOf(context.sqlite, existingNote, { ...data, taxDate, totalMinor: amounts.totalMinor }, lines) : null;
  const figuresPosted = !edit || edit.change === "figures";
  if (edit && !figuresPosted) keepLineIds(lines, edit.before, edit.after);
  // What of its credit is used elsewhere or refunded stays used.
  const used = edit?.used ?? { amountMinor: 0, baseMinor: 0 };

  function insertLines(
    dbOrSqlite: ReturnType<typeof getBusinessDb>["db"] | ReturnType<typeof getBusinessDb>["sqlite"],
    debitNoteId: string,
    lines: StoredLine[],
  ) {
    if (lines.length === 0) return;
    const db = "insert" in dbOrSqlite ? dbOrSqlite : drizzle(dbOrSqlite, { schema: businessSchema });
    const linesArray = lines.map((line) => ({
      id: line.id,
      debitNoteId,
      description: line.description,
      descriptionRich: storedFormattedDescription(line),
      quantityMicros: line.quantityMicros,
      unitPriceMinor: line.unitPriceMinor,
      discountType: (line.discountType as "none" | "percentage" | "fixed") || "none",
      discountValue: line.discountValue || "0",
      expenseAccountId: line.expenseAccountId!,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId || null,
      itemId: itemOf(line),
      netAmountMinor: line.netAmountMinor,
      taxAmountMinor: line.taxAmountMinor,
      grossAmountMinor: line.grossAmountMinor,
      ...documentDiscountLineFields(line),
      position: line.lineIndex,
    }));
    db.insert(debitNoteLines).values(linesArray).run();
    assignLineUnits(db, "debit_note_lines", "debit_note_id", debitNoteId);
  }

  const now = new Date().toISOString();
  const id = noteId ?? randomUUID();

  const supplier = context.sqlite.prepare("SELECT name FROM suppliers WHERE id = ?").get(data.supplierId) as { name: string } | undefined;
  if (!supplier) throw new Error("Supplier not found.");

  // A linked debit note first settles what is still open on its bill; any
  // excess (e.g. the bill is already paid) stays on the note as supplier credit.
  let appliedMinor = 0;
  if (data.purchaseInvoiceId) {
    const bill = context.sqlite.prepare("SELECT supplier_id, currency_code, document_status, internal_number FROM purchase_invoices WHERE id = ?")
      .get(data.purchaseInvoiceId) as { supplier_id: string; currency_code: string; document_status: string; internal_number: string } | undefined;
    if (!bill || bill.document_status !== "posted" || bill.supplier_id !== data.supplierId) {
      throw new Error("Choose a posted purchase invoice belonging to this supplier.");
    }
    if (bill.currency_code !== rate.currencyCode) {
      throw new Error(`This debit note must use the linked ${bill.currency_code} purchase invoice currency.`);
    }
    const debitable = debitableBillAmount(context.sqlite, data.purchaseInvoiceId, noteId);
    if (amounts.totalMinor > debitable) {
      throw new Error(`This debit note can't be more than ${moneyText(debitable, bill.currency_code, rate.currencyMinorUnit)}, the purchase invoice total less earlier debit notes.`);
    }
    appliedMinor = Math.min(amounts.totalMinor - used.amountMinor, billOpenExcludingNote(context.sqlite, data.purchaseInvoiceId, noteId));
  }
  // AP releases what the bill still carries for the part the note settles (its
  // remaining base, so payments at other rates and earlier notes add up exactly);
  // any excess stays as supplier credit at the note's rate. The difference from
  // the cost and VAT reversed is realized FX (see postDebitNote).
  const open = appliedMinor > 0 ? billOpenStateExcludingNote(context.sqlite, data.purchaseInvoiceId!, noteId) : null;
  const appliedBaseMinor = open && open.foreignOpenMinor > 0
    ? proportionalCarryingRelease(appliedMinor, open.foreignOpenMinor, Math.max(0, open.baseCarryingMinor))
    : 0;
  const excessMinor = amounts.totalMinor - appliedMinor - used.amountMinor;
  const excessBaseMinor = excessMinor > 0
    ? convertToBase(excessMinor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase)
    : 0;
  const baseReleasedMinor = figuresPosted ? appliedBaseMinor + used.baseMinor + excessBaseMinor : existingNote!.baseTotalMinor;

  context.sqlite.transaction(() => {
    if (!linkedBill && intent === "post" && existingNote?.documentStatus !== "posted") {
      rememberTypedRate(context.sqlite, businessId, userId, rate, rateInput);
    }
    if (intent === "post" && existingNote?.documentStatus !== "posted") assertMayPostAlone(businessId, userId, PURCHASE_NOTES.approval, base.baseTotalMinor, context.sqlite);
    let oldLineIds: string[] = [];
    let number: string;
    let shouldPost = intent === "post";
    let replace = false;
    
    if (noteId) {
      const current = context.db.select().from(debitNotes).where(eq(debitNotes.id, noteId)).get();
      if (!current) throw new Error("Debit note not found.");
      if (current.documentStatus === "void") throw new Error("A cancelled debit note cannot be edited.");
      assertUnchanged(context.sqlite, "debit_notes", noteId, data.version, "debit note");
      keepVersion(context.sqlite, { type: "debit_note", id: noteId, action: "edited", userId });
      if (edit?.change === "figures") assertVatSourceUnlocked(context.sqlite, "debit_note", noteId, current.taxDate);
      if (current.documentStatus === "posted" && current.debitNoteDate !== data.date) assertNotAfterVoidedRefund(context.sqlite, "supplier", "note", noteId, data.date);
      number = current.debitNoteNumber;
      shouldPost = current.documentStatus === "posted" || intent === "post";
      replace = current.documentStatus === "posted";
      // Whoever needs approval to post it can change its wording and dates, not its supplier, amounts or lines.
      if (edit?.linesChanged) assertMayPostAlone(businessId, userId, PURCHASE_NOTES.approval, Math.max(base.baseTotalMinor, noteBaseTotal(context.sqlite, current, edit.before)), context.sqlite, "debit note");

      context.sqlite.prepare(`UPDATE debit_notes SET supplier_id = ?, project_id = ?, purchase_invoice_id = ?, amounts_include_tax = ?, debit_note_date = ?, tax_date = ?, reference = ?, document_status = ?, subtotal_minor = ?, tax_minor = ?, total_minor = ?, currency_code = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?, base_subtotal_minor = ?, base_tax_minor = ?, base_total_minor = ?, updated_at = ? WHERE id = ?`).run(data.supplierId, data.projectId || null, // fix string | undefined
 (data.purchaseInvoiceId || null) as string | null, data.amountsIncludeTax ? 1 : 0, data.date, taxDate, (data.reference ?? null) as string | null, // fix ref
 status, amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, base.baseSubtotalMinor, base.baseTaxMinor, baseReleasedMinor, now, noteId);
      oldLineIds = (context.sqlite.prepare("SELECT id FROM debit_note_lines WHERE debit_note_id = ?").all(noteId) as { id: string }[]).map((row) => row.id);
      context.sqlite.prepare("DELETE FROM debit_note_lines WHERE debit_note_id = ?").run(noteId);
      context.sqlite.prepare("UPDATE debit_notes SET calculation_version = ? WHERE id = ?").run(calculationVersion, noteId);
    } else {
      // D1: the debit note number is allocated at posting; a draft carries a draft reference.
      assertDocumentCapacity(businessId, context.sqlite, "debit_notes");
      number = allocateDocumentNumber(context.sqlite, "debitNote", shouldPost);
      context.sqlite.prepare(`
        INSERT INTO debit_notes (
          id, debit_note_number, supplier_id, project_id, purchase_invoice_id, amounts_include_tax, debit_note_date,
          tax_date, reference, document_status, subtotal_minor, tax_minor,
          total_minor, currency_code, exchange_rate_to_base, exchange_rate_date,
          exchange_rate_source, base_subtotal_minor, base_tax_minor, base_total_minor,
          created_by, created_at, updated_at, posted_at, voided_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL
        )
      `).run(id, number, data.supplierId, data.projectId || null, // fix string | undefined
 (data.purchaseInvoiceId || null) as string | null, data.amountsIncludeTax ? 1 : 0, data.date, taxDate, (data.reference ?? null) as string | null, // fix ref
 status, amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, base.baseSubtotalMinor, base.baseTaxMinor, baseReleasedMinor, userId, now, now);
      if (!shouldPost) context.sqlite.prepare("UPDATE debit_notes SET draft_number = ? WHERE id = ?").run(number, id);
      context.sqlite.prepare("UPDATE debit_notes SET calculation_version = ? WHERE id = ?").run(calculationVersion, id);
    }
    
    saveDocumentDiscountHeader(context.sqlite, "debit_notes", id, documentDiscountOf(data), lines, Boolean(data.amountsIncludeTax));
    
    saveDocumentSections(context.sqlite, "debit_notes", id, data);
    
    insertLines(context.db, id, lines);
    saveLineCustomFieldValuesInTransaction(context.sqlite, "debit_note_line", lines.map((line: any) => ({ lineId: line.id, customFields: line.customFields })), oldLineIds);
    saveDocumentExtrasInTransaction(
      context.sqlite,
      { documentType: "debit-note", documentId: id, customFieldEntity: "debit_note", sources: [{ documentType: "purchase-invoice", documentId: data.purchaseInvoiceId }] },
      data,
    );

    if (shouldPost) assertMutationPermission(businessId, userId, "purchases", "post");
    if (shouldPost && !replace && noteId) number = assignFiscalNumberAtPosting(context.sqlite, "debitNote", noteId);
    if (shouldPost) {
      if (edit?.change !== "none") assertDateNotLocked(context.sqlite, data.date, "Debit note");
      if (figuresPosted) assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
      const postingLines = lines.map((line: any) => ({ ...line, projectId: effectiveProjectId(line.projectId || null, data.projectId || null) }));
      if (replace && edit?.change !== "none") {
        takeBackPosting(context.sqlite, { sourceType: "debit_note", documentId: id, documentLabel: "Debit Note", documentNumber: number });
      }
      if (edit?.change !== "none") {
        postDebitNote(context.sqlite, { id, debitNoteNumber: number, supplierId: data.supplierId, date: data.date, totalMinor: amounts.totalMinor, rate, baseCarryingAmountReleased: baseReleasedMinor }, postingLines, false);
      }
      if (figuresPosted) {
        replaceTaxEntries(context.sqlite, {
          sourceType: "debit_note", sourceId: id, sourceNumber: number,
          partyName: supplier.name, taxDate, direction: "purchases",
          supplyEmirate: null, sign: -1, rate,
        }, postingLines);
        if (replace) undoSourceNoteFx(context.sqlite, "supplier", id, number);
        context.sqlite.prepare("DELETE FROM debit_note_allocations WHERE debit_note_id = ? AND purchase_invoice_id = ?").run(id, data.purchaseInvoiceId || "");
        if (data.purchaseInvoiceId && appliedMinor > 0) {
          context.sqlite.prepare(`
            INSERT INTO debit_note_allocations (
              id, debit_note_id, purchase_invoice_id, amount_minor,
              base_carrying_amount_released, settlement_base_amount, realized_fx_amount
            ) VALUES (?, ?, ?, ?, ?, ?, 0)
          `).run(randomUUID(), id, data.purchaseInvoiceId, appliedMinor, appliedBaseMinor, appliedBaseMinor);
        }
      } else if (edit?.change === "coding") {
        // The same figures: the VAT rows are in the return as they are, and only follow to another project; what the note settles stays.
        moveTaxEntriesToProjects(context.sqlite, "debit_note", id, postingLines);
      }
      context.sqlite.prepare("UPDATE debit_notes SET document_status = 'posted', posted_at = COALESCE(posted_at, ?) WHERE id = ?").run(now, id);
      if (replace && figuresPosted) assertNoteNotNeeded(context.sqlite, PURCHASE_NOTES, data.purchaseInvoiceId);
      // Its goods and those of the bill's other notes share what never came.
      if (edit?.change !== "none") settleDebitedGoods(context.sqlite, { businessId, userId }, { billIds: [existingNote?.purchaseInvoiceId, data.purchaseInvoiceId] });
      settleStock(context.sqlite, { businessId, userId }, { billIds: [existingNote?.purchaseInvoiceId, data.purchaseInvoiceId] });
      // Made smaller, it leaves the bill open for what another of its notes has left.
      if (replace && figuresPosted && data.purchaseInvoiceId) coverWithSourceNotes(businessId, userId, context.sqlite, supplierPaymentConfig, [data.purchaseInvoiceId]);
      if (figuresPosted && data.purchaseInvoiceId) takeBackClosedRests(businessId, userId, context.sqlite, supplierPaymentConfig, data.purchaseInvoiceId);
      // A bill debited in full no longer counts towards its purchase order.
      syncPurchaseOrderOfBill(context.sqlite, data.purchaseInvoiceId);
      if (replace && figuresPosted) assertBillStillHoldsNumber(context.sqlite, data.purchaseInvoiceId);
    }

    recordActivity(businessId, {
      userId,
      action: shouldPost && !posted ? "posted" : (noteId ? "updated" : "created"),
      entityType: "debit_note",
      entityId: id,
      entityNumber: number,
      summary: `${shouldPost && !posted ? "Issued" : (noteId ? "Updated" : "Created")} debit note ${number}`,
      details: { debitNoteNumber: number, totalMinor: amounts.totalMinor, currency: rate.currencyCode, supplierId: data.supplierId, purchaseInvoiceId: data.purchaseInvoiceId, ...(shouldPost ? { appliedToInvoiceMinor: appliedMinor, unallocatedCreditMinor: amounts.totalMinor - appliedMinor } : {}) },
      sqlite: context.sqlite,
    });
  }).immediate();
  
  return id;
}

/** A stored debit note as save input, dated as given (duplicate: today; post: its own dates). */
function debitNoteInputOf(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], record: NonNullable<ReturnType<typeof getDebitNote>>, dates: { date: string; taxDate: string }) {
  const { note, lines } = record;
  const rate = storedRateSnapshot(sqlite, note);
  const lineCustomFields = customFieldValuesForEntitiesInDb(sqlite, "debit_note_line", lines.map((line: any) => line.id));
  const input = { 
    currencyCode: rate.currencyCode, 
    exchangeRateToBase: rate.exchangeRateToBase, 
    exchangeRateDate: rate.currencyCode === rate.baseCurrencyCode ? dates.date : rate.exchangeRateDate, 
    exchangeRateSource: rate.exchangeRateSource, 
    supplierId: note.supplierId, 
    projectId: note.projectId ?? "", 
    purchaseInvoiceId: note.purchaseInvoiceId, 
    amountsIncludeTax: note.amountsIncludeTax, 
    ...documentDiscountInputOf(note),
    ...documentSectionsInputOf(note),
    date: dates.date,
    taxDate: dates.taxDate, 
    reference: note.reference ?? "", 
    lines: lines.map((line: any) => ({ 
      description: line.description, 
      ...formattedDescription(line),
      quantity: quantityMicrosToInput(line.quantityMicros), 
      unitPrice: minorToInput(line.unitPriceMinor, rate.currencyMinorUnit), 
      itemId: line.itemId ?? "",
      discountType: line.discountType, 
      discountValue: line.discountValue || "0", 
      expenseAccountId: line.expenseAccountId, 
      taxCodeId: line.taxCodeId, 
      projectId: line.projectId ?? null,
      customFields: lineCustomFields.get(line.id) ?? {},
    })) 
  };
  return input as DebitNoteInput;
}

/** Posts a draft debit note as it was saved (from its page). */
export function postDraftDebitNote(businessId: string, userId: string, noteId: string) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const record = getDebitNote(businessId, userId, noteId);
  if (!record) throw new Error("Debit note not found.");
  if (record.note.documentStatus !== "draft") throw new Error("Only a draft debit note can be posted.");
  const input = debitNoteInputOf(getBusinessDb(businessId, userId).sqlite, record, { date: record.note.debitNoteDate, taxDate: record.note.taxDate ?? record.note.debitNoteDate });
  return saveDebitNote(businessId, userId, input, "post", noteId, { asSaved: true });
}

/**
 * The goods of an item on a posted note stay here: the supplier only gave money
 * back. Its lines go from the account of stock adjustments to the item's cost
 * of sales, so nothing waits for an adjustment any more.
 */
export function keepDebitedGoods(businessId: string, userId: string, noteId: string, itemId: string) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  const record = getDebitNote(businessId, userId, noteId);
  if (record?.note.documentStatus !== "posted") throw new Error("Only for a posted debit note.");
  const accounts = sqlite.prepare("SELECT s.inventory_adjustment_account_id AS adjustments, i.cost_of_sales_account_id AS costs FROM business_accounting_settings s, inventory_items i WHERE s.id = 'default' AND i.id = ?").get(itemId) as { adjustments: string; costs: string } | undefined;
  const input = debitNoteInputOf(sqlite, record, { date: record.note.debitNoteDate, taxDate: record.note.taxDate ?? record.note.debitNoteDate });
  const lines = input.lines.map((line) => (accounts && line.itemId === itemId && line.expenseAccountId === accounts.adjustments ? { ...line, expenseAccountId: accounts.costs } : line));
  return saveDebitNote(businessId, userId, { ...input, lines }, "post", noteId);
}

export function deleteDebitNote(businessId: string, userId: string, noteId: string) {
  assertDeleteDraftPermission(businessId, userId, "purchases", noteId);
  const context = getBusinessDb(businessId, userId); 
  const note = context.db.select().from(debitNotes).where(eq(debitNotes.id, noteId)).get();
  if (!note) throw new Error("Debit note not found."); 
  if (note.documentStatus !== "draft") throw new Error("Only draft debit notes can be deleted.");
  const filesToRemove = context.sqlite.transaction(() => {
    const files = detachDocumentAttachmentsInTransaction(context.sqlite, "debit_note", noteId);
    context.db.delete(debitNotes).where(eq(debitNotes.id, noteId)).run();
    return files;
  }).immediate();
  removeStoredFiles(context.paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: "debit_note",
    entityId: noteId,
    entityNumber: note.debitNoteNumber,
    summary: `Deleted draft debit note ${note.debitNoteNumber}`,
    sqlite: context.sqlite,
  });
}

/** `day`: when it leaves the books (void-day-service.ts). */
export function voidDebitNote(businessId: string, userId: string, noteId: string, options: { day?: string } = {}) {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  const context = getBusinessDb(businessId, userId); 
  const note = context.db.select().from(debitNotes).where(eq(debitNotes.id, noteId)).get();
  if (!note) throw new Error("Debit note not found."); 
  if (note.documentStatus !== "posted") throw new Error("Only posted debit notes can be cancelled.");
  const lock = noteVoidLock(context.sqlite, PURCHASE_NOTES, editedNote(note));
  if (lock) throw new LinkedError(lock.text, lock.links ?? []);
  const now = new Date().toISOString();
  context.sqlite.transaction(() => { 
    const source = { type: "debit_note", id: noteId, date: note.debitNoteDate, taxDate: note.taxDate };
    const day = chosenVoidDay(context.sqlite, source, options.day);
    keepVersion(context.sqlite, { type: "debit_note", id: noteId, action: "voided" });
    takeOutOfBooks(context.sqlite, source, day);
    takeOutSourceNoteFx(context.sqlite, "supplier", noteId, day);
    context.sqlite.prepare("UPDATE debit_notes SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, noteId);
    assertNoteNotNeeded(context.sqlite, PURCHASE_NOTES, note.purchaseInvoiceId);
    settleDebitedGoods(context.sqlite, { businessId, userId }, { billIds: [note.purchaseInvoiceId] });
    settleStock(context.sqlite, { businessId, userId }, { billIds: [note.purchaseInvoiceId] });
    if (note.purchaseInvoiceId) coverWithSourceNotes(businessId, userId, context.sqlite, supplierPaymentConfig, [note.purchaseInvoiceId]);
    syncPurchaseOrderOfBill(context.sqlite, note.purchaseInvoiceId);
    assertBillStillHoldsNumber(context.sqlite, note.purchaseInvoiceId);

    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "debit_note",
      entityId: noteId,
      entityNumber: note.debitNoteNumber,
      summary: `Cancelled debit note ${note.debitNoteNumber}${onDayText(day)}`,
      details: { debitNoteNumber: note.debitNoteNumber, totalMinor: note.totalMinor, supplierId: note.supplierId },
      sqlite: context.sqlite,
    });
  }).immediate();
}

/**
 * Cancels a posted purchase invoice by issuing and posting a debit note for its
 * full amount, for one that may not be voided any more (its VAT return is
 * finalized, or its period closed). Refused for stock lines: a debit note
 * doesn't take goods off the inventory account. Returns the debit note's id.
 */
export function cancelPurchaseInvoiceWithDebitNote(businessId: string, userId: string, invoiceId: string, options: { reason?: string; /** The number of the supplier's credit note. */ reference?: string; /** Today when left out. */ day?: string } = {}) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    const record = getPurchaseInvoice(businessId, userId, invoiceId);
    if (!record) throw new Error("Purchase invoice not found.");
    const { invoice } = record;
    if (invoice.documentStatus !== "posted") throw new Error("Only posted purchase invoices can be cancelled with a debit note.");
    if (debitableBillAmount(sqlite, invoiceId) <= 0) throw new Error(`${invoice.internalNumber} is debited in full already.`);
    const stock = debitNoteStockBlock(sqlite, invoiceId);
    if (stock) throw new Error(stock);
    const start = noteStart(sqlite, PURCHASE_NOTES, invoiceId);
    if (!start.complete) throw new Error(restUnclear("debit note"));
    const today = options.day ?? getBusinessTodayIso();
    const reason = options.reason?.trim() ? `: ${options.reason.trim()}` : "";
    const noteId = saveDebitNote(businessId, userId, {
      currencyCode: invoice.currencyCode,
      supplierId: invoice.supplierId,
      projectId: invoice.projectId ?? "",
      purchaseInvoiceId: invoiceId,
      amountsIncludeTax: start.amountsIncludeTax,
      documentDiscountType: start.documentDiscountType,
      documentDiscountValue: start.documentDiscountValue,
      // Never before the bill it takes back.
      date: invoice.invoiceDate > today ? invoice.invoiceDate : today,
      taxDate: invoice.taxDate > today ? invoice.taxDate : today,
      reference: options.reference ?? "",
      lines: carryLineFields(businessId, userId, "debit_note_line", start.lines).map(({ accountId, ...line }) => ({ ...line, expenseAccountId: accountId })),
    } as DebitNoteInput, "post");
    carryHeaderFields(businessId, userId, { documentType: "debit-note", documentId: noteId }, [{ documentType: "purchase-invoice", documentId: invoiceId }]);
    const note = sqlite.prepare("SELECT debit_note_number AS number FROM debit_notes WHERE id = ?").get(noteId) as { number: string };
    if (debitableBillAmount(sqlite, invoiceId) !== 0) throw new Error("A tax code on this purchase invoice has changed since it was posted, so a full debit note would not match it. Create a debit note and check its amounts.");
    // Printed on the note: it has no reason of its own, as a credit note has.
    sqlite.prepare("UPDATE debit_notes SET notes = ? WHERE id = ?").run(`Cancellation of invoice ${invoice.supplierInvoiceNumber || invoice.internalNumber}${reason}`, noteId);
    // The bill's own history says it was cancelled (the debit note logs its issue on itself).
    recordActivity(businessId, {
      userId,
      action: "updated",
      entityType: "purchase_invoice",
      entityId: invoiceId,
      entityNumber: invoice.internalNumber,
      summary: `Cancelled purchase invoice ${invoice.internalNumber} with debit note ${note.number}${reason}`,
      details: { debitNoteId: noteId, debitNoteNumber: note.number },
      sqlite,
    });
    return noteId;
  }).immediate();
}

export function getDebitNote(businessId: string, userId: string, noteId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.sqlite.prepare(`
    SELECT n.*, s.name as supplierName, s.email as supplierEmail, s.default_currency_code as supplierCurrency, pi.internal_number as purchaseInvoiceNumber, NULLIF(pi.supplier_invoice_number, '') as supplierInvoiceNumber, pi.invoice_date as purchaseInvoiceDate
    FROM debit_notes n
    JOIN suppliers s ON n.supplier_id = s.id
    LEFT JOIN purchase_invoices pi ON pi.id = n.purchase_invoice_id
    WHERE n.id = ?
  `).get(noteId) as any;
  
  if (!header) return null;
  
  const lines = context.sqlite.prepare(`
    SELECT l.*, a.name as accountName, t.name as taxCodeName, t.rate_basis_points as taxRateBasisPoints, p.code as projectCode, p.name as projectName
    FROM debit_note_lines l
    JOIN accounts a ON l.expense_account_id = a.id
    JOIN tax_codes t ON l.tax_code_id = t.id
    LEFT JOIN projects p ON l.project_id = p.id
    WHERE l.debit_note_id = ?
    ORDER BY l.position ASC
  `).all(noteId) as any[];

  const journal = context.sqlite.prepare(
    "SELECT id, entry_number FROM journal_entries WHERE source_type = 'debit_note' AND source_id = ? LIMIT 1",
  ).get(noteId) as { id: string; entry_number: string } | undefined;

  return {
    note: {
      id: header.id,
      debitNoteNumber: header.debit_note_number,
      supplierId: header.supplier_id,
      supplierName: header.supplierName,
      supplierEmail: header.supplierEmail ?? null,
      supplierCurrency: header.supplierCurrency,
      purchaseInvoiceId: header.purchase_invoice_id,
      purchaseInvoiceNumber: (header.purchaseInvoiceNumber as string | null) ?? null,
      /** The supplier's own number of that invoice. */
      supplierInvoiceNumber: (header.supplierInvoiceNumber as string | null) ?? null,
      purchaseInvoiceDate: (header.purchaseInvoiceDate as string | null) ?? null,
      projectId: header.project_id,
      amountsIncludeTax: header.amounts_include_tax === 1,
      documentDiscountType: header.document_discount_type as "none" | "percentage" | "fixed",
      documentDiscountValue: header.document_discount_value as string,
      documentDiscountMinor: header.document_discount_minor as number,
      contentSections: (header.content_sections as string | null) ?? null,
      termsSections: (header.terms_sections as string | null) ?? null,
      notes: (header.notes as string | null) ?? null,
      terms: (header.terms as string | null) ?? null,
      debitNoteDate: header.debit_note_date,
      taxDate: header.tax_date,
      reference: header.reference,
      documentStatus: header.document_status,
      subtotalMinor: header.subtotal_minor,
      taxMinor: header.tax_minor,
      totalMinor: header.total_minor,
      baseTotalMinor: header.base_total_minor ?? header.total_minor,
      journalEntryId: journal?.id ?? null,
      currencyCode: header.currency_code,
      exchangeRateToBase: header.exchange_rate_to_base,
      exchangeRateDate: header.exchange_rate_date,
      exchangeRateSource: header.exchange_rate_source,
      calculationVersion: Number(header.calculation_version ?? 2),
      draftNumber: (header.draft_number ?? null) as string | null,
    },
    journal: journal ? { id: journal.id, entryNumber: journal.entry_number } : null,
    lines: lines.map((line: any) => ({
      id: line.id,
      description: line.description,
      descriptionRich: line.description_rich,
      itemId: (line.item_id as string | null) ?? null,
      quantityMicros: line.quantity_micros,
      unitPriceMinor: line.unit_price_minor,
      discountType: line.discount_type,
      discountValue: line.discount_value,
      expenseAccountId: line.expense_account_id,
      expenseAccountName: line.accountName,
      taxCodeId: line.tax_code_id,
      taxCodeName: line.taxCodeName,
      taxCodeRate: line.taxRateBasisPoints,
      projectId: line.project_id,
      projectCode: line.projectCode,
      projectName: line.projectName,
      netAmountMinor: line.net_amount_minor,
      taxAmountMinor: line.tax_amount_minor,
      grossAmountMinor: line.gross_amount_minor,
      documentDiscountNetMinor: line.document_discount_net_minor as number,
      documentDiscountTaxMinor: line.document_discount_tax_minor as number,
      documentDiscountGrossMinor: line.document_discount_gross_minor as number,
    }))
  };
}
