import { assertUnchanged } from "@/modules/shared/record-version";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { randomUUID } from "node:crypto";
import { addDaysIso, isDateOnly } from "@/core/dates";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { postTransaction, reverseTransaction } from "@/modules/accounting/services/posting-service";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { pdcInputSchema, type ChequeType, type PdcDirection, type PdcInput, type PdcStatus } from "./pdc-input";
import { formatDate as formatIsoDate, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { createSettlement, getOpenState } from "@/modules/settlement/settlement-service";
import { receiptConfig } from "@/modules/receipts/receipt-service";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";

/**
 * Cheques registered before Nov 2026 were booked at receipt (Dr PDC
 * Receivable / Cr AR) without settling the invoice. They keep that ledger
 * treatment; newer cheques stay off-ledger until they clear.
 */
function hasLegacyPdcJournal(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], pdcId: string) {
  return Boolean(
    sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_type = 'pdc_receive' AND source_id = ?").get(pdcId),
  );
}

export interface PdcRecord {
  id: string;
  pdcNumber: string;
  chequeType: ChequeType;
  direction: PdcDirection;
  chequeNumber: string;
  chequeBankName: string | null;
  issueDate: string;
  maturityDate: string;
  customerId: string | null;
  customerName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  salesInvoiceId: string | null;
  purchaseInvoiceId: string | null;
  /** Number of the linked sales or purchase invoice. */
  invoiceNumber: string | null;
  bankAccountId: string;
  bankAccountName: string;
  currencyCode: string;
  amountMinor: number;
  status: PdcStatus;
  reference: string | null;
  notes: string | null;
  depositedAt: string | null;
  clearedAt: string | null;
  bouncedAt: string | null;
  bounceReason: string | null;
  cancelledAt: string | null;
  /** Receipt (receivable) or supplier payment (payable) created on clearing. */
  settlementId: string | null;
  settlementNumber: string | null;
  /** Booked to the ledger when received (before Nov 2026): can't be edited or deleted. */
  isLegacy: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PdcMaturitySummary {
  today: string;
  horizonDays: number;
  overdueCount: number;
  overdueReceivableMinor: number;
  overduePayableMinor: number;
  dueSoonCount: number;
  dueSoonReceivableMinor: number;
  dueSoonPayableMinor: number;
  heldReceivableMinor: number;
  heldPayableMinor: number;
  bouncedCount: number;
  upcomingCheques: PdcRecord[];
}

function resolvePdcAccounts(sqlite: ReturnType<typeof getBusinessDb>["sqlite"]) {
  const settings = sqlite
    .prepare(`
      SELECT
        accounts_receivable_account_id,
        accounts_payable_account_id,
        pdc_receivable_account_id,
        pdc_payable_account_id
      FROM business_accounting_settings
      WHERE id = 'default'
    `)
    .get() as
    | {
        accounts_receivable_account_id: string;
        accounts_payable_account_id: string;
        pdc_receivable_account_id: string | null;
        pdc_payable_account_id: string | null;
      }
    | undefined;

  if (!settings) throw new Error("Accounting settings could not be found.");

  const pdcReceivableId = settings.pdc_receivable_account_id || "acct-pdc-receivable-1120";
  const pdcPayableId = settings.pdc_payable_account_id || "acct-pdc-payable-2020";

  const hasRec = sqlite
    .prepare("SELECT id FROM accounts WHERE id = ? AND is_active = 1")
    .get(pdcReceivableId);
  const hasPay = sqlite
    .prepare("SELECT id FROM accounts WHERE id = ? AND is_active = 1")
    .get(pdcPayableId);

  if (!hasRec || !hasPay) {
    throw new Error("The cheque clearing accounts are missing or inactive in the chart of accounts.");
  }

  return {
    arAccountId: settings.accounts_receivable_account_id,
    apAccountId: settings.accounts_payable_account_id,
    pdcReceivableId,
    pdcPayableId,
  };
}

const PDC_SELECT = `
        p.*,
        c.name AS customer_name,
        s.name AS supplier_name,
        ba.name AS bank_account_name,
        COALESCE(si.invoice_number, pi.internal_number) AS invoice_number,
        COALESCE(r.receipt_number, sp.payment_number) AS settlement_number,
        EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'pdc_receive' AND je.source_id = p.id) AS is_legacy
      FROM post_dated_cheques p
      LEFT JOIN customers c ON c.id = p.customer_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN sales_invoices si ON si.id = p.sales_invoice_id
      LEFT JOIN purchase_invoices pi ON pi.id = p.purchase_invoice_id
      LEFT JOIN receipts r ON r.id = p.receipt_id
      LEFT JOIN supplier_payments sp ON sp.id = p.supplier_payment_id
      INNER JOIN bank_accounts ba ON ba.id = p.bank_account_id`;

function mapPdcRow(row: Record<string, unknown>): PdcRecord {
  return {
    id: String(row.id),
    pdcNumber: String(row.pdc_number),
    chequeType: (row.cheque_type ? String(row.cheque_type) : "post_dated") as ChequeType,
    direction: String(row.direction) as PdcDirection,
    chequeNumber: String(row.cheque_number),
    chequeBankName: row.cheque_bank_name ? String(row.cheque_bank_name) : null,
    issueDate: String(row.issue_date),
    maturityDate: String(row.maturity_date),
    customerId: row.customer_id ? String(row.customer_id) : null,
    customerName: row.customer_name ? String(row.customer_name) : null,
    supplierId: row.supplier_id ? String(row.supplier_id) : null,
    supplierName: row.supplier_name ? String(row.supplier_name) : null,
    salesInvoiceId: row.sales_invoice_id ? String(row.sales_invoice_id) : null,
    purchaseInvoiceId: row.purchase_invoice_id ? String(row.purchase_invoice_id) : null,
    invoiceNumber: row.invoice_number ? String(row.invoice_number) : null,
    bankAccountId: String(row.bank_account_id),
    bankAccountName: String(row.bank_account_name),
    currencyCode: String(row.currency_code),
    amountMinor: Number(row.amount_minor),
    status: String(row.status) as PdcStatus,
    reference: row.reference ? String(row.reference) : null,
    notes: row.notes ? String(row.notes) : null,
    depositedAt: row.deposited_at ? String(row.deposited_at) : null,
    clearedAt: row.cleared_at ? String(row.cleared_at) : null,
    bouncedAt: row.bounced_at ? String(row.bounced_at) : null,
    bounceReason: row.bounce_reason ? String(row.bounce_reason) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    settlementId: row.receipt_id ? String(row.receipt_id) : row.supplier_payment_id ? String(row.supplier_payment_id) : null,
    settlementNumber: row.settlement_number ? String(row.settlement_number) : null,
    isLegacy: Number(row.is_legacy ?? 0) === 1,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listPdcs(
  businessId: string,
  userId: string,
  filters?: { direction?: PdcDirection | "all"; status?: PdcStatus | "all" },
): PdcRecord[] {
  assertMutationPermission(businessId, userId, "banking", "view");
  const { sqlite } = getBusinessDb(businessId, userId);

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters?.direction && filters.direction !== "all") {
    clauses.push("p.direction = ?");
    params.push(filters.direction);
  }
  if (filters?.status && filters.status !== "all") {
    clauses.push("p.status = ?");
    params.push(filters.status);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = sqlite
    .prepare(`
      SELECT ${PDC_SELECT}
      ${where}
      ORDER BY
        CASE WHEN p.status IN ('held', 'deposited') THEN 0 ELSE 1 END ASC,
        p.maturity_date ASC,
        p.created_at DESC
    `)
    .all(...params) as Record<string, unknown>[];

  return rows.map(mapPdcRow);
}

export function getPdc(businessId: string, userId: string, pdcId: string): PdcRecord | null {
  assertMutationPermission(businessId, userId, "banking", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare(`
      SELECT ${PDC_SELECT}
      WHERE p.id = ?
    `)
    .get(pdcId) as Record<string, unknown> | undefined;

  return row ? mapPdcRow(row) : null;
}

export function getPdcMaturitySummary(
  businessId: string,
  userId: string,
  horizonDays = 30,
): PdcMaturitySummary {
  assertMutationPermission(businessId, userId, "banking", "view");
  const all = listPdcs(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  // Money totals are in the base currency; cheques in other currencies are counted, not summed.
  const baseCurrency = (sqlite.prepare("SELECT base_currency_code AS code FROM business_currency_settings WHERE id = 'default'").get() as { code: string } | undefined)?.code ?? "AED";
  const today = getBusinessTodayIso();
  const horizonDate = addDaysIso(getBusinessTodayIso(), horizonDays);

  let overdueCount = 0;
  let overdueReceivableMinor = 0;
  let overduePayableMinor = 0;
  let dueSoonCount = 0;
  let dueSoonReceivableMinor = 0;
  let dueSoonPayableMinor = 0;
  let heldReceivableMinor = 0;
  let heldPayableMinor = 0;
  let bouncedCount = 0;
  const upcomingCheques: PdcRecord[] = [];

  for (const pdc of all) {
    if (pdc.status === "bounced") {
      bouncedCount += 1;
      continue;
    }
    if (pdc.status !== "held" && pdc.status !== "deposited") continue;
    const amount = pdc.currencyCode === baseCurrency ? pdc.amountMinor : 0;

    if (pdc.direction === "receivable") {
      heldReceivableMinor += amount;
    } else {
      heldPayableMinor += amount;
    }

    if (pdc.maturityDate < today) {
      overdueCount += 1;
      if (pdc.direction === "receivable") overdueReceivableMinor += amount;
      else overduePayableMinor += amount;
    } else if (pdc.maturityDate <= horizonDate) {
      dueSoonCount += 1;
      if (pdc.direction === "receivable") dueSoonReceivableMinor += amount;
      else dueSoonPayableMinor += amount;
    }

    if (pdc.maturityDate <= horizonDate && upcomingCheques.length < 6) {
      upcomingCheques.push(pdc);
    }
  }

  return {
    today,
    horizonDays,
    overdueCount,
    overdueReceivableMinor,
    overduePayableMinor,
    dueSoonCount,
    dueSoonReceivableMinor,
    dueSoonPayableMinor,
    heldReceivableMinor,
    heldPayableMinor,
    bouncedCount,
    upcomingCheques,
  };
}

/**
 * Checks a cheque's input against the books: bank account, party and linked
 * invoice. `linkedNow`: the invoice it is on already, which may stay whatever
 * became of it (a corrected copy is a draft at first).
 */
function resolveChequeInput(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], input: ReturnType<typeof pdcInputSchema.parse>, linkedNow: string | null = null) {
  const bankAccount = sqlite
    .prepare("SELECT id, name, ledger_account_id, currency_code, is_active FROM bank_accounts WHERE id = ?")
    .get(input.bankAccountId) as
    | { id: string; name: string; ledger_account_id: string; currency_code: string; is_active: number }
    | undefined;
  if (!bankAccount || !bankAccount.is_active) {
    throw new Error("Selected bank account is missing or inactive.");
  }

  const currencyRow = sqlite
    .prepare("SELECT minor_unit FROM currencies WHERE code = ?")
    .get(bankAccount.currency_code) as { minor_unit: number } | undefined;
  const minorUnit = currencyRow?.minor_unit ?? 2;
  const amountMinor = parseCurrencyAmountToMinor(input.amount, minorUnit);
  if (amountMinor <= 0) throw new Error("Cheque amount must be greater than zero.");

  if (input.direction === "receivable" && input.customerId) {
    const cust = sqlite.prepare("SELECT id FROM customers WHERE id = ?").get(input.customerId);
    if (!cust) throw new Error("Selected customer does not exist.");
  }
  if (input.direction === "payable" && input.supplierId) {
    const sup = sqlite.prepare("SELECT id FROM suppliers WHERE id = ?").get(input.supplierId);
    if (!sup) throw new Error("Selected supplier does not exist.");
  }
  const linkedInvoiceId = input.direction === "receivable" ? input.salesInvoiceId : input.purchaseInvoiceId;
  if (linkedInvoiceId) {
    const table = input.direction === "receivable" ? "sales_invoices" : "purchase_invoices";
    const partyColumn = input.direction === "receivable" ? "customer_id" : "supplier_id";
    const doc = sqlite
      .prepare(`SELECT document_status, currency_code FROM ${table} WHERE id = ? AND ${partyColumn} = ?`)
      .get(linkedInvoiceId, input.direction === "receivable" ? input.customerId : input.supplierId) as
      | { document_status: string; currency_code: string }
      | undefined;
    if (!doc || (doc.document_status !== "posted" && linkedInvoiceId !== linkedNow)) throw new Error("The selected invoice is not a posted invoice of this party.");
    if (doc.currency_code !== bankAccount.currency_code) {
      throw new Error(`The invoice is in ${doc.currency_code} but the bank account is in ${bankAccount.currency_code}.`);
    }
  }
  return { bankAccount, amountMinor, linkedInvoiceId };
}

export function createPdc(businessId: string, userId: string, rawInput: PdcInput): string {
  assertMutationPermission(businessId, userId, "banking", "create");
  const input = pdcInputSchema.parse(rawInput);
  // A "post-dated" cheque dated on or before the day it was received is a current cheque.
  if (input.chequeType === "post_dated" && input.maturityDate <= input.issueDate) input.chequeType = "current";
  const { sqlite } = getBusinessDb(businessId, userId);
  const pdcId = randomUUID();
  const now = new Date().toISOString();

  sqlite.transaction(() => {
    const { bankAccount, amountMinor, linkedInvoiceId } = resolveChequeInput(sqlite, input);
    assertDocumentCapacity(businessId, sqlite, "post_dated_cheques");
    const pdcNumber = allocateNumber(sqlite, "pdc");

    sqlite
      .prepare(`
        INSERT INTO post_dated_cheques (
          id, pdc_number, cheque_type, direction, cheque_number, cheque_bank_name,
          issue_date, maturity_date, customer_id, supplier_id,
          sales_invoice_id, purchase_invoice_id, bank_account_id,
          currency_code, amount_minor, status, reference, notes,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, ?, ?, ?)
      `)
      .run(
        pdcId,
        pdcNumber,
        input.chequeType,
        input.direction,
        input.chequeNumber,
        input.direction === "receivable" ? input.chequeBankName || null : null,
        input.issueDate,
        input.maturityDate,
        input.direction === "receivable" ? input.customerId || null : null,
        input.direction === "payable" ? input.supplierId || null : null,
        input.direction === "receivable" && linkedInvoiceId ? linkedInvoiceId : null,
        input.direction === "payable" && linkedInvoiceId ? linkedInvoiceId : null,
        bankAccount.id,
        bankAccount.currency_code,
        amountMinor,
        input.reference || null,
        input.notes || null,
        userId,
        now,
        now,
      );

    // A post-dated cheque is not a payment until it clears: keep it off the
    // ledger (memo only) so the invoice stays open and AR/AP stay consistent
    // with the subledger. Clearing records a real receipt/payment.

    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdcNumber,
      action: "created",
      summary: `Registered ${input.chequeType === "current" ? "current" : "post-dated"} ${input.direction} cheque ${pdcNumber} (Cheque #${input.chequeNumber}) dated ${input.maturityDate}`,
      userId,
      sqlite,
    });
  })();

  return pdcId;
}

export function depositPdc(
  businessId: string,
  userId: string,
  pdcId: string,
  depositDate?: string,
): void {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);

  const pdc = sqlite
    .prepare("SELECT id, pdc_number, status, issue_date FROM post_dated_cheques WHERE id = ?")
    .get(pdcId) as { id: string; pdc_number: string; status: PdcStatus; issue_date: string } | undefined;
  if (!pdc) throw new Error("Cheque not found.");
  if (pdc.status !== "held") {
    throw new Error(`Only held cheques can be deposited (current status: ${pdc.status}).`);
  }

  const now = new Date().toISOString();
  const effectiveDepositDate = depositDate || getBusinessTodayIso();
  assertIsoDate(effectiveDepositDate, "deposit date");
  if (effectiveDepositDate > getBusinessTodayIso()) throw new Error("The deposit date cannot be in the future.");
  if (effectiveDepositDate < pdc.issue_date) throw new Error(`The deposit date cannot be before the cheque was received (${formatIsoDate(pdc.issue_date)}).`);

  sqlite
    .prepare(`
      UPDATE post_dated_cheques
      SET status = 'deposited', deposited_at = ?, updated_at = ?
      WHERE id = ? AND status = 'held'
    `)
    .run(effectiveDepositDate, now, pdcId);
  if (Number((sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n) !== 1) throw new Error("This cheque was changed meanwhile. Reload and try again.");

  recordActivity(businessId, {
    entityType: "post_dated_cheque",
    entityId: pdcId,
    entityNumber: pdc.pdc_number,
    action: "updated",
    summary: `Deposited PDC ${pdc.pdc_number} at bank on ${effectiveDepositDate}`,
    userId,
    sqlite,
  });
}

export function clearPdc(
  businessId: string,
  userId: string,
  pdcId: string,
  clearingDate?: string,
): void {
  assertMutationPermission(businessId, userId, "banking", "approve");
  const { sqlite } = getBusinessDb(businessId, userId);

  const pdc = sqlite
    .prepare(`
      SELECT p.*, ba.ledger_account_id
      FROM post_dated_cheques p
      INNER JOIN bank_accounts ba ON ba.id = p.bank_account_id
      WHERE p.id = ?
    `)
    .get(pdcId) as
    | {
        id: string;
        pdc_number: string;
        direction: PdcDirection;
        cheque_number: string;
        maturity_date: string;
        customer_id: string | null;
        supplier_id: string | null;
        amount_minor: number;
        status: PdcStatus;
        ledger_account_id: string;
        currency_code: string;
        sales_invoice_id: string | null;
        purchase_invoice_id: string | null;
        deposited_at: string | null;
      }
    | undefined;

  if (!pdc) throw new Error("Cheque not found.");
  if (pdc.status !== "deposited") {
    throw new Error(pdc.status === "held" ? "Deposit the cheque before clearing it." : `Cannot clear a cheque in "${pdc.status}" status.`);
  }

  const now = new Date().toISOString();
  const clearDate = clearingDate || pdc.maturity_date;
  assertIsoDate(clearDate, "clearing date");
  // UAE: a cheque is not payable before the date written on it.
  if (clearDate < pdc.maturity_date) throw new Error(`A cheque cannot clear before its cheque date (${formatIsoDate(pdc.maturity_date)}).`);
  if (pdc.deposited_at && clearDate < pdc.deposited_at) throw new Error(`The clearing date cannot be before the deposit date (${formatIsoDate(pdc.deposited_at)}).`);
  if (clearDate > getBusinessTodayIso()) throw new Error("The clearing date cannot be in the future.");

  sqlite.transaction(() => {
    if (!hasLegacyPdcJournal(sqlite, pdcId)) {
      const settlement = settleClearedPdc(businessId, sqlite, userId, pdc, clearDate);
      sqlite
        .prepare(`UPDATE post_dated_cheques SET ${pdc.direction === "receivable" ? "receipt_id" : "supplier_payment_id"} = ? WHERE id = ?`)
        .run(settlement.id, pdcId);
    } else {
    const accounts = resolvePdcAccounts(sqlite);

    if (pdc.direction === "receivable") {
      postTransaction(sqlite, {
        sourceType: "pdc_clear",
        sourceId: pdcId,
        date: clearDate,
        description: `Cleared PDC Receivable ${pdc.pdc_number} (Cheque #${pdc.cheque_number})`,
        lines: [
          {
            accountId: pdc.ledger_account_id,
            description: `Bank deposit from cleared PDC ${pdc.pdc_number}`,
            debitMinor: pdc.amount_minor,
            customerId: pdc.customer_id,
            reference: pdc.cheque_number,
          },
          {
            accountId: accounts.pdcReceivableId,
            description: `PDC Receivable cleared (${pdc.pdc_number})`,
            creditMinor: pdc.amount_minor,
            customerId: pdc.customer_id,
            reference: pdc.cheque_number,
          },
        ],
      });
    } else {
      postTransaction(sqlite, {
        sourceType: "pdc_clear",
        sourceId: pdcId,
        date: clearDate,
        description: `Cleared PDC Payable ${pdc.pdc_number} (Cheque #${pdc.cheque_number})`,
        lines: [
          {
            accountId: accounts.pdcPayableId,
            description: `PDC Payable cleared (${pdc.pdc_number})`,
            debitMinor: pdc.amount_minor,
            supplierId: pdc.supplier_id,
            reference: pdc.cheque_number,
          },
          {
            accountId: pdc.ledger_account_id,
            description: `Bank withdrawal for cleared PDC ${pdc.pdc_number}`,
            creditMinor: pdc.amount_minor,
            supplierId: pdc.supplier_id,
            reference: pdc.cheque_number,
          },
        ],
      });
    }
    }

    sqlite
      .prepare(`
        UPDATE post_dated_cheques
        SET status = 'cleared',
            deposited_at = COALESCE(deposited_at, ?),
            cleared_at = ?,
            updated_at = ?
        WHERE id = ? AND status = 'deposited'
      `)
      .run(clearDate, clearDate, now, pdcId);
    // Someone else cleared or bounced it meanwhile: undo the receipt just made.
    if (Number((sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n) !== 1) throw new Error("This cheque was changed meanwhile. Reload and try again.");

    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdc.pdc_number,
      action: "posted",
      summary: `Cleared cheque ${pdc.pdc_number} on ${clearDate}`,
      userId,
      sqlite,
    });
  })();
}

export function bouncePdc(
  businessId: string,
  userId: string,
  pdcId: string,
  bounceReason: string,
  bounceDate?: string,
): void {
  assertMutationPermission(businessId, userId, "banking", "approve");
  const cleanReason = bounceReason.trim();
  if (!cleanReason) throw new Error("Enter the reason the cheque bounced.");

  const { sqlite } = getBusinessDb(businessId, userId);
  const pdc = sqlite
    .prepare("SELECT id, pdc_number, cheque_number, status, deposited_at FROM post_dated_cheques WHERE id = ?")
    .get(pdcId) as
    | { id: string; pdc_number: string; cheque_number: string; status: PdcStatus; deposited_at: string | null }
    | undefined;

  if (!pdc) throw new Error("Cheque not found.");
  if (pdc.status !== "deposited") {
    throw new Error(pdc.status === "held" ? "Only a deposited cheque can bounce." : `Cannot mark a "${pdc.status}" cheque as bounced.`);
  }

  const now = new Date().toISOString();
  const effectiveDate = bounceDate || getBusinessTodayIso();
  assertIsoDate(effectiveDate, "bounce date");
  if (effectiveDate > getBusinessTodayIso()) throw new Error("The bounce date cannot be in the future.");
  if (pdc.deposited_at && effectiveDate < pdc.deposited_at) throw new Error(`The bounce date cannot be before the deposit date (${formatIsoDate(pdc.deposited_at)}).`);

  sqlite.transaction(() => {
    if (hasLegacyPdcJournal(sqlite, pdcId)) {
      reverseTransaction(sqlite, {
        originalSourceType: "pdc_receive",
        originalSourceId: pdcId,
        reversalSourceType: "pdc_bounce",
        reversalSourceId: pdcId,
        date: effectiveDate,
        description: `Bounced PDC ${pdc.pdc_number} (${pdc.cheque_number}): ${cleanReason}`,
      });
    }

    sqlite
      .prepare(`
        UPDATE post_dated_cheques
        SET status = 'bounced', bounced_at = ?, bounce_reason = ?, updated_at = ?
        WHERE id = ? AND status = 'deposited'
      `)
      .run(effectiveDate, cleanReason, now, pdcId);
    if (Number((sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n) !== 1) throw new Error("This cheque was changed meanwhile. Reload and try again.");

    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdc.pdc_number,
      action: "voided",
      summary: `Cheque ${pdc.pdc_number} bounced on ${effectiveDate}: ${cleanReason}`,
      userId,
      sqlite,
    });
  })();
}

