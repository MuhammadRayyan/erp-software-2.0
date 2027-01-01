import { assertHasLines } from "@/modules/documents/document-lines";
import { chosenVoidDay, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { keepVersion } from "@/modules/history/history-service";
import { carryHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { assertUnchanged } from "@/modules/shared/record-version";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { assertMayPostAlone } from "@/modules/approvals/approval-policy";
import { assertNoteNotNeeded, noteBaseTotal, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { buyerIsHeld, buyerOnSave, logBuyerDetails } from "@/modules/documents/engine/buyer-details";
import { assertNoteEditable, noteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { noteStart, restUnclear, settleNoteLines } from "@/modules/documents/engine/note-rest";
import { syncSalesOrderOfInvoice } from "@/modules/sales-orders/order-invoicing";
import { assertMutationPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { customers, salesCreditNoteLines, salesCreditNotes, salesInvoices } from "@/core/db/business-schema";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { postCreditNote } from "@/modules/accounting/services/credit-note-posting-service";
import { allocateNumber, hasDraftReference } from "@/modules/accounting/services/numbering-service";
import { addCustomerToProjects } from "@/modules/projects/project-clients";
import { effectiveProjectId, validateProjectReferences } from "@/modules/projects/project-validation";
import { keepSupplyEmirate, moveTaxEntriesToProjects, postedSupplyEmirate, renameTaxEntryParty, replaceTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked } from "@/modules/tax/tax-lock-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { CHOOSE_A_REASON } from "./credit-reasons";
import { FieldInputError } from "@/lib/action-result";
import { creditNoteInputSchema, type CreditNoteInput } from "./credit-note-input";
import { convertDocumentLinesToBase, convertToBase, minorToCurrencyInput,  proportionalCarryingRelease } from "@/modules/currency/conversion";
import { receiptConfig } from "@/modules/receipts/receipt-service";
import { assertNotAfterVoidedRefund } from "@/modules/settlement/credit-sources";
import { takeBackClosedRests } from "@/modules/settlement/closed-rest-service";
import { coverWithSourceNotes, takeOutSourceNoteFx, undoSourceNoteFx } from "@/modules/settlement/note-credit";
import { LinkedError } from "@/lib/document-links";
import { storedRateSnapshot } from "@/modules/currency/validation";
import { calculateLines, postedLinesOf, calculationVersionForNote, totalsForLines, type StoredLine, documentDiscountLineFields, documentDiscountOf, saveDocumentDiscountHeader, saveDocumentSections } from "@/modules/accounting/services/document-line-calculator";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { keepLineIds, postingChangeBetween, takeBackPosting } from "@/modules/accounting/services/posting-amendment-service";
import { assertSourceMutable } from "@/modules/documents/source-mutability";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { recordEInvoiceAtPosting, recordSourceVoided } from "@/modules/einvoicing/outbox/document-service";
import { assignLineUnits } from "@/modules/units-of-measure/line-units";
import { sellerSnapshot, customerSnapshot } from "@/modules/shared/document-party-snapshot";
import { customFieldValuesForEntitiesInDb, saveLineCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { saveDocumentExtrasInTransaction } from "@/modules/documents/document-extras";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";

export type CreditNoteStatus = "draft" | "posted" | "void";
export type CreditNoteIntent = "draft" | "post";
function receiptTotal(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) {
  return (sqlite.prepare(`SELECT COALESCE(SUM(ra.amount_minor), 0) AS amount FROM receipt_allocations ra INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted' WHERE ra.sales_invoice_id = ?`).get(invoiceId) as { amount: number }).amount;
}

function creditTotal(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, excludeNoteId?: string) {
  const values = excludeNoteId ? [invoiceId, excludeNoteId] : [invoiceId];
  return (sqlite.prepare(`SELECT COALESCE(SUM(scna.amount_minor), 0) AS amount FROM sales_credit_note_allocations scna INNER JOIN sales_credit_notes scn ON scn.id = scna.credit_note_id AND scn.document_status = 'posted' WHERE scna.sales_invoice_id = ?${excludeNoteId ? " AND scn.id <> ?" : ""}`).get(...values) as { amount: number }).amount;
}

function remainingBaseCarrying(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, excludeNoteId?: string) {
  const invoice = sqlite.prepare("SELECT base_total_minor FROM sales_invoices WHERE id = ?").get(invoiceId) as { base_total_minor: number };
  const receipts = (sqlite.prepare(`
    SELECT COALESCE(SUM(ra.base_carrying_amount_released), 0) AS amount
    FROM receipt_allocations ra INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted'
    WHERE ra.sales_invoice_id = ?
  `).get(invoiceId) as { amount: number }).amount;
  const values = excludeNoteId ? [invoiceId, excludeNoteId] : [invoiceId];
  const credits = (sqlite.prepare(`
    SELECT COALESCE(SUM(scna.base_carrying_amount_released), 0) AS amount
    FROM sales_credit_note_allocations scna
    INNER JOIN sales_credit_notes scn ON scn.id = scna.credit_note_id AND scn.document_status = 'posted'
    WHERE scna.sales_invoice_id = ?${excludeNoteId ? " AND scn.id <> ?" : ""}
  `).get(...values) as { amount: number }).amount;
  return Math.max(0, invoice.base_total_minor - receipts - credits);
}

function remainingInvoiceBalance(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, excludeNoteId?: string) {
  const invoice = sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE id = ? AND document_status = 'posted'").get(invoiceId) as { total_minor: number } | undefined;
  if (!invoice) return 0;
  return Math.max(0, invoice.total_minor - receiptTotal(sqlite, invoiceId) - creditTotal(sqlite, invoiceId, excludeNoteId));
}

export function getRemainingInvoiceBalance(businessId: string, userId: string, invoiceId: string, excludeNoteId?: string) {
  return remainingInvoiceBalance(getBusinessDb(businessId, userId).sqlite, invoiceId, excludeNoteId);
}

/**
 * How much of an invoice can still be credited: its total less earlier posted
 * credit notes raised against it. Unlike the open balance this does not shrink
 * when the invoice is paid, so a fully paid invoice can still be credited and
 * the excess becomes customer credit (applied elsewhere or refunded).
 */
export function creditableInvoiceAmount(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, excludeNoteId?: string) {
  const invoice = sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE id = ? AND document_status = 'posted'").get(invoiceId) as { total_minor: number } | undefined;
  if (!invoice) return 0;
  const values = excludeNoteId ? [invoiceId, excludeNoteId] : [invoiceId];
  const credited = (sqlite.prepare(`
    SELECT COALESCE(SUM(total_minor), 0) AS amount FROM sales_credit_notes
    WHERE source_invoice_id = ? AND document_status = 'posted'${excludeNoteId ? " AND id <> ?" : ""}
  `).get(...values) as { amount: number }).amount;
  return Math.max(0, invoice.total_minor - credited);
}

/**
 * `creditableInvoiceAmount` of every posted invoice, by invoice id, in one
 * query: the picker of a credit note asks for all of them. `excludeNoteId`:
 * the note being edited, which does not count against its own invoice.
 */
export function listCreditableInvoiceAmounts(businessId: string, userId: string, excludeNoteId?: string, customerId: string | null = null): Map<string, number> {
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT i.id, MAX(0, i.total_minor - COALESCE(credited.amount, 0)) AS amount
    FROM sales_invoices i
    LEFT JOIN (
      SELECT source_invoice_id, SUM(total_minor) AS amount FROM sales_credit_notes
      WHERE document_status = 'posted' AND id <> @note GROUP BY source_invoice_id
    ) credited ON credited.source_invoice_id = i.id
    WHERE i.document_status = 'posted' AND (@customer IS NULL OR i.customer_id = @customer)
  `).all({ note: excludeNoteId ?? "", customer: customerId }) as { id: string; amount: number }[];
  return new Map(rows.map((row) => [row.id, row.amount]));
}

export function getCreditableInvoiceAmount(businessId: string, userId: string, invoiceId: string, excludeNoteId?: string) {
  return creditableInvoiceAmount(getBusinessDb(businessId, userId).sqlite, invoiceId, excludeNoteId);
}

/**
 * The invoice a new credit note may be made from (`?invoiceId=`): posted and
 * with something left to credit. A draft or void invoice, or one already
 * fully credited, is no source: the form would be filled while its invoice
 * picker (posted invoices only) stays empty.
 */
export function creditableSourceInvoice(businessId: string, userId: string, invoiceId: string | undefined) {
  if (!invoiceId) return null;
  const source = getInvoice(businessId, userId, invoiceId);
  if (!source || source.invoice.documentStatus !== "posted") return null;
  return getCreditableInvoiceAmount(businessId, userId, source.invoice.id) > 0 ? source : null;
}


import { drizzle } from "drizzle-orm/better-sqlite3";
import * as businessSchema from "@/core/db/business-schema";
import { getBusinessTodayIso, moneyText } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";

function insertLines(
  dbOrSqlite: ReturnType<typeof getBusinessDb>["db"] | ReturnType<typeof getBusinessDb>["sqlite"],
  noteId: string,
  lines: StoredLine[],
) {
  if (lines.length === 0) return;
  const db = "insert" in dbOrSqlite ? dbOrSqlite : drizzle(dbOrSqlite, { schema: businessSchema });
  const linesArray = lines.map((line) => ({
    id: line.id,
    creditNoteId: noteId,
    description: line.description,
    descriptionRich: storedFormattedDescription(line),
    quantityMicros: line.quantityMicros,
    unitPriceMinor: line.unitPriceMinor,
    discountType: (line.discountType as "none" | "percentage" | "fixed") || "none",
    discountValue: line.discountValue || "0",
    salesAccountId: line.salesAccountId,
    taxCodeId: line.taxCodeId,
    projectId: line.projectId || null,
    itemId: line.itemId || null,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
    grossAmountMinor: line.grossAmountMinor,
    ...documentDiscountLineFields(line),
    position: line.lineIndex,
  }));
  db.insert(salesCreditNoteLines).values(linesArray).run();
  assignLineUnits(db, "sales_credit_note_lines", "credit_note_id", noteId);
}


export function listCreditNotes(
  businessId: string, 
  userId: string, 
  filters?: { customerId?: string; from?: string; to?: string }
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const where: string[] = [];
  const params: string[] = [];
  if (filters?.customerId) {
    where.push("scn.customer_id = ?");
    params.push(filters.customerId);
  }
  if (filters?.from) {
    where.push("scn.date >= ?");
    params.push(filters.from);
  }
  if (filters?.to) {
    where.push("scn.date <= ?");
    params.push(filters.to);
  }
  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = sqlite.prepare(`
    SELECT scn.*, c.name AS customer_name, i.invoice_number, cur.minor_unit AS currency_minor_unit,
      (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, scn.project_id)) FROM sales_credit_note_lines l WHERE l.credit_note_id = scn.id) AS project_ids
    FROM sales_credit_notes scn
    INNER JOIN customers c ON c.id = scn.customer_id
    INNER JOIN sales_invoices i ON i.id = scn.source_invoice_id
    INNER JOIN currencies cur ON cur.code = scn.currency_code
    ${whereClause}
    ORDER BY scn.date DESC, scn.created_at DESC, scn.rowid DESC
  `).all(...params) as {
    id: string; credit_note_number: string; customer_id: string; customer_name: string;
    source_invoice_id: string; invoice_number: string; project_id: string | null; project_ids: string | null;
    date: string; reference: string | null; reason: string | null; document_status: CreditNoteStatus;
    subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number; created_at: string; updated_at: string;
  }[];
  const projects = sqlite.prepare("SELECT id, name FROM projects").all() as { id: string; name: string }[];
  const projectById = new Map(projects.map((project) => [project.id, project.name]));
  return rows.map((row) => { const projectIds = row.project_ids?.split(",").filter(Boolean) ?? []; return { ...row, projectIds, projectNames: projectIds.map((id) => projectById.get(id) ?? id) }; });
}

export function getCreditNote(businessId: string, userId: string, noteId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ note: salesCreditNotes, customer: customers, invoice: salesInvoices }).from(salesCreditNotes).innerJoin(customers, eq(customers.id, salesCreditNotes.customerId)).innerJoin(salesInvoices, eq(salesInvoices.id, salesCreditNotes.sourceInvoiceId)).where(eq(salesCreditNotes.id, noteId)).get();
  if (!header) return null;
  const lines = context.db.select().from(salesCreditNoteLines).where(eq(salesCreditNoteLines.creditNoteId, noteId)).orderBy(asc(salesCreditNoteLines.position)).all();
  const accounts = context.sqlite.prepare("SELECT id, name FROM accounts").all() as { id: string; name: string }[];
  const taxes = context.sqlite.prepare("SELECT id, name, rate_basis_points FROM tax_codes").all() as { id: string; name: string; rate_basis_points: number }[];
  const projects = context.sqlite.prepare("SELECT id, code, name FROM projects").all() as { id: string; code: string; name: string }[];
  const accountById = new Map(accounts.map((row) => [row.id, row]));
  const taxById = new Map(taxes.map((row) => [row.id, row]));
  const projectById = new Map(projects.map((row) => [row.id, row]));
  const journal = context.sqlite.prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'sales_credit_note' AND source_id = ?").get(noteId) as { id: string; entry_number: string } | undefined;
  return {
    ...header,
    project: header.note.projectId ? projectById.get(header.note.projectId) ?? null : null,
    lines: lines.map((line) => { const projectId = effectiveProjectId(line.projectId, header.note.projectId); return { ...line, salesAccount: accountById.get(line.salesAccountId) ?? null, taxCode: taxById.get(line.taxCodeId) ?? null, project: projectId ? projectById.get(projectId) ?? null : null }; }),
    journal: journal ? { id: journal.id, entryNumber: journal.entry_number } : null,
  };
}

const editedNote = (note: typeof salesCreditNotes.$inferSelect) => ({
  id: note.id, number: note.creditNoteNumber, documentStatus: note.documentStatus, date: note.date, taxDate: note.taxDate, invoiceId: note.sourceInvoiceId, currencyCode: note.currencyCode,
});

/** What saving a posted note with these lines changes in the books; refused when its period, or credit that is used, holds it. */
function editOf(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  note: typeof salesCreditNotes.$inferSelect,
  data: { customerId: string; sourceInvoiceId: string; projectId?: string; date: string; taxDate: string; supplyEmirate: string | null; totalMinor: number },
  lines: StoredLine[],
) {
  const previous = sqlite.prepare("SELECT id, sales_account_id AS accountId, tax_code_id AS taxCodeId, project_id AS projectId, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor, gross_amount_minor AS grossAmountMinor FROM sales_credit_note_lines WHERE credit_note_id = ? ORDER BY position")
    .all(note.id) as { id: string; accountId: string; taxCodeId: string; projectId: string | null; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }[];
  const before = previous.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, note.projectId) }));
  const after = lines.map((line) => ({ accountId: line.salesAccountId, taxCodeId: line.taxCodeId, projectId: effectiveProjectId(line.projectId, data.projectId), netAmountMinor: line.netAmountMinor, taxAmountMinor: line.taxAmountMinor }));
  const dates = { date: note.date, taxDate: note.taxDate, supplyEmirate: note.supplyEmirate ?? postedSupplyEmirate(sqlite, "sales_credit_note", note.id) };
  const old = { partyId: note.customerId, ...dates, lines: before };
  const change = postingChangeBetween(old, { partyId: data.customerId, date: data.date, taxDate: data.taxDate, supplyEmirate: data.supplyEmirate, lines: after });
  const used = assertNoteEditable(sqlite, SALES_NOTES, editedNote(note), {
    posting: change, invoiceId: data.sourceInvoiceId, partyChanged: data.customerId !== note.customerId, dateChanged: data.date !== note.date || data.taxDate !== note.taxDate, totalMinor: data.totalMinor,
  });
  return { change, used, before, after, linesChanged: postingChangeBetween(old, { partyId: data.customerId, ...dates, lines: after }) !== "none" };
}

export function saveCreditNote(businessId: string, userId: string, input: CreditNoteInput, intent: CreditNoteIntent, noteId?: string, options?: { /** A draft posted as it was saved: nothing in `input` is new. */ asSaved?: boolean }) {
  if (options?.asSaved && noteId) assertMutationPermission(businessId, userId, "sales", "post");
  else assertSavePermission(businessId, userId, "sales", noteId, intent);
  let data = creditNoteInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const existingNote = noteId ? context.db.select().from(salesCreditNotes).where(eq(salesCreditNotes.id, noteId)).get() : undefined;
  const posted = existingNote?.documentStatus === "posted";
  if (posted || intent === "post") assertHasLines(data.lines);
  if (posted && existingNote.sourceInvoiceId !== data.sourceInvoiceId) assertNoteEditable(context.sqlite, SALES_NOTES, editedNote(existingNote), { posting: "none", invoiceId: data.sourceInvoiceId, partyChanged: false, dateChanged: false, totalMinor: existingNote.totalMinor });
  const invoice = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, data.sourceInvoiceId)).get();
  if (!invoice || invoice.documentStatus !== "posted" || invoice.customerId !== data.customerId) throw new Error("Choose a posted invoice belonging to this customer.");
  // Issued credit notes keep their VAT rounding method (D3); drafts and new notes round as their invoice did.
  const calculationVersion = calculationVersionForNote(existingNote, invoice);
  if (input.currencyCode && input.currencyCode.toUpperCase() !== invoice.currencyCode) {
    throw new Error(`This credit note must use the linked ${invoice.currencyCode} invoice currency.`);
  }
  const rate = storedRateSnapshot(context.sqlite, posted ? existingNote : invoice);
  // What the invoice has can be taken back, in full or in part, and a posted note keeps what it has.
  const takesBack = postedLinesOf(context.sqlite, "sales_invoice_lines", invoice.id);
  const postedLines = postedLinesOf(context.sqlite, "sales_credit_note_lines", existingNote?.documentStatus === "posted" ? noteId : null);
  const keptProjectIds = [invoice.projectId, existingNote?.documentStatus === "posted" ? existingNote.projectId : null, ...[...takesBack, ...postedLines].map((line) => line.projectId)];
  validateProjectReferences(context.sqlite, { headerProjectId: data.projectId, lineProjectIds: data.lines.map((line) => line.projectId), keptProjectIds });
  const lines = calculateLines(context.sqlite, data.lines, rate.currencyMinorUnit, { accountTypeFilter: "income", taxDirection: "sales", supportItems: false, accountFieldOnLine: "salesAccountId", amountsIncludeTax: data.amountsIncludeTax, documentDiscount: documentDiscountOf(data), calculationVersion, postedLines, takesBack });
  // Credit notes do not move stock, so items are not "supported" by the calculator;
  // the item reference is still stored for the e-invoice line (name, unit, type).
  lines.forEach((line, index) => { line.itemId = data.lines[index]?.itemId || null; });
  settleNoteLines(context.sqlite, SALES_NOTES, lines, { invoiceId: invoice.id, noteId, posted, amountsIncludeTax: Boolean(data.amountsIncludeTax), discount: documentDiscountOf(data) });
  const amounts = totalsForLines(lines);
  const creditable = creditableInvoiceAmount(context.sqlite, invoice.id, noteId);
  if (amounts.totalMinor > creditable) {
    throw new Error(`This credit note can't be more than ${moneyText(creditable, invoice.currencyCode, rate.currencyMinorUnit)}, the invoice total less earlier credit notes.`);
  }
  // The form has no tax date: one apart from the note's date stays when the note is edited.
  const taxDate = data.taxDate || (existingNote && existingNote.taxDate !== existingNote.date ? existingNote.taxDate : data.date);
  // The credit goes to the same VAT-return emirate as the invoice it reduces.
  if (!data.supplyEmirate) {
    const supplyEmirate = (posted ? existingNote.supplyEmirate ?? postedSupplyEmirate(context.sqlite, "sales_credit_note", existingNote.id) : null) ?? invoice.supplyEmirate ?? postedSupplyEmirate(context.sqlite, "sales_invoice", invoice.id);
    if (supplyEmirate) data = { ...data, supplyEmirate };
  }
  // What the edit of a posted note changes in the books, and whether it may.
  const edit = posted ? editOf(context.sqlite, existingNote, { ...data, taxDate, supplyEmirate: data.supplyEmirate || null, totalMinor: amounts.totalMinor }, lines) : null;
  const figuresPosted = !edit || edit.change === "figures";
  if (edit && !figuresPosted) keepLineIds(lines, edit.before, edit.after);
  // The note first settles what is still open on the invoice; any excess (e.g.
  // the invoice is already paid) stays on the note as unallocated customer
  // credit. What of that is used elsewhere or refunded stays used.
  const used = edit?.used ?? { amountMinor: 0, baseMinor: 0 };
  const available = remainingInvoiceBalance(context.sqlite, invoice.id, noteId);
  const appliedMinor = Math.min(amounts.totalMinor - used.amountMinor, available);
  const excessMinor = amounts.totalMinor - appliedMinor - used.amountMinor;
  const base = convertDocumentLinesToBase(lines, rate);
  const appliedCarryingMinor = appliedMinor > 0
    ? proportionalCarryingRelease(appliedMinor, available, remainingBaseCarrying(context.sqlite, invoice.id, noteId))
    : 0;
  const excessBaseMinor = excessMinor > 0
    ? convertToBase(excessMinor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase)
    : 0;
  const baseCarryingAmountReleased = figuresPosted ? appliedCarryingMinor + used.baseMinor + excessBaseMinor : existingNote!.baseTotalMinor;
  const now = new Date().toISOString();
  const id = noteId ?? randomUUID();
  const customer = context.sqlite.prepare("SELECT name FROM customers WHERE id = ?").get(data.customerId) as { name: string };

  const { legalName: sellerLegalName, trn: sellerTrn, address: sellerAddress } = sellerSnapshot(context.sqlite, getBusinessProfile(businessId, userId), taxDate);
  const buyer = noteId ? buyerOnSave(context.sqlite, "sales_credit_note", noteId, data.customerId) : { ...customerSnapshot(context.sqlite, data.customerId), changed: false };
  const { legalName: customerLegalName, trn: customerTrn, address: customerAddress } = buyer;

  context.sqlite.transaction(() => {
    // A posted note from before this was asked keeps its silence; whatever is posted from now on says why.
    if (intent === "post" && !data.einvoiceReasonCode && (existingNote?.documentStatus !== "posted" || existingNote.eInvoiceReasonCode)) throw new FieldInputError("einvoiceReasonCode", CHOOSE_A_REASON);
    const oldLineIds = noteId ? (context.sqlite.prepare("SELECT id FROM sales_credit_note_lines WHERE credit_note_id = ?").all(noteId) as { id: string }[]).map((row) => row.id) : [];
    if (intent === "post" && existingNote?.documentStatus !== "posted") assertMayPostAlone(businessId, userId, SALES_NOTES.approval, base.baseTotalMinor, context.sqlite);
    addCustomerToProjects(context.sqlite, businessId, userId, data.customerId, [data.projectId, ...data.lines.map((line) => line.projectId)], { module: "sales", id: noteId });
    let number: string; let shouldPost = intent === "post"; let replace = false;
    if (noteId) {
      const current = context.db.select().from(salesCreditNotes).where(eq(salesCreditNotes.id, noteId)).get();
      if (!current) throw new Error("Credit note not found.");
      if (current.documentStatus === "void") throw new Error("A cancelled credit note cannot be edited.");
      assertUnchanged(context.sqlite, "sales_credit_notes", noteId, data.version, "credit note");
      keepVersion(context.sqlite, { type: "sales_credit_note", id: noteId, action: "edited", userId });
      assertSourceMutable(context.sqlite, "sales_credit_note", noteId, "fiscal", { businessId, userId });
      if (edit?.change === "figures") assertVatSourceUnlocked(context.sqlite, "sales_credit_note", noteId, current.taxDate);
      if (current.documentStatus === "posted" && current.date !== data.date) assertNotAfterVoidedRefund(context.sqlite, "customer", "note", noteId, data.date);
      number = current.creditNoteNumber; shouldPost = current.documentStatus === "posted" || intent === "post"; replace = current.documentStatus === "posted";
      context.sqlite.prepare(`
        UPDATE sales_credit_notes
        SET customer_id = ?, project_id = ?, source_invoice_id = ?, date = ?, tax_date = ?, supply_emirate = ?, reference = ?, reason = ?,
            subtotal_minor = ?, tax_minor = ?, total_minor = ?, currency_code = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
            base_subtotal_minor = ?, base_tax_minor = ?, base_total_minor = ?,
            amounts_include_tax = ?, notes = ?, terms = ?,
            seller_legal_name = CASE WHEN document_status = 'posted' AND seller_legal_name IS NOT NULL THEN seller_legal_name ELSE ? END,
            seller_trn = CASE WHEN document_status = 'posted' AND seller_trn IS NOT NULL THEN seller_trn ELSE ? END,
            seller_address = CASE WHEN document_status = 'posted' AND seller_address IS NOT NULL THEN seller_address ELSE ? END,
            customer_legal_name = ?, customer_trn = ?, customer_address = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        data.customerId, data.projectId || null, data.sourceInvoiceId, data.date, taxDate, data.supplyEmirate || null, data.reference || null, data.reason || null,
        amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
        base.baseSubtotalMinor, base.baseTaxMinor, baseCarryingAmountReleased,
        data.amountsIncludeTax ? 1 : 0, data.notes || null, data.terms || null,
        sellerLegalName || null, sellerTrn || null, sellerAddress || null,
        customerLegalName || null, customerTrn || null, customerAddress || null,
        now, noteId
      );
      // Whoever needs approval to post it can change its wording and dates, not its customer, amounts or lines.
      if (edit?.linesChanged) assertMayPostAlone(businessId, userId, SALES_NOTES.approval, Math.max(base.baseTotalMinor, noteBaseTotal(context.sqlite, current, edit.before)), context.sqlite, "credit note");
      context.sqlite.prepare("DELETE FROM sales_credit_note_lines WHERE credit_note_id = ?").run(noteId);
      context.sqlite.prepare("UPDATE sales_credit_notes SET calculation_version = ? WHERE id = ?").run(calculationVersion, noteId);
      if ("einvoiceReasonCode" in input) {
        context.sqlite.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = ? WHERE id = ?").run(data.einvoiceReasonCode || null, noteId);
      }
    } else {
      // D1: a credit note takes its fiscal number only when posted.
      assertDocumentCapacity(businessId, context.sqlite, "sales_credit_notes");
      number = allocateNumber(context.sqlite, shouldPost ? "creditNote" : "creditNoteDraft");
      context.sqlite.prepare(`
        INSERT INTO sales_credit_notes (
          id, credit_note_number, customer_id, project_id, source_invoice_id, date,
          tax_date, supply_emirate, reference, reason, document_status, subtotal_minor, tax_minor,
          total_minor, currency_code, exchange_rate_to_base, exchange_rate_date,
          exchange_rate_source, base_subtotal_minor, base_tax_minor, base_total_minor,
          amounts_include_tax, notes, terms,
          seller_legal_name, seller_trn, seller_address,
          customer_legal_name, customer_trn, customer_address,
          created_by, created_at, updated_at, posted_at, voided_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft',
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, NULL, NULL
        )
      `).run(
        id, number, data.customerId, data.projectId || null, data.sourceInvoiceId, data.date,
        taxDate, data.supplyEmirate || null, data.reference || null, data.reason || null,
        amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, rate.currencyCode,
        rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
        base.baseSubtotalMinor, base.baseTaxMinor, baseCarryingAmountReleased,
        data.amountsIncludeTax ? 1 : 0, data.notes || null, data.terms || null,
        sellerLegalName || null, sellerTrn || null, sellerAddress || null,
        customerLegalName || null, customerTrn || null, customerAddress || null,
        userId, now, now
      );
      context.sqlite.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = ?, draft_number = ?, calculation_version = ? WHERE id = ?").run(data.einvoiceReasonCode || null, shouldPost ? null : number, calculationVersion, id);
    }
    saveDocumentDiscountHeader(context.sqlite, "sales_credit_notes", id, documentDiscountOf(data), lines, Boolean(data.amountsIncludeTax));
    saveDocumentSections(context.sqlite, "sales_credit_notes", id, data);
    insertLines(context.db, id, lines);
    saveLineCustomFieldValuesInTransaction(context.sqlite, "sales_credit_note_line", lines.map((line) => ({ lineId: line.id, customFields: line.customFields })), oldLineIds);
    saveDocumentExtrasInTransaction(
      context.sqlite,
      { documentType: "sales-credit-note", documentId: id, customFieldEntity: "sales_credit_note", sources: [{ documentType: "sales-invoice", documentId: data.sourceInvoiceId }] },
      data,
    );
    if (shouldPost) assertMutationPermission(businessId, userId, "sales", "post");
    if (shouldPost && !replace && noteId) {
      const stored = context.sqlite.prepare("SELECT credit_note_number, draft_number FROM sales_credit_notes WHERE id = ?").get(noteId) as { credit_note_number: string; draft_number: string | null };
      if (hasDraftReference({ draftNumber: stored.draft_number, number: stored.credit_note_number })) {
        number = allocateNumber(context.sqlite, "creditNote");
        context.sqlite.prepare("UPDATE sales_credit_notes SET credit_note_number = ? WHERE id = ?").run(number, noteId);
      }
    }
    if (shouldPost) {
      if (edit?.change !== "none") assertDateNotLocked(context.sqlite, data.date, "Sales credit note");
      if (figuresPosted) assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
      const postingLines = lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) }));
      if (replace && edit?.change !== "none") {
        takeBackPosting(context.sqlite, {
          sourceType: "sales_credit_note",
          documentId: id,
          documentLabel: "Sales Credit Note",
          documentNumber: number,
        });
      }
      if (edit?.change !== "none") {
        postCreditNote(context.sqlite, { id, creditNoteNumber: number, customerId: data.customerId, date: data.date, totalMinor: amounts.totalMinor, rate, baseCarryingAmountReleased }, postingLines, false);
      }
      if (figuresPosted) {
        replaceTaxEntries(context.sqlite, {
          sourceType: "sales_credit_note", sourceId: id, sourceNumber: number,
          partyName: customer.name, taxDate, direction: "sales",
          supplyEmirate: data.supplyEmirate || null, sign: -1, rate,
        }, postingLines);
        keepSupplyEmirate(context.sqlite, "sales_credit_note", id);
        if (replace) undoSourceNoteFx(context.sqlite, "customer", id, number);
        if (appliedMinor > 0) {
          context.sqlite.prepare(`INSERT INTO sales_credit_note_allocations (id, credit_note_id, sales_invoice_id, amount_minor, foreign_amount_allocated, base_carrying_amount_released, settlement_base_amount, realized_fx_amount) VALUES (?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT(credit_note_id, sales_invoice_id) DO UPDATE SET amount_minor = excluded.amount_minor, foreign_amount_allocated = excluded.foreign_amount_allocated, base_carrying_amount_released = excluded.base_carrying_amount_released, settlement_base_amount = excluded.settlement_base_amount, realized_fx_amount = 0`).run(randomUUID(), id, data.sourceInvoiceId, appliedMinor, appliedMinor, appliedCarryingMinor, appliedCarryingMinor);
        } else {
          context.sqlite.prepare("DELETE FROM sales_credit_note_allocations WHERE credit_note_id = ? AND sales_invoice_id = ?").run(id, data.sourceInvoiceId);
        }
      } else {
        // The same figures: the VAT rows are in the return as they are, and only follow to another project; what the note settles stays.
        if (edit?.change === "coding") moveTaxEntriesToProjects(context.sqlite, "sales_credit_note", id, postingLines);
        if (!buyerIsHeld(context.sqlite, "sales_credit_note", { id, date: data.date, taxDate })) renameTaxEntryParty(context.sqlite, "sales_credit_note", id, customer.name);
      }
      context.sqlite.prepare("UPDATE sales_credit_notes SET document_status = 'posted', posted_at = COALESCE(posted_at, ?) WHERE id = ?").run(now, id);
      recordEInvoiceAtPosting(context.sqlite, { businessId, userId, sourceType: "sales_credit_note", sourceId: id, reason: replace ? "amended" : "posted" });
      if (replace && figuresPosted) assertNoteNotNeeded(context.sqlite, SALES_NOTES, data.sourceInvoiceId);
      // Made smaller, it leaves the invoice open for what another of its notes has left.
      if (replace && figuresPosted) coverWithSourceNotes(businessId, userId, context.sqlite, receiptConfig, [data.sourceInvoiceId]);
      if (figuresPosted) takeBackClosedRests(businessId, userId, context.sqlite, receiptConfig, data.sourceInvoiceId);
      // An invoice credited in full no longer counts towards its order.
      syncSalesOrderOfInvoice(context.sqlite, data.sourceInvoiceId);
    }

    if (buyer.changed) logBuyerDetails(context.sqlite, businessId, { userId }, "sales_credit_note", id, number);
    recordActivity(businessId, {
      userId,
      action: shouldPost && !posted ? "posted" : (noteId ? "updated" : "created"),
      entityType: "sales_credit_note",
      entityId: id,
      entityNumber: number,
      summary: `${shouldPost && !posted ? "Issued" : (noteId ? "Updated" : "Created")} sales credit note ${number}`,
      details: { creditNoteNumber: number, totalMinor: amounts.totalMinor, currency: rate.currencyCode, customerId: data.customerId, sourceInvoiceId: data.sourceInvoiceId, ...(shouldPost ? { appliedToInvoiceMinor: appliedMinor, unallocatedCreditMinor: excessMinor } : {}) },
      sqlite: context.sqlite,
    });
  }).immediate();
  return id;
}

/** A stored credit note as save input, dated as given (duplicate: today; post: its own dates). */
function creditNoteInputOf(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], record: NonNullable<ReturnType<typeof getCreditNote>>, dates: { date: string; taxDate: string }) {
  const { note, lines } = record;
  const rate = storedRateSnapshot(sqlite, note);
  const lineCustomFields = customFieldValuesForEntitiesInDb(sqlite, "sales_credit_note_line", lines.map((line) => line.id));
  const input = {
    currencyCode: rate.currencyCode,
    exchangeRateToBase: rate.exchangeRateToBase,
    exchangeRateDate: rate.currencyCode === rate.baseCurrencyCode ? dates.date : rate.exchangeRateDate,
    exchangeRateSource: rate.exchangeRateSource,
    customerId: note.customerId,
    projectId: note.projectId ?? "",
    sourceInvoiceId: note.sourceInvoiceId,
    amountsIncludeTax: Boolean(note.amountsIncludeTax),
    ...documentDiscountInputOf(note),
    ...documentSectionsInputOf(note),
    date: dates.date,
    taxDate: dates.taxDate,
    supplyEmirate: note.supplyEmirate ?? "",
    reference: note.reference ?? "",
    reason: note.reason ?? "",
    einvoiceReasonCode: (note.eInvoiceReasonCode ?? "") as any,
    notes: note.notes ?? "",
    terms: note.terms ?? "",
    lines: lines.map((line) => ({
      itemId: line.itemId ?? "",
      description: line.description,
      ...formattedDescription(line),
      quantity: quantityMicrosToInput(line.quantityMicros),
      unitPrice: minorToCurrencyInput(line.unitPriceMinor, rate.currencyMinorUnit),
      discountType: ((line as any).discountType as any) || "none",
      discountValue: String((line as any).discountValue ?? "0"),
      salesAccountId: line.salesAccountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId ?? "",
      customFields: lineCustomFields.get(line.id) ?? {},
    })),
  };
  return input as CreditNoteInput;
}

/** Posts a draft credit note as it was saved (from its page). */
export function postDraftCreditNote(businessId: string, userId: string, noteId: string) {
  assertMutationPermission(businessId, userId, "sales", "post");
  const record = getCreditNote(businessId, userId, noteId);
  if (!record) throw new Error("Credit note not found.");
  if (record.note.documentStatus !== "draft") throw new Error("Only a draft credit note can be posted.");
  const input = creditNoteInputOf(getBusinessDb(businessId, userId).sqlite, record, { date: record.note.date, taxDate: record.note.taxDate ?? record.note.date });
  return saveCreditNote(businessId, userId, input, "post", noteId, { asSaved: true });
}

export function deleteCreditNote(businessId: string, userId: string, noteId: string) {
  assertDeleteDraftPermission(businessId, userId, "sales", noteId);
  const context = getBusinessDb(businessId, userId); const note = context.db.select().from(salesCreditNotes).where(eq(salesCreditNotes.id, noteId)).get();
  if (!note) throw new Error("Credit note not found."); if (note.documentStatus !== "draft") throw new Error("Only draft credit notes can be deleted.");
  assertSourceMutable(context.sqlite, "sales_credit_note", noteId, "delete", { businessId, userId });
  // The draft's attachments go with it (files removed once the delete has committed).
  const filesToRemove = context.sqlite.transaction(() => {
    const files = detachDocumentAttachmentsInTransaction(context.sqlite, "sales_credit_note", noteId);
    context.db.delete(salesCreditNotes).where(eq(salesCreditNotes.id, noteId)).run();
    return files;
  }).immediate();
  removeStoredFiles(context.paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: "sales_credit_note",
    entityId: noteId,
    entityNumber: note.creditNoteNumber,
    summary: `Deleted draft sales credit note ${note.creditNoteNumber}`,
    sqlite: context.sqlite,
  });
}

/** `day`: when it leaves the books (void-day-service.ts). */
export function voidCreditNote(businessId: string, userId: string, noteId: string, options: { day?: string } = {}) {
  assertMutationPermission(businessId, userId, "sales", "delete");
  const context = getBusinessDb(businessId, userId); const note = context.db.select().from(salesCreditNotes).where(eq(salesCreditNotes.id, noteId)).get();
  if (!note) throw new Error("Credit note not found."); if (note.documentStatus !== "posted") throw new Error("Only posted credit notes can be cancelled.");
  const lock = noteVoidLock(context.sqlite, SALES_NOTES, editedNote(note));
  if (lock) throw new LinkedError(lock.text, lock.links ?? []);
  const now = new Date().toISOString();
  context.sqlite.transaction(() => {
    assertSourceMutable(context.sqlite, "sales_credit_note", noteId, "void", { businessId, userId });
    const source = { type: "sales_credit_note", id: noteId, date: note.date, taxDate: note.taxDate };
    const day = chosenVoidDay(context.sqlite, source, options.day);
    keepVersion(context.sqlite, { type: "sales_credit_note", id: noteId, action: "voided" });
    takeOutOfBooks(context.sqlite, source, day);
    takeOutSourceNoteFx(context.sqlite, "customer", noteId, day);
    context.sqlite.prepare("UPDATE sales_credit_notes SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, noteId);
    assertNoteNotNeeded(context.sqlite, SALES_NOTES, note.sourceInvoiceId);
    recordSourceVoided(context.sqlite, { businessId, userId, sourceType: "sales_credit_note", sourceId: noteId });
    coverWithSourceNotes(businessId, userId, context.sqlite, receiptConfig, [note.sourceInvoiceId]);
    syncSalesOrderOfInvoice(context.sqlite, note.sourceInvoiceId);

    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "sales_credit_note",
      entityId: noteId,
      entityNumber: note.creditNoteNumber,
      summary: `Cancelled sales credit note ${note.creditNoteNumber}${onDayText(day)}`,
      details: { creditNoteNumber: note.creditNoteNumber, totalMinor: note.totalMinor, customerId: note.customerId },
      sqlite: context.sqlite,
    });
    // The invoice's own history shows its credit is gone (it may be open again).
    const invoiceNumber = (context.sqlite.prepare("SELECT invoice_number AS number FROM sales_invoices WHERE id = ?").get(note.sourceInvoiceId) as { number: string } | undefined)?.number;
    if (invoiceNumber) {
      recordActivity(businessId, {
        userId,
        action: "updated",
        entityType: "sales_invoice",
        entityId: note.sourceInvoiceId,
        entityNumber: invoiceNumber,
        summary: `Credit note ${note.creditNoteNumber} on sales invoice ${invoiceNumber} cancelled`,
        details: { creditNoteId: noteId, creditNoteNumber: note.creditNoteNumber },
        sqlite: context.sqlite,
      });
    }
  }).immediate();
}

/**
 * Cancels a posted invoice by issuing and posting a credit note for everything
 * that earlier notes left of it, with the
 * PINT AE reason DL8.61.1.A ("the supply was cancelled"). This is the correction
 * path for invoices that may not be voided once reported as e-invoices.
 * Returns the new credit note id.
 */
export function cancelInvoiceWithCreditNote(businessId: string, userId: string, invoiceId: string, options: { reason?: string; /** Today when left out. */ day?: string } = {}) {
  assertMutationPermission(businessId, userId, "sales", "post");
  const context = getBusinessDb(businessId, userId);
  return context.sqlite.transaction(() => {
    const invoice = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId)).get();
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.documentStatus !== "posted") throw new Error("Only posted invoices can be cancelled with a credit note.");
    const left = creditableInvoiceAmount(context.sqlite, invoiceId);
    if (left <= 0) throw new Error(`${invoice.invoiceNumber} is credited in full already.`);
    const start = noteStart(context.sqlite, SALES_NOTES, invoiceId);
    if (!start.complete) throw new Error(restUnclear("credit note"));
    const today = options.day ?? getBusinessTodayIso();
    const noteId = saveCreditNote(businessId, userId, {
      currencyCode: invoice.currencyCode,
      exchangeRateToBase: invoice.exchangeRateToBase,
      exchangeRateDate: invoice.exchangeRateDate,
      exchangeRateSource: invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
      customerId: invoice.customerId,
      projectId: invoice.projectId ?? "",
      sourceInvoiceId: invoiceId,
      amountsIncludeTax: start.amountsIncludeTax,
      documentDiscountType: start.documentDiscountType,
      documentDiscountValue: start.documentDiscountValue,
      // Never before the invoice it takes back.
      date: invoice.invoiceDate > today ? invoice.invoiceDate : today,
      taxDate: invoice.taxDate > today ? invoice.taxDate : today,
      supplyEmirate: invoice.supplyEmirate ?? "",
      // The customer's own PO number, as on the invoice (the e-invoice sends it as the buyer's order reference); the invoice itself is linked.
      reference: invoice.reference ?? "",
      reason: `Cancellation of invoice ${invoice.invoiceNumber}${options.reason?.trim() ? `: ${options.reason.trim()}` : ""}`,
      einvoiceReasonCode: "DL8.61.1.A",
      lines: carryLineFields(businessId, userId, "sales_credit_note_line", start.lines).map(({ accountId, ...line }) => ({ ...line, salesAccountId: accountId })),
    }, "post");
    carryHeaderFields(businessId, userId, { documentType: "sales-credit-note", documentId: noteId }, [{ documentType: "sales-invoice", documentId: invoiceId }]);
    if (creditableInvoiceAmount(context.sqlite, invoiceId) !== 0) throw new Error("A tax code on this invoice has changed since it was posted, so a credit note would not match it. Create a credit note and check its amounts.");
    // The invoice's own history says it was cancelled (the credit note logs its issue on itself).
    const noteNumber = (context.sqlite.prepare("SELECT credit_note_number AS number FROM sales_credit_notes WHERE id = ?").get(noteId) as { number: string } | undefined)?.number ?? "";
    recordActivity(businessId, {
      userId,
      action: "updated",
      entityType: "sales_invoice",
      entityId: invoiceId,
      entityNumber: invoice.invoiceNumber,
      summary: `Cancelled sales invoice ${invoice.invoiceNumber} with credit note ${noteNumber}${options.reason?.trim() ? `: ${options.reason.trim()}` : ""}`,
      details: { creditNoteId: noteId, creditNoteNumber: noteNumber },
    });
    return noteId;
  }).immediate();
}
