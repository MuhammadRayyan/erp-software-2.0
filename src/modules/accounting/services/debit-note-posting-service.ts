import { keepVersion } from "@/modules/history/history-service";
import type Database from "better-sqlite3";
import { addMinor } from "../calculations/money";
import { addAmount, addProjectAmount, keptAccountIds, ProjectAmount } from "./posting-helpers";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import { storedRateSnapshot, type RateSnapshot } from "@/modules/currency/validation";
import { debitedGoodsOfBill, type DebitedGoods } from "@/modules/debit-notes/debited-goods";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { proportionalValueMinor } from "@/modules/inventory/inventory-valuation";
import { effectiveProjectId } from "@/modules/projects/project-validation";
import { assertDateNotLocked, isDateLocked } from "./financial-lock-service";
import { takeBackPosting } from "./posting-amendment-service";
import { postTransaction, type JournalLineInput } from "./posting-service";

type PostedDebitNote = {
  id: string; debitNoteNumber: string; supplierId: string; date: string; totalMinor: number; rate: RateSnapshot;
  /** What AP releases (the bill's remaining carrying for the settled part, plus any excess); defaults to the note's base total. */
  baseCarryingAmountReleased?: number;
};
type PostedDebitNoteLine = { id?: string; expenseAccountId: string; taxCodeId: string; projectId?: string | null; itemId?: string | null; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number; /** It was on the bill or the posted note already, so what it uses may be inactive since. */ kept?: boolean };

function buildJournalForDebitNote(sqlite: Database.Database, note: PostedDebitNote, noteLines: PostedDebitNoteLine[], goods: ReadonlyMap<string, DebitedGoods>) {
  const convertedLines = convertDocumentLinesToBase(noteLines, note.rate).lines;
  const settings = sqlite.prepare(`SELECT accounts_payable_account_id, input_vat_account_id, vat_output_account_id, realized_fx_gain_account_id, realized_fx_loss_account_id, inventory_adjustment_account_id FROM business_accounting_settings WHERE id = 'default'`).get() as { accounts_payable_account_id: string; input_vat_account_id: string; vat_output_account_id: string | null; realized_fx_gain_account_id: string | null; realized_fx_loss_account_id: string | null; inventory_adjustment_account_id: string | null } | undefined;
  if (!settings?.accounts_payable_account_id) throw new Error("Accounts payable account is not configured.");
  if (!settings.input_vat_account_id) throw new Error("Input VAT account is not configured.");
  const taxRows = sqlite.prepare("SELECT id, vat_category, is_recoverable, sales_tax_account_id, purchase_tax_account_id FROM tax_codes").all() as { id: string; vat_category: string | null; is_recoverable: number; sales_tax_account_id: string | null; purchase_tax_account_id: string | null }[];
  const taxById = new Map(taxRows.map((row) => [row.id, row]));
  const expenseCredits = new Map<string, ProjectAmount>();
  const taxCredits = new Map<string, number>();
  const taxDebits = new Map<string, number>(); // For reverse-charge
  const importDebits = new Map<string, number>(); // Self-assessed Import VAT reversed
  for (const line of convertedLines) {
    if (!line.expenseAccountId) throw new Error("Debit note line has no expense account.");
    const taxCode = taxById.get(line.taxCodeId);
    const nonRecoverableTax = taxCode?.is_recoverable ? 0 : line.baseTaxAmountMinor;
    const amountMinor = line.baseNetAmountMinor + nonRecoverableTax;
    const projectId = line.projectId ?? null;
    const item = goods.get(line.id ?? "");
    if (item?.lowered) addProjectAmount(expenseCredits, item.costAccountId, projectId, amountMinor);
    else {
      // What never came into stock leaves the inventory account as the bill put it there (without a project); another price is a cost of sales.
      const neverMinor = item?.neverMicros ? proportionalValueMinor(amountMinor, item.neverMicros, item.quantityMicros) : 0;
      if (item?.neverMicros) {
        addProjectAmount(expenseCredits, item.inventoryAccountId, null, item.neverMinor);
        addProjectAmount(expenseCredits, item.costAccountId, projectId, neverMinor - item.neverMinor);
      }
      // Goods wait on the account of stock adjustments without a project; what the bill had as a cost comes off its project.
      addProjectAmount(expenseCredits, line.expenseAccountId, line.itemId && line.expenseAccountId === settings.inventory_adjustment_account_id ? null : projectId, amountMinor - neverMinor);
    }
    if (line.baseTaxAmountMinor > 0) {
      if (taxCode?.is_recoverable) {
        const accountId = taxCode.purchase_tax_account_id ?? settings.input_vat_account_id;
        if (!accountId) throw new Error("Input VAT account is not configured.");
        addAmount(taxCredits, accountId, line.baseTaxAmountMinor);
      }
      if (taxCode?.vat_category === "reverse_charge") {
        if (!taxCode.sales_tax_account_id) throw new Error("Output VAT account is not configured for Reverse Charge.");
        addAmount(taxDebits, taxCode.sales_tax_account_id, line.baseTaxAmountMinor);
      }
      if (taxCode?.vat_category === "import") {
        const outputAccountId = taxCode.sales_tax_account_id ?? settings.vat_output_account_id;
        if (!outputAccountId) throw new Error("Output VAT account is not configured for Import VAT.");
        addAmount(importDebits, outputAccountId, line.baseTaxAmountMinor);
      }
    }
  }
  const lines: JournalLineInput[] = [];
  const apDebit = note.baseCarryingAmountReleased ?? convertedLines.reduce((sum, line) => sum + line.baseGrossAmountMinor, 0);
  lines.push({ accountId: settings.accounts_payable_account_id, description: `Debit Note ${note.debitNoteNumber}`, debitMinor: apDebit, supplierId: note.supplierId, reference: note.debitNoteNumber });
  
  for (const { accountId, projectId, amountMinor } of expenseCredits.values()) if (amountMinor) lines.push({ accountId, description: `Refund/Return for ${note.debitNoteNumber}`, ...(amountMinor > 0 ? { creditMinor: amountMinor } : { debitMinor: -amountMinor }), supplierId: note.supplierId, projectId, reference: note.debitNoteNumber });
  for (const [accountId, creditMinor] of taxCredits) if (creditMinor > 0) lines.push({ accountId, description: `Input VAT Reversed for ${note.debitNoteNumber}`, creditMinor, supplierId: note.supplierId, reference: note.debitNoteNumber });
  for (const [accountId, debitMinor] of taxDebits) if (debitMinor > 0) lines.push({ accountId, description: `Reverse-Charge Output VAT Reversed for ${note.debitNoteNumber}`, debitMinor, supplierId: note.supplierId, reference: note.debitNoteNumber });
  for (const [accountId, debitMinor] of importDebits) if (debitMinor > 0) lines.push({ accountId, description: `Import VAT Reversed for ${note.debitNoteNumber}`, debitMinor, supplierId: note.supplierId, reference: note.debitNoteNumber });

  // Cost and VAT reverse at the bill's rate while AP releases what the bill still
  // carries; any difference is foreign exchange, not cost: book it to realized FX.
  const debits = lines.reduce((sum, line) => sum + (line.debitMinor ?? 0), 0);
  const credits = lines.reduce((sum, line) => sum + (line.creditMinor ?? 0), 0);
  const adjustment = credits - debits;
  if (adjustment !== 0) {
    if (!settings.realized_fx_gain_account_id || !settings.realized_fx_loss_account_id) {
      throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
    }
    lines.push(adjustment > 0
      ? { accountId: settings.realized_fx_loss_account_id, description: `FX difference on ${note.debitNoteNumber}`, debitMinor: adjustment, supplierId: note.supplierId, reference: note.debitNoteNumber }
      : { accountId: settings.realized_fx_gain_account_id, description: `FX difference on ${note.debitNoteNumber}`, creditMinor: -adjustment, supplierId: note.supplierId, reference: note.debitNoteNumber });
  }
  return lines;
}

