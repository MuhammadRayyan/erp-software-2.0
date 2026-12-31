import { chosenVoidDay, takeOutBeside, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { keepVersion } from "@/modules/history/history-service";
import { refuseChanged } from "@/modules/shared/record-version";
import type Database from "better-sqlite3";
import { assertNotAfterVoidedRefund, formatMinor, ownNoteCreditMinor, sideSql } from "./credit-sources";
import { REFUND_LINES } from "./refund-sql";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { createHash, randomUUID } from "node:crypto";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { allocateDocumentNumber, assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { postTransaction } from "@/modules/accounting/services/posting-service";
import { takeBackPosting, removePosting, type AmendableSourceType } from "@/modules/accounting/services/posting-amendment-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { impliedRate, parseCurrencyAmountToMinor, convertToBase, proportionalCarryingRelease } from "@/modules/currency/conversion";
import { closingAccount, type CloseAs, type ClosedRest } from "./closed-rest";
import { calculateSettlementAllocation } from "@/modules/currency/settlement";
import { resolveRateSnapshot, sameRate, storedRateSnapshot, type RateSnapshot } from "@/modules/currency/validation";
import { getBaseCurrency, getCurrency, partyStartCurrency } from "@/modules/currency/currency";
import { releaseStatementMatchesForChange, releaseStatementMatchesForSource } from "@/modules/banking/matching-service";
import { assertBankAcceptsCurrency, ledgerBankCurrency } from "@/modules/banking/bank-currency";
import { assertTakesMoney } from "@/modules/banking/money-accounts";
import { LinkedError } from "@/lib/document-links";
import { formatDate } from "@/core/format";
import { chequeLock, closedMoneyText, paidBackOf, paidBackText } from "./settlement-edit-lock";

export type SettlementConfig = {
  partyType: "customer" | "supplier";
  partyTable: string;
  partyIdColumn: string;
  documentTable: string;
  documentIdColumn: string;
  documentNumberColumn: string;
  openAmountExpr: string;
  paymentTable: string;
  paymentNumberColumn: string;
  allocationTable: string;
  allocationPaymentIdColumn: string;
  postSettlement: (sqlite: Database.Database, payload: SettlementPostingPayload) => void;
};

/** What every settlement posting receives; each module maps it to its own posting function. */
type SettlementPostingPayload = {
  id: string;
  number: string;
  partyId: string;
  date: string;
  bankAccountId: string;
  baseAmountMinor: number;
  releasedCarryingAmountMinor: number;
  realizedFxAmountMinor: number;
  /** The rest of an invoice closed with it, and the account it is booked to. */
  closed: ClosedRest | null;
};

export function getOpenState(sqlite: any, config: SettlementConfig, invoiceId: string) {
  return sqlite.prepare(config.openAmountExpr).get(invoiceId) as {
    foreign_open_minor: number;
    base_carrying_minor: number;
  };
}

/** Input after the document's schema: a party, a date, a bank, an amount and what it settles. */
type SettlementData = {
  customerId?: string;
  supplierId?: string;
  date: string;
  bankAccountId: string;
  amount: string;
  currencyCode?: string;
  exchangeRateToBase?: string;
  exchangeRateDate?: string;
  exchangeRateSource?: string;
  /** What arrived in the account, or left it, when that is in the base currency and the money isn't. Empty: worked out from the rate. */
  bankAmount?: string;
  /** What becomes of the rest of the one invoice paid a little less. Undefined: an edit leaves it as it is. */
  closeAs?: CloseAs | "";
  /** At most this much of the rest is closed (closed-rest-service.ts); what is above it stays open. */
  closeMostMinor?: number;
  /** The bank charge it had before it was taken off to go to somebody else with its invoice (paid-document-edit.ts). */
  keptCharge?: KeptCharge;
  invoiceId?: string;
  purchaseInvoiceId?: string;
  allocations?: Array<{ invoiceId: string; amount: string }>;
  reference?: string;
  description?: string;
  /** Of an edit: the {@link settlementVersion} the form was opened with. */
  version?: string;
};

type PlannedAllocation = {
  id: string;
  /** The document's date when it is later than the payment's (see `deferred`). */
  deferredTo: string | null;
  documentNumber: string;
  documentId: string;
  amountMinor: number;
  foreignAmountAllocated: number;
  baseCarryingAmountReleased: number;
  settlementBaseAmount: number;
  realizedFxAmount: number;
};

const nounOf = (config: Pick<SettlementConfig, "partyType">) => (config.partyType === "customer" ? "receipt" : "payment");
const ledgerTypeOf = (config: Pick<SettlementConfig, "partyType">) => (config.partyType === "customer" ? "receipt" as const : "supplier_payment" as const);

/** Who, in which currency, how much and for which documents, as entered. `current`: the saved one that is edited. `fixedRate`, `keptAccount`: the rate and the account a posted one keeps. */
function readSettlementTerms(sqlite: any, config: SettlementConfig, data: any, current?: { currency_code: string }, fixedRate?: RateSnapshot, keptAccount?: string) {
  assertTakesMoney(sqlite, data.bankAccountId, keptAccount);
  const partyId = data.customerId || data.supplierId;

  const party = sqlite.prepare(`SELECT * FROM ${config.partyTable} WHERE id = ?`).get(partyId) as any;
  if (!party) throw new Error("Invalid party ID.");

  // Support both multi-allocation array and single invoiceId
  const rawAllocations: Array<{ invoiceId: string; amount: string }> =
    Array.isArray(data.allocations) && data.allocations.length > 0
      ? data.allocations
      : (data.invoiceId || data.purchaseInvoiceId)
      ? [{ invoiceId: data.invoiceId || data.purchaseInvoiceId, amount: data.amount }]
      : [];

  const baseCur = getBaseCurrency(sqlite);

  // Determine settlement currency
  let currencyCode = data.currencyCode ? String(data.currencyCode).toUpperCase() : "";
  const documentCurrency = rawAllocations.length > 0
    ? (sqlite.prepare(`SELECT currency_code FROM ${config.documentTable} WHERE id = ?`).pluck().get(rawAllocations[0].invoiceId) as string | undefined)
    : undefined;
  const bankCurrency = ledgerBankCurrency(sqlite, data.bankAccountId);
  if (!currencyCode && rawAllocations.length > 0) {
    currencyCode = documentCurrency ?? baseCur.code;
  } else if (!currencyCode) {
    currencyCode = bankCurrency.isBase ? partyStartCurrency(sqlite, party.default_currency_code) : bankCurrency.code;
  }
  // A foreign-currency bank only moves its own currency (the settlement amount
  // is then also the bank amount); a base bank may still settle any currency.
  assertBankAcceptsCurrency(sqlite, data.bankAccountId, currencyCode,
    config.partyType === "customer" ? "receive payments" : "make payments");

  const totalAmountMinor = parseCurrencyAmountToMinor(data.amount, getCurrency(sqlite, currencyCode).minor_unit);
  if (totalAmountMinor <= 0) {
    throw new Error("Settlement amount must be greater than zero.");
  }
  // Typed from the bank statement, the amount in the account is exact and the rate follows from it.
  const inBaseAccount = currencyCode !== baseCur.code && bankCurrency.isBase;
  let baseTotalMinor: number | null = null;
  if (data.bankAmount && inBaseAccount && !fixedRate) {
    baseTotalMinor = parseCurrencyAmountToMinor(data.bankAmount, baseCur.minor_unit, config.partyType === "customer" ? "What arrived in the bank" : "What the bank took");
    if (baseTotalMinor <= 0) throw new Error(`Enter the ${baseCur.code} amount in the account.`);
  }
  const rate = fixedRate ?? resolveRateSnapshot(sqlite, {
    currencyCode,
    follows: [current?.currency_code, documentCurrency, bankCurrency.code],
    ...(baseTotalMinor === null
      ? { exchangeRateToBase: data.exchangeRateToBase, exchangeRateDate: data.exchangeRateDate, exchangeRateSource: data.exchangeRateSource }
      : { exchangeRateToBase: impliedRate(baseTotalMinor, baseCur.minor_unit, totalAmountMinor, getCurrency(sqlite, currencyCode).minor_unit), exchangeRateSource: "Typed" }),
    relevantDate: data.date,
    bankRate: true,
  });
  return { partyId: partyId as string, rawAllocations, baseCur, rate, totalAmountMinor, baseTotalMinor, inBaseAccount };
}

type Share = { invoice: { id: string; invoice_date: string; doc_number: string }; open: ReturnType<typeof getOpenState>; amountMinor: number };

/** A bank charge that was closed before: the customer paid it, so it may stay, but not grow, beside money that is unused since its invoice was lowered. */
type KeptCharge = { documentId: string; minor: number };

/** The rest of the one invoice paid less than it asks; null when nothing is left to close. */
function restToClose(shares: readonly Share[], totalAmountMinor: number, mostMinor: number, kept: KeptCharge | null) {
  const short = shares.filter((share) => share.amountMinor < share.open.foreign_open_minor);
  if (!short.length) return null;
  const unused = shares.reduce((sum, share) => sum + share.amountMinor, 0) < totalAmountMinor;
  const at = (unused && short.find((share) => share.invoice.id === kept?.documentId)) || short[0];
  const openMinor = at.open.foreign_open_minor - at.amountMinor;
  const minor = Math.min(openMinor, mostMinor);
  // It was paid, so a note on the invoice has nothing to cover there.
  if (unused && kept?.documentId === at.invoice.id && minor <= kept.minor) return { documentId: at.invoice.id, minor, openMinor: Infinity };
  if (short.length > 1) throw new Error("The rest of only one invoice can be closed at a time.");
  if (unused) throw new Error(`Some of the money is still unused. Use it on ${at.invoice.doc_number} before you close the rest.`);
  return { documentId: at.invoice.id, minor, openMinor };
}

/** Puts what rounding left over on the last share, so that the shares add up to what the account shows. */
function giveToLast(allocations: { settlementBaseAmount: number; realizedFxAmount: number }[], minor: number) {
  const last = allocations.at(-1)!;
  last.settlementBaseAmount += minor;
  last.realizedFxAmount += minor;
}

/**
 * What the settlement does to the open documents and the ledger, from their balances now.
 * `paidBack`: what refunds took of it keeps the value they gave it, or a fraction would stay behind.
 */
function planSettlement(sqlite: any, config: SettlementConfig, data: SettlementData, terms: ReturnType<typeof readSettlementTerms>, paidBack: { amountMinor: number; baseMinor: number } = { amountMinor: 0, baseMinor: 0 }, kept: KeptCharge | null = null) {
  const { partyId, rawAllocations, baseCur, rate, totalAmountMinor, baseTotalMinor } = terms;
  const inBase = (minor: number) => convertToBase(minor, rate.currencyMinorUnit, baseCur.minor_unit, rate.exchangeRateToBase);
  let sumAllocatedForeign = 0;
  let sumBaseCarryingReleased = 0;
  let sumSettlementBase = 0;
  let sumRealizedFx = 0;

  const allocations: PlannedAllocation[] = [];
  const shares: Share[] = [];

  for (const alloc of rawAllocations) {
    const docId = alloc.invoiceId;
    const invoice = sqlite.prepare(`
      SELECT id, currency_code, invoice_date, ${config.documentNumberColumn} AS doc_number
      FROM ${config.documentTable}
      WHERE id = ? AND ${config.partyIdColumn} = ? AND document_status = 'posted'
    `).get(docId, partyId) as any;
    if (!invoice) throw new Error("Invoice not found or not posted.");

    if (invoice.currency_code !== rate.currencyCode) {
      throw new Error(`This ${rate.currencyCode} ${nounOf(config)} can only pay ${rate.currencyCode} invoices.`);
    }

    const open = getOpenState(sqlite, config, invoice.id);
    if (!open || open.foreign_open_minor <= 0) {
      throw new Error(
        config.partyType === "customer"
          ? `Invoice ${invoice.doc_number} is already fully settled.`
          : `Payable ${invoice.doc_number} is already fully settled.`
      );
    }

    const allocAmountMinor = parseCurrencyAmountToMinor(alloc.amount, rate.currencyMinorUnit);
    if (allocAmountMinor <= 0) {
      throw new Error("Amount must be greater than zero.");
    }

    if (allocAmountMinor > open.foreign_open_minor) {
      throw new Error(`Only ${formatMinor(sqlite, open.foreign_open_minor, rate.currencyCode)} is still due on ${invoice.doc_number}.`);
    }

    if (shares.some((share) => share.invoice.id === invoice.id)) throw new Error(`${invoice.doc_number} is on this ${nounOf(config)} twice.`);
    shares.push({ invoice, open, amountMinor: allocAmountMinor });
  }

  const rest = data.closeAs && (!paidBack.amountMinor || kept) ? restToClose(shares, totalAmountMinor, data.closeMostMinor ?? Infinity, kept) : null;
  // What a note on the invoice has left covers it before anything is closed.
  const closableMinor = rest ? Math.min(rest.minor, rest.openMinor - ownNoteCreditMinor(sqlite, config.partyType, rest.documentId)) : 0;
  const closing = rest && closableMinor > 0 ? { ...rest, minor: closableMinor } : null;
  const closedBaseMinor = closing ? inBase(closing.minor) : 0;

  for (const { invoice, open, amountMinor } of shares) {
    // The invoice is settled by the money and by the rest that is closed with it.
    const allocAmountMinor = amountMinor + (closing?.documentId === invoice.id ? closing.minor : 0);
    const allocationCalc = calculateSettlementAllocation({
      foreignAmountAllocated: allocAmountMinor,
      foreignOpenBefore: open.foreign_open_minor,
      baseCarryingBefore: open.base_carrying_minor,
      rate,
    });

    // Paid before the invoice's date: until then the money is credit, so the
    // payment journal books it at its own rate and the settlement (with its
    // realized FX) happens on the invoice date, as a later application does.
    const deferred = String(invoice.invoice_date) > String(data.date);
    sumAllocatedForeign += amountMinor;
    sumBaseCarryingReleased += deferred ? allocationCalc.settlementBaseAmount : allocationCalc.baseCarryingAmountReleased;
    sumSettlementBase += allocationCalc.settlementBaseAmount;
    sumRealizedFx += deferred ? 0 : allocationCalc.realizedFxAmount;

    allocations.push({
      id: randomUUID(),
      deferredTo: deferred ? String(invoice.invoice_date) : null,
      documentNumber: String(invoice.doc_number),
      documentId: invoice.id,
      amountMinor: allocAmountMinor,
      foreignAmountAllocated: allocationCalc.foreignAmountAllocated,
      baseCarryingAmountReleased: allocationCalc.baseCarryingAmountReleased,
      settlementBaseAmount: allocationCalc.settlementBaseAmount,
      realizedFxAmount: allocationCalc.realizedFxAmount,
    });
  }

  if (sumAllocatedForeign > totalAmountMinor) {
    throw new Error(`The invoices take ${formatMinor(sqlite, sumAllocatedForeign, rate.currencyCode)}, more than the ${nounOf(config)} of ${formatMinor(sqlite, totalAmountMinor, rate.currencyCode)}.`);
  }

  const unallocatedForeign = totalAmountMinor - sumAllocatedForeign;
  if (unallocatedForeign > 0) {
    const unallocatedBase = baseTotalMinor === null ? paidBack.baseMinor + inBase(unallocatedForeign - paidBack.amountMinor) : baseTotalMinor + closedBaseMinor - sumSettlementBase;
    sumSettlementBase += unallocatedBase;
    sumBaseCarryingReleased += unallocatedBase;
  }
  const rounding = baseTotalMinor === null ? 0 : baseTotalMinor + closedBaseMinor - sumSettlementBase;
  if (rounding && allocations.length) {
    giveToLast(allocations, rounding);
    sumSettlementBase += rounding;
    if (allocations.at(-1)!.deferredTo) sumBaseCarryingReleased += rounding;
    else sumRealizedFx += rounding;
  }
  return {
    allocations,
    unallocatedMinor: unallocatedForeign,
    baseAmountMinor: sumSettlementBase - closedBaseMinor,
    releasedMinor: sumBaseCarryingReleased,
    realizedFxMinor: sumRealizedFx,
    closing: closing && data.closeAs ? { as: data.closeAs, documentId: closing.documentId, minor: closing.minor, baseMinor: closedBaseMinor } : null,
  };
}

function insertAllocations(sqlite: any, config: SettlementConfig, paymentId: string, allocations: readonly PlannedAllocation[]) {
  const insert = sqlite.prepare(`
    INSERT INTO ${config.allocationTable} (
      id, ${config.allocationPaymentIdColumn}, ${config.documentIdColumn}, amount_minor, foreign_amount_allocated,
      base_carrying_amount_released, settlement_base_amount, realized_fx_amount
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of allocations) {
    insert.run(
      item.id, paymentId, item.documentId, item.amountMinor, item.foreignAmountAllocated,
      item.baseCarryingAmountReleased, item.settlementBaseAmount, item.realizedFxAmount,
    );
  }
}

export function createSettlement(
  sqlite: any,
  config: SettlementConfig,
  data: any,
  userId: string,
  options?: {
    resolveStatus?: (baseAmountMinor: number) => "posted" | "pending_approval";
    /** Business whose plan's document cap applies (trial accounts), counted on the receipt or payment table. */
    capBusinessId?: string;
  },
) {
  const execute = () => {
    const id = randomUUID();
    const now = new Date().toISOString();

    assertDateNotLocked(sqlite, data.date, config.partyType === "customer" ? "Receipt" : "Payment");

    const terms = readSettlementTerms(sqlite, config, data);
    const { partyId, rate, totalAmountMinor } = terms;
    const plan = planSettlement(sqlite, config, data, terms);

    const closed = plan.closing && { ...plan.closing, accountId: closingAccount(sqlite, plan.closing.as) };

    const targetStatus: "posted" | "pending_approval" = options?.resolveStatus
      ? options.resolveStatus(plan.baseAmountMinor)
      : "posted";

    // D1: a receipt or payment gets its number when posted; one awaiting approval carries a draft reference.
    const numberKind = config.partyType === "customer" ? "receipt" : "supplierPayment";
    const paymentNumber = allocateDocumentNumber(sqlite, numberKind, targetStatus === "posted");

    if (options?.capBusinessId) assertDocumentCapacity(options.capBusinessId, sqlite, config.paymentTable);
    sqlite.prepare(`
      INSERT INTO ${config.paymentTable} (
        id, ${config.paymentNumberColumn}, ${config.partyIdColumn}, date, bank_account_id, amount_minor,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
        closed_minor, base_closed_minor, closed_as, closed_account_id, closed_document_id,
        reference, description, document_status, created_by, created_at,
        posted_at, voided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      id, paymentNumber, partyId, data.date, data.bankAccountId, totalAmountMinor,
      rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
      plan.baseAmountMinor, plan.releasedMinor, plan.realizedFxMinor, ...closedColumns(closed),
      data.reference || null, data.description || null, targetStatus, userId, now,
      targetStatus === "posted" ? now : null
    );
    if (targetStatus !== "posted") {
      sqlite.prepare(`UPDATE ${config.paymentTable} SET draft_number = ? WHERE id = ?`).run(paymentNumber, id);
    }
    recordDocumentTemplateInTransaction(sqlite, config.partyType === "customer" ? "sales-receipt" : "supplier-payment", id);

    insertAllocations(sqlite, config, id, plan.allocations);

    if (targetStatus === "posted") {
      config.postSettlement(sqlite, {
        id,
        number: paymentNumber,
        partyId,
        date: data.date,
        bankAccountId: data.bankAccountId,
        baseAmountMinor: plan.baseAmountMinor,
        releasedCarryingAmountMinor: plan.releasedMinor,
        realizedFxAmountMinor: plan.realizedFxMinor,
        closed,
      });
      postDeferredAllocationFx(sqlite, config, { paymentNumber, partyId }, plan.allocations);
    }

    const firstInvoiceId = plan.allocations[0]?.documentId || data.invoiceId || data.purchaseInvoiceId;
    return {
      id,
      invoiceId: firstInvoiceId,
      partyId,
      unallocatedMinor: plan.unallocatedMinor,
      amountMinor: totalAmountMinor,
      baseAmountMinor: plan.baseAmountMinor,
      currencyCode: rate.currencyCode,
      documentStatus: targetStatus,
      paymentNumber,
    };
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}

/** closed_minor, base_closed_minor, closed_as, closed_account_id, closed_document_id */
const closedColumns = (closed: ClosedRest | null) => [closed?.minor ?? 0, closed?.baseMinor ?? 0, closed?.as ?? null, closed?.accountId ?? null, closed?.documentId ?? null];
type ClosedRow = { closed_minor: number; base_closed_minor: number; closed_as: CloseAs | null; closed_account_id: string | null; closed_document_id: string | null };
const closedOf = (row: ClosedRow): ClosedRest | null => (row.closed_as && row.closed_minor > 0
  ? { as: row.closed_as, minor: row.closed_minor, baseMinor: row.base_closed_minor, accountId: row.closed_account_id!, documentId: row.closed_document_id! } : null);

/**
 * Realized FX of allocations to documents dated after their payment, booked on
 * the document's date under the allocation (like a later credit application),
 * so removing the allocation or voiding the payment reverses it the same way.
 */
function postDeferredAllocationFx(
  sqlite: any,
  config: SettlementConfig,
  payment: { paymentNumber: string; partyId: string },
  allocations: Array<{ id: string; deferredTo: string | null; documentNumber: string; realizedFxAmount: number }>,
) {
  for (const allocation of allocations) {
    if (!allocation.deferredTo || allocation.realizedFxAmount === 0) continue;
    postCreditAllocationFx(sqlite, config, {
      allocationId: allocation.id,
      paymentNumber: payment.paymentNumber,
      partyId: payment.partyId,
      documentNumber: allocation.documentNumber,
      date: allocation.deferredTo,
      realizedFxMinor: allocation.realizedFxAmount,
    });
  }
}

/**
 * What a waiting receipt or payment was recorded for may have changed since:
 * each document must still be posted, belong to the same party and be open for
 * its share. Returns the shares with what is open now.
 */
function checkPlannedAllocations(sqlite: any, config: SettlementConfig, payment: { id: string; party_id: string; document_status: string }) {
  const planned = sqlite.prepare(`
    SELECT a.id, a.${config.documentIdColumn} AS document_id, a.foreign_amount_allocated,
      d.invoice_date AS document_date, d.${config.documentNumberColumn} AS document_number, d.document_status, d.${config.partyIdColumn} AS party_id
    FROM ${config.allocationTable} a
    INNER JOIN ${config.documentTable} d ON d.id = a.${config.documentIdColumn}
    WHERE a.${config.allocationPaymentIdColumn} = ?
  `).all(payment.id) as {
    id: string; document_id: string; foreign_amount_allocated: number; document_date: string; document_number: string; document_status: string; party_id: string;
  }[];
  const noun = nounOf(config);
  // Only a draft can be edited; one that waits for approval becomes a draft when it is rejected.
  const edit = (then: string) => (payment.document_status === "draft" ? `Edit this ${noun}${then || " first"}.` : `Reject this ${noun}, then edit it${then}.`);
  return planned.map((share) => {
    const changed = share.document_status !== "posted" ? `is ${share.document_status === "void" ? "cancelled" : "not posted"} now`
      : share.party_id !== payment.party_id ? `belongs to another ${config.partyType} now` : null;
    if (changed) throw new Error(`${share.document_number} ${changed}. ${edit(" and take the invoice off")}`);
    const open = getOpenState(sqlite, config, share.document_id);
    if (!open || share.foreign_amount_allocated > open.foreign_open_minor) {
      throw new Error(`${share.document_number} no longer has enough open balance for this ${noun}. ${edit("")}`);
    }
    return { ...share, open };
  });
}

export function postPendingSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
) {
  const execute = () => {
    const payment = sqlite.prepare(`
      SELECT id, ${config.paymentNumberColumn} AS payment_number, ${config.partyIdColumn} AS party_id,
        date, bank_account_id, amount_minor, base_amount_minor,
        released_carrying_amount_minor, realized_fx_amount_minor, document_status,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        closed_minor, base_closed_minor, closed_as, closed_account_id, closed_document_id
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as any;

    if (!payment) throw new Error("Settlement record not found.");
    if (payment.document_status === "posted") return;
    if (payment.document_status !== "pending_approval" && payment.document_status !== "draft") {
      throw new Error(`Cannot post settlement in "${payment.document_status}" status.`);
    }

    assertDateNotLocked(sqlite, payment.date, config.partyType === "customer" ? "Receipt" : "Payment");
    assertTakesMoney(sqlite, payment.bank_account_id);

    // Re-verify planned allocations against current open balances and
    // recompute the carrying release: other settlements may have posted since
    // this one was created, which changes each document's carrying amount.
    const plannedAllocations = checkPlannedAllocations(sqlite, config, payment);

    const rate = storedRateSnapshot(sqlite, {
      currencyCode: payment.currency_code,
      exchangeRateToBase: payment.exchange_rate_to_base,
      exchangeRateDate: payment.exchange_rate_date,
      exchangeRateSource: payment.exchange_rate_source,
    });
    const updateAllocation = sqlite.prepare(`
      UPDATE ${config.allocationTable}
      SET base_carrying_amount_released = ?, settlement_base_amount = ?, realized_fx_amount = ?
      WHERE id = ?
    `);
    // The payment journal credits the control account with the carrying it
    // releases now, plus the rest at the payment's own base (unallocated money
    // and allocations to documents dated later, whose FX is booked on their date).
    let settlementTotal = 0;
    let releasedNow = 0;
    let fxNow = 0;
    const deferredAllocations: Array<{ id: string; deferredTo: string | null; documentNumber: string; realizedFxAmount: number }> = [];
    const settledMinor = Number(payment.base_amount_minor) + Number(payment.base_closed_minor);
    const recalculatedShares = plannedAllocations.map(({ open, foreign_amount_allocated: foreignAmountAllocated }) =>
      calculateSettlementAllocation({ foreignAmountAllocated, foreignOpenBefore: open.foreign_open_minor, baseCarryingBefore: open.base_carrying_minor, rate }));
    if (recalculatedShares.length && recalculatedShares.reduce((sum, share) => sum + share.foreignAmountAllocated, 0) === payment.amount_minor + payment.closed_minor) {
      giveToLast(recalculatedShares, settledMinor - recalculatedShares.reduce((sum, share) => sum + share.settlementBaseAmount, 0));
    }
    for (const [index, alloc] of plannedAllocations.entries()) {
      const recalculated = recalculatedShares[index];
      const deferred = String(alloc.document_date) > String(payment.date);
      settlementTotal += recalculated.settlementBaseAmount;
      releasedNow += deferred ? recalculated.settlementBaseAmount : recalculated.baseCarryingAmountReleased;
      fxNow += deferred ? 0 : recalculated.realizedFxAmount;
      if (deferred) {
        deferredAllocations.push({ id: alloc.id, deferredTo: String(alloc.document_date), documentNumber: alloc.document_number, realizedFxAmount: recalculated.realizedFxAmount });
      }
      updateAllocation.run(
        recalculated.baseCarryingAmountReleased,
        recalculated.settlementBaseAmount,
        recalculated.realizedFxAmount,
        alloc.id,
      );
    }
    const unallocatedBase = settledMinor - settlementTotal;
    payment.released_carrying_amount_minor = releasedNow + unallocatedBase;
    payment.realized_fx_amount_minor = fxNow;
    sqlite.prepare(`
      UPDATE ${config.paymentTable}
      SET released_carrying_amount_minor = ?, realized_fx_amount_minor = ?
      WHERE id = ?
    `).run(payment.released_carrying_amount_minor, payment.realized_fx_amount_minor, paymentId);

    const now = new Date().toISOString();
    payment.payment_number = assignFiscalNumberAtPosting(sqlite, config.partyType === "customer" ? "receipt" : "supplierPayment", paymentId);
    sqlite.prepare(`
      UPDATE ${config.paymentTable}
      SET document_status = 'posted', posted_at = ?
      WHERE id = ?
    `).run(now, paymentId);

    config.postSettlement(sqlite, {
      id: payment.id,
      number: payment.payment_number,
      partyId: payment.party_id,
      date: payment.date,
      bankAccountId: payment.bank_account_id,
      baseAmountMinor: payment.base_amount_minor,
      releasedCarryingAmountMinor: payment.released_carrying_amount_minor,
      realizedFxAmountMinor: payment.realized_fx_amount_minor,
      closed: closedOf(payment),
    });
    postDeferredAllocationFx(sqlite, config, { paymentNumber: payment.payment_number, partyId: payment.party_id }, deferredAllocations);
  };

  if (sqlite.inTransaction) {
    execute();
    return;
  }
  sqlite.transaction(execute)();
}

export function revertPendingSettlementToDraft(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
) {
  const row = sqlite
    .prepare(`SELECT id, document_status FROM ${config.paymentTable} WHERE id = ?`)
    .get(paymentId) as { id: string; document_status: string } | undefined;
  if (!row) throw new Error("Settlement record not found.");
  if (row.document_status !== "pending_approval") {
    throw new Error(`Cannot return settlement in "${row.document_status}" status to draft.`);
  }
  sqlite
    .prepare(`UPDATE ${config.paymentTable} SET document_status = 'draft' WHERE id = ?`)
    .run(paymentId);
}

export function submitOrPostDraftSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
  resolveStatus: (baseAmountMinor: number) => "posted" | "pending_approval",
) {
  const execute = () => {
    const payment = sqlite.prepare(`
      SELECT id, ${config.paymentNumberColumn} AS payment_number, ${config.partyIdColumn} AS party_id,
        date, amount_minor, base_amount_minor, currency_code, document_status
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as {
      id: string;
      payment_number: string;
      party_id: string;
      date: string;
      amount_minor: number;
      base_amount_minor: number;
      currency_code: string;
      document_status: string;
    } | undefined;
    if (!payment) throw new Error("Settlement record not found.");
    if (payment.document_status !== "draft") {
      throw new Error(`Only draft records can be submitted or posted (current status: "${payment.document_status}").`);
    }

    const targetStatus = resolveStatus(Number(payment.base_amount_minor));
    if (targetStatus === "posted") {
      postPendingSettlement(sqlite, config, paymentId);
      payment.payment_number = (sqlite.prepare(`SELECT ${config.paymentNumberColumn} AS n FROM ${config.paymentTable} WHERE id = ?`).get(paymentId) as { n: string }).n;
    } else {
      assertDateNotLocked(sqlite, payment.date, config.partyType === "customer" ? "Receipt" : "Payment");
      checkPlannedAllocations(sqlite, config, payment);
      sqlite.prepare(`UPDATE ${config.paymentTable} SET document_status = 'pending_approval' WHERE id = ?`).run(paymentId);
    }

    return {
      id: payment.id,
      paymentNumber: payment.payment_number,
      partyId: payment.party_id,
      amountMinor: Number(payment.amount_minor),
      baseAmountMinor: Number(payment.base_amount_minor),
      currencyCode: payment.currency_code,
      documentStatus: targetStatus,
    };
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}

/** The documents a settlement settles, for its activity entry and its version. */
function settledDocuments(sqlite: any, config: SettlementConfig, paymentId: string) {
  return sqlite.prepare(`
    SELECT d.${config.documentNumberColumn} AS number, a.foreign_amount_allocated AS amountMinor
    FROM ${config.allocationTable} a INNER JOIN ${config.documentTable} d ON d.id = a.${config.documentIdColumn}
    WHERE a.${config.allocationPaymentIdColumn} = ? ORDER BY 1, 2
  `).all(paymentId) as { number: string; amountMinor: number }[];
}

/**
 * Changes whenever the settlement or what it settles does. An edit form sends
 * back the one it was opened with: saving replaces every allocation, so an
 * older form would undo credit applied since.
 */
export function settlementVersion(sqlite: any, config: SettlementConfig, paymentId: string) {
  const row = sqlite.prepare(`SELECT * FROM ${config.paymentTable} WHERE id = ?`).get(paymentId);
  return createHash("sha256").update(JSON.stringify([row, settledDocuments(sqlite, config, paymentId)])).digest("hex").slice(0, 32);
}

/**
 * Changes a draft or posted settlement. A posted one keeps its number and its
 * currency (a trigger protects that), and its exchange rate while neither the
 * day nor the amount in the account changes: its entry is overwritten (posting-amendment-service.ts), unless it would come
 * out the same, as when only the wording, or in one currency what it settles,
 * changes.
 *
 * What it can't change any more is in settlement-edit-lock.ts, for the form
 * too. Its words are always free, so what changed is looked at first.
 */
export function updateSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
  data: SettlementData,
  options?: {
    /** Throws when the change to a posted one needs an approver; gets the larger of the two base amounts. */
    assertMayChangePosted?: (baseAmountMinor: number) => void;
  },
) {
  if (!sqlite.inTransaction) throw new Error("Editing a settlement must run inside a database transaction.");
  const noun = nounOf(config);
  const label = config.partyType === "customer" ? "Receipt" : "Payment";
  const sourceType = ledgerTypeOf(config);
  const current = sqlite.prepare(`
    SELECT ${config.paymentNumberColumn} AS number, ${config.partyIdColumn} AS party_id, date, bank_account_id, amount_minor,
      currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
      base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, document_status,
      closed_minor, base_closed_minor, closed_as, closed_account_id, closed_document_id
    FROM ${config.paymentTable} WHERE id = ?
  `).get(paymentId) as ClosedRow & {
    number: string; party_id: string; date: string; bank_account_id: string; amount_minor: number;
    currency_code: string; exchange_rate_to_base: string; exchange_rate_date: string; exchange_rate_source: RateSnapshot["exchangeRateSource"];
    base_amount_minor: number; released_carrying_amount_minor: number; realized_fx_amount_minor: number;
    document_status: string;
  } | undefined;
  if (!current) throw new Error(`${label} not found.`);
  if (current.document_status === "void") throw new Error(`A cancelled ${noun} cannot be edited.`);
  if (current.document_status === "pending_approval") throw new Error(`This ${noun} is waiting for approval. Withdraw or reject it to draft before editing.`);
  if (data.version && data.version !== settlementVersion(sqlite, config, paymentId)) refuseChanged(sqlite, paymentId, noun);
  const posted = current.document_status === "posted";

  const base = getBaseCurrency(sqlite);
  if (posted && (data.currencyCode || base.code).toUpperCase() !== current.currency_code) {
    throw new Error(`The currency of a posted ${noun} can't be changed. Delete it and record it again.`);
  }
  const paidBack = posted ? paidBackOf(sqlite, config.partyType, paymentId) : null;
  // The form sends back what it was opened with: only something else is new.
  const minorOf = (value: string | undefined, currencyCode: string) => { try { return value ? parseCurrencyAmountToMinor(value, getCurrency(sqlite, currencyCode, false).minor_unit) : null; } catch { return null; } };
  const sameAmount = minorOf(data.amount, current.currency_code) === current.amount_minor;
  const bankAmountMinor = minorOf(data.bankAmount, base.code);
  const sameBankAmount = bankAmountMinor === null || (sameAmount && bankAmountMinor === current.base_amount_minor);
  const sameTypedRate = !data.exchangeRateToBase || sameRate(data.exchangeRateToBase, current.exchange_rate_to_base);
  const keepsRate = posted && (current.currency_code === base.code || Boolean(paidBack) || (sameBankAmount && sameTypedRate && data.date === current.date));
  if (paidBack && current.currency_code !== base.code && ((sameAmount && !sameBankAmount) || !sameTypedRate)) {
    throw new LinkedError(`${paidBackText(sqlite, { number: current.number, currencyCode: current.currency_code }, paidBack)}, so its exchange rate stays.`, paidBack.links);
  }
  const terms = readSettlementTerms(sqlite, config, posted ? { ...data, currencyCode: current.currency_code } : data, current, keepsRate ? {
    currencyCode: current.currency_code,
    exchangeRateToBase: current.exchange_rate_to_base,
    exchangeRateDate: current.exchange_rate_date,
    exchangeRateSource: current.exchange_rate_source,
    currencyMinorUnit: getCurrency(sqlite, current.currency_code).minor_unit,
    baseCurrencyCode: base.code,
    baseMinorUnit: base.minor_unit,
  } : undefined, posted ? current.bank_account_id : undefined);
  const { partyId, rate, totalAmountMinor } = terms;
  const rateChanged = Number(rate.exchangeRateToBase) !== Number(current.exchange_rate_to_base);
  // Nothing about the money changed: the account keeps to the fil what it showed.
  if (terms.baseTotalMinor === null && sameAmount && !rateChanged) terms.baseTotalMinor = current.base_amount_minor;
  const closeAs = (data.closeAs ?? current.closed_as) || null;
  const before = sqlite.prepare(`
    SELECT id, ${config.documentIdColumn} AS document_id, foreign_amount_allocated AS amount
    FROM ${config.allocationTable} WHERE ${config.allocationPaymentIdColumn} = ?
  `).all(paymentId) as { id: string; document_id: string; amount: number }[];

  const partyChanged = partyId !== current.party_id;
  const bankChanged = data.bankAccountId !== current.bank_account_id || totalAmountMinor !== current.amount_minor || rate.currencyCode !== current.currency_code;
  /** In a dirham account, what the bank shows follows from the rate. */
  const newBaseMinor = terms.baseTotalMinor ?? convertToBase(totalAmountMinor, rate.currencyMinorUnit, base.minor_unit, rate.exchangeRateToBase);
  const bankSees = bankChanged || (terms.inBaseAccount && newBaseMinor !== current.base_amount_minor);
  const moneyChanged = partyChanged || bankChanged || data.date !== current.date || rateChanged || newBaseMinor !== current.base_amount_minor;
  const entered = new Map(terms.rawAllocations.map((row) => [row.invoiceId, parseCurrencyAmountToMinor(row.amount, rate.currencyMinorUnit)]));
  const allocationsChanged = entered.size !== before.length || terms.rawAllocations.length !== entered.size || before.some((row) => entered.get(row.document_id) !== row.amount - (row.document_id === current.closed_document_id ? current.closed_minor : 0)) || closeAs !== current.closed_as || data.closeMostMinor !== undefined;

  if (posted) keepVersion(sqlite, { type: sourceType, id: paymentId, action: "edited" });
  sqlite.prepare(`UPDATE ${config.paymentTable} SET reference = ?, description = ? WHERE id = ?`).run(data.reference || null, data.description || null, paymentId);
  const result = { id: paymentId, paymentNumber: current.number, partyId, documentStatus: current.document_status, currencyCode: rate.currencyCode, amountMinor: totalAmountMinor, before: current };
  if (!moneyChanged && !allocationsChanged) return { ...result, changed: false, amendment: null, settled: null };
  const settledBefore = settledDocuments(sqlite, config, paymentId);

  const closedMonth = posted ? closedMoneyText(sqlite, current.date) : null;
  if (closedMonth) throw new Error(closedMonth);
  assertDateNotLocked(sqlite, data.date, label);
  if (paidBack) {
    const used = [...entered.values()].reduce((sum, amount) => sum + amount, 0);
    const why = partyChanged ? `the ${config.partyType} stays`
      : totalAmountMinor < paidBack.amountMinor ? "the amount can't be lower than that"
      : totalAmountMinor < paidBack.amountMinor + used ? `only ${formatMinor(sqlite, totalAmountMinor - paidBack.amountMinor, rate.currencyCode)} is left for invoices`
      : data.date > paidBack.firstDate ? `the ${noun} can't be dated after ${paidBack.firstNumber}, ${formatDate(paidBack.firstDate)}` : null;
    if (why) throw new LinkedError(`${paidBackText(sqlite, { number: current.number, currencyCode: current.currency_code }, paidBack)}, so ${why}.`, paidBack.links);
  }
  if (posted) assertNotAfterVoidedRefund(sqlite, config.partyType, "payment", paymentId, data.date);
  const cheque = moneyChanged ? chequeLock(sqlite, sourceType, paymentId) : null;
  if (cheque) throw new LinkedError(cheque.text, cheque.links ?? []);

  // The bank knows the day, the account and the amount; who it is from or for, and what it settles, stay free.
  if (posted) releaseStatementMatchesForChange(sqlite, sourceType, paymentId, { accountOrAmount: bankSees, from: current.date, to: data.date });

  sqlite.prepare(`DELETE FROM ${config.allocationTable} WHERE ${config.allocationPaymentIdColumn} = ?`).run(paymentId);
  const kept = closeAs !== "bank_charge" ? null
    : data.keptCharge ?? (current.closed_as === "bank_charge" && current.closed_document_id ? { documentId: current.closed_document_id, minor: current.closed_minor } : null);
  const plan = planSettlement(sqlite, config, { ...data, closeAs: closeAs ?? "" }, terms, paidBack ?? undefined, kept);
  const closed = plan.closing && { ...plan.closing, accountId: plan.closing.as === current.closed_as && current.closed_account_id ? current.closed_account_id : closingAccount(sqlite, plan.closing.as) };
  if (posted && moneyChanged) options?.assertMayChangePosted?.(Math.max(plan.baseAmountMinor, current.base_amount_minor));

  const sideEntries = posted ? settlementFxEntries(sqlite, config, paymentId, before.map((row) => row.id)) : [];
  const sameLedger = !moneyChanged && sideEntries.length === 0
    && plan.baseAmountMinor === current.base_amount_minor && plan.releasedMinor === current.released_carrying_amount_minor
    && plan.realizedFxMinor === current.realized_fx_amount_minor && (closed?.baseMinor ?? 0) === current.base_closed_minor && (closed?.accountId ?? null) === current.closed_account_id && plan.allocations.every((row) => !row.deferredTo || row.realizedFxAmount === 0);
  let amendment: ReturnType<typeof takeBackPosting> | null = null;
  if (posted && !sameLedger) {
    const documentLabel = label.toLowerCase();
    amendment = takeBackPosting(sqlite, { sourceType, documentId: paymentId, documentLabel, documentNumber: current.number });
    for (const entry of sideEntries) removePosting(sqlite, entry.sourceType, entry.documentId, { kept: true });
  }

  sqlite.prepare(`
    UPDATE ${config.paymentTable}
    SET ${config.partyIdColumn} = ?, date = ?, bank_account_id = ?, amount_minor = ?,
      currency_code = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
      base_amount_minor = ?, released_carrying_amount_minor = ?, realized_fx_amount_minor = ?,
      closed_minor = ?, base_closed_minor = ?, closed_as = ?, closed_account_id = ?, closed_document_id = ?
    WHERE id = ?
  `).run(
    partyId, data.date, data.bankAccountId, totalAmountMinor,
    rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
    plan.baseAmountMinor, plan.releasedMinor, plan.realizedFxMinor, ...closedColumns(closed), paymentId,
  );
  insertAllocations(sqlite, config, paymentId, plan.allocations);
  if (amendment) {
    config.postSettlement(sqlite, {
      id: paymentId, number: current.number, partyId, date: data.date, bankAccountId: data.bankAccountId,
      baseAmountMinor: plan.baseAmountMinor, releasedCarryingAmountMinor: plan.releasedMinor, realizedFxAmountMinor: plan.realizedFxMinor, closed,
    });
    postDeferredAllocationFx(sqlite, config, { paymentNumber: current.number, partyId }, plan.allocations);
  }
  return { ...result, changed: true, amendment, settled: allocationsChanged ? { before: settledBefore, after: settledDocuments(sqlite, config, paymentId) } : null };
}

/** Live exchange-difference entries beside the settlement's own: of credit applied later, and of allocations taken off again. */
function settlementFxEntries(sqlite: any, config: SettlementConfig, paymentId: string, allocationIds: string[]) {
  const applied = creditAllocationSourceType(config);
  const removed = refundSql(config).removalSourceType;
  const live = sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_type = ? AND source_id = ?");
  const removals = sqlite.prepare("SELECT id FROM credit_allocation_removals WHERE side = ? AND source_kind = 'payment' AND source_id = ?").all(config.partyType, paymentId) as { id: string }[];
  return [
    ...allocationIds.map((documentId) => ({ sourceType: applied as AmendableSourceType, documentId })),
    ...removals.map((row) => ({ sourceType: removed as AmendableSourceType, documentId: row.id })),
  ].filter((entry) => live.get(entry.sourceType, entry.documentId));
}

export function deleteDraftSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
) {
  const execute = () => {
    const payment = sqlite.prepare(`
      SELECT id, ${config.paymentNumberColumn} AS payment_number, ${config.partyIdColumn} AS party_id, document_status
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as {
      id: string;
      payment_number: string;
      party_id: string;
      document_status: string;
    } | undefined;
    if (!payment) throw new Error("Settlement record not found.");
    if (payment.document_status !== "draft") {
      throw new Error("Only draft records can be deleted.");
    }
    const sourceType = config.partyType === "customer" ? "receipt" : "supplier_payment";
    const hasJournals = sqlite.prepare(`
      SELECT 1 FROM journal_entries WHERE source_id = ? AND source_type IN (?, ?) LIMIT 1
    `).get(paymentId, sourceType, `${sourceType}_void`);
    if (hasJournals) {
      throw new Error("Cannot delete a settlement that already has ledger entries.");
    }
    sqlite.prepare(`DELETE FROM ${config.allocationTable} WHERE ${config.allocationPaymentIdColumn} = ?`).run(paymentId);
    sqlite.prepare(`DELETE FROM ${config.paymentTable} WHERE id = ? AND document_status = 'draft'`).run(paymentId);
    return {
      id: payment.id,
      paymentNumber: payment.payment_number,
      partyId: payment.party_id,
    };
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}

function creditAllocationSourceType(config: Pick<SettlementConfig, "partyType">) {
  return config.partyType === "customer" ? "receipt_credit_allocation" : "supplier_payment_credit_allocation";
}

/**
 * Applying an unallocated receipt/payment to a foreign-currency document later
 * releases the document's carrying amount while the credit was booked at the
 * payment's rate. The base difference is realized FX and must move between the
 * AR/AP control account and FX gain/loss, or the ledger drifts from the
 * subledger. Customer: positive = gain (Dr AR / Cr gain). Supplier: positive =
 * loss (Dr loss / Cr AP).
 */
/** Where a party's refunds of payment credit are kept. */
function refundSql(config: Pick<SettlementConfig, "partyType">) {
  return config.partyType === "customer"
    ? { table: REFUND_LINES.customer, paymentColumn: "receipt_id", removalSourceType: "receipt_allocation_removal" }
    : { table: REFUND_LINES.supplier, paymentColumn: "supplier_payment_id", removalSourceType: "supplier_payment_allocation_removal" };
}

/**
 * Journal lines for the realized FX of applying credit to a document.
 * Customer: positive = gain (Dr AR / Cr gain). Supplier: positive = loss
 * (Dr loss / Cr AP). In both cases the control account moves by the
 * subledger change (credit consumed at its base less the carrying released),
 * so a gain debits the control account. Swap debit and credit to undo them.
 */
export function creditAllocationFxLines(
  sqlite: any,
  config: Pick<SettlementConfig, "partyType">,
  input: { paymentNumber: string; partyId: string; documentNumber: string; realizedFxMinor: number; description?: string },
) {
  const settings = sqlite.prepare(`
    SELECT accounts_receivable_account_id, accounts_payable_account_id,
      realized_fx_gain_account_id, realized_fx_loss_account_id
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as {
    accounts_receivable_account_id: string | null;
    accounts_payable_account_id: string | null;
    realized_fx_gain_account_id: string | null;
    realized_fx_loss_account_id: string | null;
  } | undefined;
  const controlAccountId = config.partyType === "customer"
    ? settings?.accounts_receivable_account_id
    : settings?.accounts_payable_account_id;
  if (!controlAccountId) {
    throw new Error(`${config.partyType === "customer" ? "Accounts receivable" : "Accounts payable"} account is not configured.`);
  }
  if (!settings?.realized_fx_gain_account_id || !settings.realized_fx_loss_account_id) {
    throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
  }
  const amount = Math.abs(input.realizedFxMinor);
  const isGain = config.partyType === "customer" ? input.realizedFxMinor > 0 : input.realizedFxMinor < 0;
  const description = input.description ?? `Realized FX on applying ${input.paymentNumber} to ${input.documentNumber}`;
  const party = config.partyType === "customer" ? { customerId: input.partyId } : { supplierId: input.partyId };
  const controlIsDebit = isGain;
  return [
    {
      accountId: controlAccountId,
      description,
      debitMinor: controlIsDebit ? amount : 0,
      creditMinor: controlIsDebit ? 0 : amount,
      ...party,
      reference: input.paymentNumber,
    },
    {
      accountId: isGain ? settings.realized_fx_gain_account_id : settings.realized_fx_loss_account_id,
      description,
      debitMinor: controlIsDebit ? 0 : amount,
      creditMinor: controlIsDebit ? amount : 0,
      reference: input.paymentNumber,
    },
  ];
}

/**
 * Applying an unallocated receipt/payment to a foreign-currency document later
 * releases the document's carrying amount while the credit was booked at the
 * payment's rate. The base difference is realized FX and must move between the
 * AR/AP control account and FX gain/loss, or the ledger drifts from the
 * subledger.
 */
export function postCreditAllocationFx(
  sqlite: any,
  config: Pick<SettlementConfig, "partyType">,
  input: { allocationId: string; paymentNumber: string; partyId: string; documentNumber: string; date: string; realizedFxMinor: number },
  sourceType?: string,
) {
  if (input.realizedFxMinor === 0) return;
  const lines = creditAllocationFxLines(sqlite, config, input);
  postTransaction(sqlite, {
    sourceType: sourceType ?? creditAllocationSourceType(config),
    sourceId: input.allocationId,
    date: input.date,
    description: lines[0].description,
    lines,
  });
}

/** Of an allocation's exchange difference, what is booked in an entry of its own beside the receipt or payment; the rest is in the payment's entry. */
export function allocationFxBeside(sqlite: Database.Database, config: Pick<SettlementConfig, "partyType">, allocationId: string): number {
  const { partyColumn } = sideSql[config.partyType];
  const row = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS net FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id AND jl.${partyColumn} IS NOT NULL
    WHERE je.source_type = ? AND je.source_id = ?
  `).get(creditAllocationSourceType(config), allocationId) as { net: number };
  return config.partyType === "customer" ? row.net : 0 - row.net;
}

export function applySettlementCredit(
  sqlite: any,
  config: SettlementConfig,
  data: {
    paymentId: string;
    documentId: string;
    amount: string | number;
  },
) {
  const execute = () => {
    const payment = sqlite.prepare(`
      SELECT id, ${config.paymentNumberColumn} AS payment_number, ${config.partyIdColumn} AS party_id,
        amount_minor, base_amount_minor, closed_minor, base_closed_minor, currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        document_status, date
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(data.paymentId) as any;
    if (!payment) throw new Error("It is gone. Load the page again.");
    if (payment.document_status !== "posted") throw new Error(`Only what is unused on a posted ${nounOf(config)} can be used.`);

    // Credit still on this payment: amount less allocations and posted refunds.
    const refunds = refundSql(config);
    const currentAllocated = sqlite.prepare(`
      SELECT COALESCE(SUM(foreign_amount_allocated), 0) AS total_allocated,
        COALESCE(SUM(COALESCE(settlement_base_amount, base_carrying_amount_released, amount_minor)), 0) AS base_allocated,
        COALESCE((SELECT SUM(amount_minor) FROM ${refunds.table} WHERE ${refunds.paymentColumn} = ? AND document_status = 'posted'), 0) AS total_refunded,
        COALESCE((SELECT SUM(released_carrying_amount_minor) FROM ${refunds.table} WHERE ${refunds.paymentColumn} = ? AND document_status = 'posted'), 0) AS base_refunded
      FROM ${config.allocationTable}
      WHERE ${config.allocationPaymentIdColumn} = ?
    `).get(data.paymentId, data.paymentId, data.paymentId) as { total_allocated: number; base_allocated: number; total_refunded: number; base_refunded: number };

    const availableCredit = payment.amount_minor + payment.closed_minor - currentAllocated.total_allocated - currentAllocated.total_refunded;
    if (availableCredit <= 0) throw new Error(`Nothing of ${payment.payment_number} is unused.`);

    const rate = storedRateSnapshot(sqlite, {
      currencyCode: payment.currency_code,
      exchangeRateToBase: payment.exchange_rate_to_base,
      exchangeRateDate: payment.exchange_rate_date,
      exchangeRateSource: payment.exchange_rate_source,
    });

    const allocAmountMinor =
      typeof data.amount === "number"
        ? Math.round(data.amount)
        : parseCurrencyAmountToMinor(data.amount, rate.currencyMinorUnit);
    if (allocAmountMinor <= 0) throw new Error("Amount must be greater than zero.");
    if (allocAmountMinor > availableCredit) {
      throw new Error(`Only ${formatMinor(sqlite, availableCredit, payment.currency_code)} of ${payment.payment_number} is unused.`);
    }

    const invoice = sqlite.prepare(`
      SELECT id, currency_code, invoice_date, ${config.documentNumberColumn} AS doc_number
      FROM ${config.documentTable}
      WHERE id = ? AND ${config.partyIdColumn} = ? AND document_status = 'posted'
    `).get(data.documentId, payment.party_id) as any;
    if (!invoice) throw new Error("Invoice not found or not posted.");

    if (invoice.currency_code !== payment.currency_code) {
      throw new Error(`${payment.payment_number} is in ${payment.currency_code} and ${invoice.doc_number} in ${invoice.currency_code}.`);
    }

    // The application happens when both documents exist: date it on the later
    // one, and that date (not the payment's) must be open.
    const allocationDate = String(invoice.invoice_date) > String(payment.date) ? String(invoice.invoice_date) : String(payment.date);
    assertDateNotLocked(sqlite, allocationDate, "Credit allocation");

    const open = getOpenState(sqlite, config, invoice.id);
    if (!open || open.foreign_open_minor <= 0) {
      throw new Error(`Invoice ${invoice.doc_number} is already fully settled.`);
    }
    if (allocAmountMinor > open.foreign_open_minor) {
      throw new Error(`Only ${formatMinor(sqlite, open.foreign_open_minor, invoice.currency_code)} is still due on ${invoice.doc_number}.`);
    }

    const documentSide = calculateSettlementAllocation({
      foreignAmountAllocated: allocAmountMinor,
      foreignOpenBefore: open.foreign_open_minor,
      baseCarryingBefore: open.base_carrying_minor,
      rate,
    });
    // The credit is consumed in proportion to what is left of it (in base), not
    // re-converted at the payment rate: after refunds or removed allocations the
    // re-converted pieces would no longer add up to the credit's base value.
    const availableBase = Number(payment.base_amount_minor) + Number(payment.base_closed_minor) - currentAllocated.base_allocated - currentAllocated.base_refunded;
    const settlementBaseAmount = availableBase > 0
      ? proportionalCarryingRelease(allocAmountMinor, availableCredit, availableBase)
      : documentSide.settlementBaseAmount;
    const allocationCalc = {
      ...documentSide,
      settlementBaseAmount,
      realizedFxAmount: settlementBaseAmount - documentSide.baseCarryingAmountReleased,
    };

    // One row per payment and document: what it is used for already gets larger, and so does the exchange
    // difference booked beside it. One booked in the payment's own entry stays there; this adds the new part's.
    const existing = sqlite.prepare(`SELECT id FROM ${config.allocationTable} WHERE ${config.allocationPaymentIdColumn} = ? AND ${config.documentIdColumn} = ?`)
      .get(payment.id, invoice.id) as { id: string } | undefined;
    const allocId = existing?.id ?? randomUUID();
    let besideMinor = 0;
    if (existing) {
      sqlite.prepare(`
        UPDATE ${config.allocationTable} SET amount_minor = amount_minor + ?, foreign_amount_allocated = foreign_amount_allocated + ?,
          base_carrying_amount_released = base_carrying_amount_released + ?,
          settlement_base_amount = COALESCE(settlement_base_amount, base_carrying_amount_released) + ?, realized_fx_amount = realized_fx_amount + ?
        WHERE id = ?
      `).run(allocAmountMinor, allocationCalc.foreignAmountAllocated, allocationCalc.baseCarryingAmountReleased, allocationCalc.settlementBaseAmount, allocationCalc.realizedFxAmount, allocId);
      if (allocationCalc.realizedFxAmount !== 0) {
        besideMinor = allocationFxBeside(sqlite, config, allocId);
        if (besideMinor !== 0) removePosting(sqlite, creditAllocationSourceType(config), allocId);
      }
    } else {
      sqlite.prepare(`
        INSERT INTO ${config.allocationTable} (
          id, ${config.allocationPaymentIdColumn}, ${config.documentIdColumn}, amount_minor, foreign_amount_allocated,
          base_carrying_amount_released, settlement_base_amount, realized_fx_amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        allocId, payment.id, invoice.id, allocAmountMinor, allocationCalc.foreignAmountAllocated,
        allocationCalc.baseCarryingAmountReleased, allocationCalc.settlementBaseAmount, allocationCalc.realizedFxAmount
      );
    }

    postCreditAllocationFx(sqlite, config, {
      allocationId: allocId,
      paymentNumber: payment.payment_number,
      partyId: payment.party_id,
      documentNumber: invoice.doc_number,
      date: allocationDate,
      realizedFxMinor: besideMinor + allocationCalc.realizedFxAmount,
    });

    return { ok: true, allocationId: allocId, allocatedMinor: allocAmountMinor };
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}

/** What History says of a receipt or payment the bank took back. */
const CAME_BACK = "It came back from the bank";
export type VoidOptions = { day?: string; cameBack?: boolean };

/** `options.day`: when it leaves the books (void-day-service.ts). `cameBack`: the bank took the money back, so its cheque bounced. */
export function voidSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string,
  options: VoidOptions = {},
) {
  const execute = () => {
    const now = new Date().toISOString();
    
    const payment = sqlite.prepare(`
      SELECT ${config.paymentNumberColumn} AS payment_number, document_status, date, currency_code
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as any;
    if (!payment) throw new Error("Payment not found.");
    if (payment.document_status !== "posted") {
      throw new Error("Only a posted payment can be cancelled.");
    }
    const type = config.partyType === "customer" ? "receipt" : "supplier_payment";
    const source = { type, id: paymentId, date: String(payment.date) };
    const day = chosenVoidDay(sqlite, source, options.day, options.cameBack);

    const refunds = refundSql(config);
    const paidBack = paidBackOf(sqlite, config.partyType, paymentId);
    if (paidBack) throw new LinkedError(`${paidBackText(sqlite, { number: payment.payment_number, currencyCode: payment.currency_code }, paidBack)}. Delete the refund${paidBack.links.length === 1 ? "" : "s"} first.`, paidBack.links);

    // On another day the bank keeps what it showed on its own.
    if (!day.stays) releaseStatementMatchesForSource(sqlite, type, paymentId);

    keepVersion(sqlite, { type, id: paymentId, action: "voided", ...(options.cameBack ? { reason: CAME_BACK } : {}) });
    takeOutOfBooks(sqlite, source, day);

    // Reverse realized FX booked when this payment's credit was later applied.
    const creditFxEntries = sqlite.prepare(`
      SELECT je.source_id FROM journal_entries je
      INNER JOIN ${config.allocationTable} a ON a.id = je.source_id
      WHERE je.source_type = ? AND a.${config.allocationPaymentIdColumn} = ?
    `).all(creditAllocationSourceType(config), paymentId) as { source_id: string }[];
    for (const entry of creditFxEntries) {
      takeOutBeside(sqlite, creditAllocationSourceType(config), entry.source_id, day);
    }

    // Undo the FX counter-entries posted when allocations were removed from it.
    const removalEntries = sqlite.prepare(`
      SELECT r.id FROM credit_allocation_removals r
      INNER JOIN journal_entries je ON je.source_type = ? AND je.source_id = r.id
      WHERE r.side = ? AND r.source_kind = 'payment' AND r.source_id = ?
    `).all(refunds.removalSourceType, config.partyType, paymentId) as { id: string }[];
    for (const entry of removalEntries) {
      takeOutBeside(sqlite, refunds.removalSourceType, entry.id, day);
    }

    sqlite.prepare(`
      UPDATE ${config.paymentTable}
      SET document_status = 'void', voided_at = ?
      WHERE id = ?
    `).run(now, paymentId);

    // A cheque cleared into this payment is no longer cleared: it bounced, or it
    // goes back to deposited (to be cleared again or recorded as bounced).
    const chequeColumn = config.partyType === "customer" ? "receipt_id" : "supplier_payment_id";
    sqlite.prepare(`
      UPDATE post_dated_cheques
      SET status = CASE WHEN ? THEN 'bounced' WHEN direction = 'payable' THEN 'held' ELSE 'deposited' END, cleared_at = NULL, ${chequeColumn} = NULL, updated_at = ?,
        bounced_at = COALESCE(?, bounced_at), bounce_reason = COALESCE(?, bounce_reason)
      WHERE ${chequeColumn} = ? AND status = 'cleared'
    `).run(options.cameBack ? 1 : 0, now, options.cameBack ? day.day : null, options.cameBack ? CAME_BACK : null, paymentId);
    return day;
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}