export function cancelPdc(businessId: string, userId: string, pdcId: string): void {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);

  const pdc = sqlite
    .prepare("SELECT id, pdc_number, status, issue_date FROM post_dated_cheques WHERE id = ?")
    .get(pdcId) as { id: string; pdc_number: string; status: PdcStatus; issue_date: string } | undefined;

  if (!pdc) throw new Error("Cheque not found.");
  if (pdc.status !== "held") {
    throw new Error(`Only held cheques can be cancelled (current status: ${pdc.status}).`);
  }

  const now = new Date().toISOString();
  const cancelDate = getBusinessTodayIso() >= pdc.issue_date ? getBusinessTodayIso() : pdc.issue_date;

  sqlite.transaction(() => {
    if (hasLegacyPdcJournal(sqlite, pdcId)) {
      reverseTransaction(sqlite, {
        originalSourceType: "pdc_receive",
        originalSourceId: pdcId,
        reversalSourceType: "pdc_cancel",
        reversalSourceId: pdcId,
        date: cancelDate,
        description: `Cancelled PDC ${pdc.pdc_number}`,
      });
    }

    sqlite
      .prepare(`
        UPDATE post_dated_cheques
        SET status = 'cancelled', cancelled_at = ?, updated_at = ?
        WHERE id = ? AND status = 'held'
      `)
      .run(cancelDate, now, pdcId);
    if (Number((sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n) !== 1) throw new Error("This cheque was changed meanwhile. Reload and try again.");

    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdc.pdc_number,
      action: "cancelled",
      summary: `Cancelled PDC ${pdc.pdc_number}`,
      userId,
      sqlite,
    });
  })();
}