/** The note's goods by line: which of them are not to be taken out of stock (`debitedGoodsOfBill`). */
function goodsOfNote(sqlite: Database.Database, noteId: string): Map<string, DebitedGoods> {
  const billId = sqlite.prepare("SELECT purchase_invoice_id FROM debit_notes WHERE id = ?").pluck().get(noteId) as string | null;
  return new Map(billId ? debitedGoodsOfBill(sqlite, billId).filter((goods) => goods.noteId === noteId).map((goods) => [goods.lineId, goods]) : []);
}

/** Call once the note and its lines are stored as posted. */
export function postDebitNote(sqlite: Database.Database, note: PostedDebitNote, noteLines: PostedDebitNoteLine[], replace = false) {
  const lineTotal = addMinor(noteLines.map((line) => line.grossAmountMinor));
  if (lineTotal !== note.totalMinor) throw new Error("Debit note total does not match its lines.");
  const goods = goodsOfNote(sqlite, note.id);
  return postTransaction(sqlite, {
    sourceType: "debit_note", sourceId: note.id, date: note.date, description: `Debit Note ${note.debitNoteNumber}`, lines: buildJournalForDebitNote(sqlite, note, noteLines, goods),
    keptAccountIds: [...keptAccountIds(sqlite, noteLines.map((line) => ({ ...line, accountId: line.expenseAccountId }))), ...[...goods.values()].flatMap((item) => [item.inventoryAccountId, item.costAccountId])], replace,
  });
}

type StoredNote = { id: string; number: string; supplierId: string; projectId: string | null; date: string; taxDate: string; totalMinor: number; baseTotalMinor: number } & Parameters<typeof storedRateSnapshot>[1];

/** The stored note as it is posted, and whether its live entry still has its goods on the right accounts. */
function postingOfNote(sqlite: Database.Database, noteId: string) {
  const row = sqlite.prepare(`SELECT id, debit_note_number AS number, supplier_id AS supplierId, project_id AS projectId, debit_note_date AS date, tax_date AS taxDate, total_minor AS totalMinor, base_total_minor AS baseTotalMinor,
      currency_code AS currencyCode, exchange_rate_to_base AS exchangeRateToBase, exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource FROM debit_notes WHERE id = ?`).get(noteId) as StoredNote;
  const lines = (sqlite.prepare(`SELECT id, expense_account_id AS expenseAccountId, tax_code_id AS taxCodeId, project_id AS projectId, item_id AS itemId, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor, gross_amount_minor AS grossAmountMinor
    FROM debit_note_lines WHERE debit_note_id = ? ORDER BY position`).all(noteId) as (PostedDebitNoteLine & { projectId: string | null })[]).map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, row.projectId), kept: true }));
  const note: PostedDebitNote = { id: row.id, debitNoteNumber: row.number, supplierId: row.supplierId, date: row.date, totalMinor: row.totalMinor, rate: storedRateSnapshot(sqlite, row), baseCarryingAmountReleased: row.baseTotalMinor };
  const goods = goodsOfNote(sqlite, noteId);
  // Also when nothing is on the inventory account any more: the bill has the goods as a cost now.
  const accounts = new Set((sqlite.prepare("SELECT inventory_asset_account_id, cost_of_sales_account_id FROM inventory_items WHERE id IN (SELECT item_id FROM debit_note_lines WHERE debit_note_id = ?)").raw().all(noteId) as string[][]).flat());
  const live = sqlite.prepare("SELECT jl.account_id AS accountId, jl.debit_minor AS debitMinor, jl.credit_minor AS creditMinor FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id WHERE je.source_type = 'debit_note' AND je.source_id = ?").all(noteId) as JournalLineInput[];
  const on = (journal: readonly JournalLineInput[], accountId: string) => journal.reduce((total, line) => total + (line.accountId === accountId ? (line.debitMinor ?? 0) - (line.creditMinor ?? 0) : 0), 0);
  const wanted = accounts.size ? buildJournalForDebitNote(sqlite, note, lines, goods) : [];
  return { note, lines, taxDate: row.taxDate, settled: [...accounts].every((accountId) => on(live, accountId) === on(wanted, accountId)) };
}

/** Its entry has the goods where the bill, its receipts and its notes put them now (not so in a closed period: there it stays). */
export const goodsAreSettled = (sqlite: Database.Database, noteId: string) => postingOfNote(sqlite, noteId).settled;

/**
 * Posts the debit notes of a bill again whose goods stand elsewhere now, after
 * the bill, one of its goods receipts or another of its notes changed. VAT and
 * settlement stay. The notes of the other bills of the same order (`orderIds`) too, whose share
 * in the order's receipts changed with it, and those of the bills with the items (`itemIds`) of a receipt that is on no bill; of those, one in a closed period
 * stays as it is. Call inside the transaction, last.
 */
export function settleDebitedGoods(sqlite: Database.Database, actor: { businessId: string; userId: string }, changed: { billIds?: readonly (string | null | undefined)[]; orderIds?: readonly (string | null | undefined)[]; itemIds?: readonly string[] }) {
  const [billIds, orderIds] = [changed.billIds, changed.orderIds].map((ids) => (ids ?? []).filter((id): id is string => Boolean(id)));
  const notes = sqlite.prepare(`SELECT n.id, n.purchase_invoice_id AS billId FROM debit_notes n INNER JOIN purchase_invoices pi ON pi.id = n.purchase_invoice_id
    WHERE n.document_status = 'posted' AND pi.document_status = 'posted' AND (pi.id IN (SELECT value FROM json_each(@bills)) OR pi.purchase_order_id IN (SELECT value FROM json_each(@orders)) OR pi.id IN (SELECT purchase_invoice_id FROM purchase_invoice_lines WHERE item_id IN (SELECT value FROM json_each(@items))) OR pi.purchase_order_id IN (SELECT purchase_order_id FROM purchase_invoices WHERE id IN (SELECT value FROM json_each(@bills))))
      AND EXISTS (SELECT 1 FROM debit_note_lines l WHERE l.debit_note_id = n.id AND l.item_id IS NOT NULL)
    ORDER BY n.posted_at, n.rowid`).all({ bills: JSON.stringify(billIds), orders: JSON.stringify(orderIds), items: JSON.stringify(changed.itemIds ?? []) }) as { id: string; billId: string }[];
  for (const { id, billId } of notes) {
    const { note, lines, settled } = postingOfNote(sqlite, id);
    if (settled || (!billIds.includes(billId) && isDateLocked(sqlite, note.date))) continue;
    assertDateNotLocked(sqlite, note.date, `Debit note ${note.debitNoteNumber}`);
    keepVersion(sqlite, { type: "debit_note", id, action: "edited", userId: actor.userId, reason: "What was received of its goods changed" });
    takeBackPosting(sqlite, { sourceType: "debit_note", documentId: id, documentLabel: "Debit Note", documentNumber: note.debitNoteNumber });
    postDebitNote(sqlite, note, lines);
    recordActivity(actor.businessId, { userId: actor.userId, action: "updated", entityType: "debit_note", entityId: id, entityNumber: note.debitNoteNumber, summary: `Posted debit note ${note.debitNoteNumber} again: what was received of its goods changed`, sqlite });
  }
}