/**
 * A held cheque can be corrected or removed while nothing has happened to it.
 * Cheques booked the old way (a journal at receipt) are cancelled instead.
 */
function loadEditableCheque(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], pdcId: string) {
  const pdc = sqlite
    .prepare("SELECT id, pdc_number, status, direction, cheque_bank_name, COALESCE(sales_invoice_id, purchase_invoice_id) AS invoice_id FROM post_dated_cheques WHERE id = ?")
    .get(pdcId) as { id: string; pdc_number: string; status: PdcStatus; direction: PdcDirection; cheque_bank_name: string | null; invoice_id: string | null } | undefined;
  if (!pdc) throw new Error("Cheque not found.");
  if (pdc.status !== "held") throw new Error(`Only held cheques can be changed (current status: ${pdc.status}).`);
  if (hasLegacyPdcJournal(sqlite, pdcId)) throw new Error("This cheque was posted to the ledger when received; cancel it instead.");
  return pdc;
}

export function updatePdc(businessId: string, userId: string, pdcId: string, rawInput: PdcInput): void {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const input = pdcInputSchema.parse(rawInput);
  // A "post-dated" cheque dated on or before the day it was received is a current cheque.
  if (input.chequeType === "post_dated" && input.maturityDate <= input.issueDate) input.chequeType = "current";
  const { sqlite } = getBusinessDb(businessId, userId);

  sqlite.transaction(() => {
    const pdc = loadEditableCheque(sqlite, pdcId);
    assertUnchanged(sqlite, "post_dated_cheques", pdcId, input.version, "cheque");
    if (input.direction !== pdc.direction) throw new Error(`This cheque was ${pdc.direction === "receivable" ? "received" : "issued"}, which cannot be changed. Delete it and register a new one.`);
    const { bankAccount, amountMinor, linkedInvoiceId } = resolveChequeInput(sqlite, input, pdc.invoice_id);
    sqlite
      .prepare(`
        UPDATE post_dated_cheques SET
          cheque_type = ?, cheque_number = ?, cheque_bank_name = ?,
          issue_date = ?, maturity_date = ?, customer_id = ?, supplier_id = ?,
          sales_invoice_id = ?, purchase_invoice_id = ?, bank_account_id = ?,
          currency_code = ?, amount_minor = ?, notes = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        input.chequeType,
        input.chequeNumber,
        // Not asked for on issued cheques: one registered with a bank name before keeps it.
        input.direction === "receivable" ? input.chequeBankName || null : pdc.cheque_bank_name,
        input.issueDate,
        input.maturityDate,
        input.direction === "receivable" ? input.customerId || null : null,
        input.direction === "payable" ? input.supplierId || null : null,
        input.direction === "receivable" && linkedInvoiceId ? linkedInvoiceId : null,
        input.direction === "payable" && linkedInvoiceId ? linkedInvoiceId : null,
        bankAccount.id,
        bankAccount.currency_code,
        amountMinor,
        input.notes || null,
        new Date().toISOString(),
        pdcId,
      );
    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdc.pdc_number,
      action: "updated",
      summary: `Edited cheque ${pdc.pdc_number}`,
      userId,
      sqlite,
    });
  })();
}

export function deletePdc(businessId: string, userId: string, pdcId: string): void {
  assertMutationPermission(businessId, userId, "banking", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const pdc = loadEditableCheque(sqlite, pdcId);
    sqlite.prepare("DELETE FROM post_dated_cheques WHERE id = ?").run(pdcId);
    recordActivity(businessId, {
      entityType: "post_dated_cheque",
      entityId: pdcId,
      entityNumber: pdc.pdc_number,
      action: "deleted",
      summary: `Deleted cheque ${pdc.pdc_number}`,
      userId,
      sqlite,
    });
  })();
}

function assertIsoDate(value: string, label: string) {
  if (!isDateOnly(value)) throw new Error(`Enter a valid ${label}.`);
}

function settleClearedPdc(
  businessId: string,
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  userId: string,
  pdc: {
    id: string;
    pdc_number: string;
    direction: PdcDirection;
    cheque_number: string;
    customer_id: string | null;
    supplier_id: string | null;
    amount_minor: number;
    ledger_account_id: string;
    currency_code: string;
    sales_invoice_id: string | null;
    purchase_invoice_id: string | null;
  },
  clearDate: string,
) {
  const isReceivable = pdc.direction === "receivable";
  const config = isReceivable ? receiptConfig : supplierPaymentConfig;
  const partyId = isReceivable ? pdc.customer_id : pdc.supplier_id;
  if (!partyId) throw new Error(`Select the ${isReceivable ? "customer" : "supplier"} before clearing this cheque.`);
  const partyName = (sqlite.prepare(`SELECT name FROM ${isReceivable ? "customers" : "suppliers"} WHERE id = ?`).get(partyId) as { name: string } | undefined)?.name ?? "";
  const minorUnit = (sqlite.prepare("SELECT minor_unit FROM currencies WHERE code = ?").get(pdc.currency_code) as { minor_unit: number } | undefined)?.minor_unit ?? 2;

  const allocations: { invoiceId: string; amount: string }[] = [];
  const linkedDocumentId = isReceivable ? pdc.sales_invoice_id : pdc.purchase_invoice_id;
  if (linkedDocumentId) {
    const document = sqlite.prepare(`
      SELECT currency_code, document_status FROM ${config.documentTable} WHERE id = ? AND ${config.partyIdColumn} = ?
    `).get(linkedDocumentId, partyId) as { currency_code: string; document_status: string } | undefined;
    if (document?.document_status === "posted" && document.currency_code === pdc.currency_code) {
      const open = getOpenState(sqlite, config, linkedDocumentId);
      const allocatable = Math.min(open?.foreign_open_minor ?? 0, pdc.amount_minor);
      if (allocatable > 0) allocations.push({ invoiceId: linkedDocumentId, amount: minorToDecimalString(allocatable, undefined, minorUnit) });
    }
  }

  return createSettlement(sqlite, config, {
    ...(isReceivable ? { customerId: partyId } : { supplierId: partyId }),
    date: clearDate,
    bankAccountId: pdc.ledger_account_id,
    amount: minorToDecimalString(pdc.amount_minor, undefined, minorUnit),
    currencyCode: pdc.currency_code,
    allocations,
    reference: `${pdc.pdc_number} / Cheque ${pdc.cheque_number}`,
    description: `Cheque ${pdc.cheque_number} ${isReceivable ? "from" : "to"} ${partyName}`,
  }, userId, {
    // The receipt / payment is a document of its own: a trial account's cap on
    // receipts and supplier payments applies to it as to one entered by hand.
    capBusinessId: businessId,
  }) as { id: string; paymentNumber: string };
}

/** The cheque whose clearing created this receipt / supplier payment, for linking back to it. */
export function findChequeForSettlement(businessId: string, userId: string, kind: "receipt" | "supplier_payment", settlementId: string): { id: string; pdcNumber: string } | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const column = kind === "receipt" ? "receipt_id" : "supplier_payment_id";
  const row = sqlite.prepare(`SELECT id, pdc_number FROM post_dated_cheques WHERE ${column} = ? LIMIT 1`).get(settlementId) as { id: string; pdc_number: string } | undefined;
  return row ? { id: row.id, pdcNumber: row.pdc_number } : null;
}
