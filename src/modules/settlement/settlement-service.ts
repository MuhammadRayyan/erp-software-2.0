import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { allocateDocumentNumber, assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { postTransaction, reverseTransaction } from "@/modules/accounting/services/posting-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { parseCurrencyAmountToMinor, convertToBase } from "@/modules/currency/conversion";
import { calculateSettlementAllocation } from "@/modules/currency/settlement";
import { resolveRateSnapshot } from "@/modules/currency/validation";
import { getBaseCurrency } from "@/modules/currency/currency";
import { releaseStatementMatchesForSource } from "@/modules/banking/matching-service";
import { assertBankAcceptsCurrency, ledgerBankCurrency } from "@/modules/banking/bank-currency";
import { getBusinessTodayIso } from "@/core/format";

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
export type SettlementPostingPayload = {
  id: string;
  number: string;
  partyId: string;
  date: string;
  bankAccountId: string;
  baseAmountMinor: number;
  releasedCarryingAmountMinor: number;
  realizedFxAmountMinor: number;
};

export function getOpenState(sqlite: any, config: SettlementConfig, invoiceId: string) {
  return sqlite.prepare(config.openAmountExpr).get(invoiceId) as {
    foreign_open_minor: number;
    base_carrying_minor: number;
  };
}

export function createSettlement(
  sqlite: any,
  config: SettlementConfig,
  data: any,
  userId: string,
  options?: { resolveStatus?: (baseAmountMinor: number) => "posted" | "pending_approval" },
) {
  const execute = () => {
    const id = randomUUID();
    const now = new Date().toISOString();

    assertDateNotLocked(sqlite, data.date, config.partyType === "customer" ? "Receipt" : "Payment");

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
    if (!currencyCode && rawAllocations.length > 0) {
      const firstDoc = sqlite.prepare(
        `SELECT currency_code FROM ${config.documentTable} WHERE id = ?`
      ).get(rawAllocations[0].invoiceId) as { currency_code: string } | undefined;
      currencyCode = firstDoc ? firstDoc.currency_code : baseCur.code;
    } else if (!currencyCode) {
      const bankCurrency = ledgerBankCurrency(sqlite, data.bankAccountId);
      currencyCode = bankCurrency.isBase ? party.default_currency_code || baseCur.code : bankCurrency.code;
    }
    // A foreign-currency bank only moves its own currency (the settlement amount
    // is then also the bank amount); a base bank may still settle any currency.
    assertBankAcceptsCurrency(sqlite, data.bankAccountId, currencyCode,
      config.partyType === "customer" ? "receive payments" : "make payments");

    const rate = resolveRateSnapshot(sqlite, {
      currencyCode,
      exchangeRateToBase: data.exchangeRateToBase,
      exchangeRateDate: data.exchangeRateDate,
      exchangeRateSource: data.exchangeRateSource,
      relevantDate: data.date,
      enforceVatPolicy: false,
    });

    const totalAmountMinor = parseCurrencyAmountToMinor(data.amount, rate.currencyMinorUnit);
    if (totalAmountMinor <= 0) {
      throw new Error("Settlement amount must be greater than zero.");
    }

    let sumAllocatedForeign = 0;
    let sumBaseCarryingReleased = 0;
    let sumSettlementBase = 0;
    let sumRealizedFx = 0;

    const allocationsToInsert: Array<{
      documentId: string;
      amountMinor: number;
      foreignAmountAllocated: number;
      baseCarryingAmountReleased: number;
      settlementBaseAmount: number;
      realizedFxAmount: number;
    }> = [];

    for (const alloc of rawAllocations) {
      const docId = alloc.invoiceId;
      const invoice = sqlite.prepare(`
        SELECT id, currency_code, ${config.documentNumberColumn} AS doc_number
        FROM ${config.documentTable}
        WHERE id = ? AND ${config.partyIdColumn} = ? AND document_status = 'posted'
      `).get(docId, partyId) as any;
      if (!invoice) throw new Error("Invoice not found or not posted.");

      if (invoice.currency_code !== rate.currencyCode) {
        const typeLabel = config.partyType === "customer" ? "Receipt" : "Payment";
        throw new Error(`This ${rate.currencyCode} ${typeLabel} can only allocate ${rate.currencyCode} invoices.`);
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
        throw new Error("Allocation amount must be greater than zero.");
      }

      if (allocAmountMinor > open.foreign_open_minor) {
        throw new Error(
          config.partyType === "customer"
            ? `Receipt allocation cannot exceed the invoice balance.`
            : `Payment amount exceeds the selected payable.`
        );
      }

      const allocationCalc = calculateSettlementAllocation({
        foreignAmountAllocated: allocAmountMinor,
        foreignOpenBefore: open.foreign_open_minor,
        baseCarryingBefore: open.base_carrying_minor,
        rate,
      });

      sumAllocatedForeign += allocAmountMinor;
      sumBaseCarryingReleased += allocationCalc.baseCarryingAmountReleased;
      sumSettlementBase += allocationCalc.settlementBaseAmount;
      sumRealizedFx += allocationCalc.realizedFxAmount;

      allocationsToInsert.push({
        documentId: invoice.id,
        amountMinor: allocAmountMinor,
        foreignAmountAllocated: allocationCalc.foreignAmountAllocated,
        baseCarryingAmountReleased: allocationCalc.baseCarryingAmountReleased,
        settlementBaseAmount: allocationCalc.settlementBaseAmount,
        realizedFxAmount: allocationCalc.realizedFxAmount,
      });
    }

    if (sumAllocatedForeign > totalAmountMinor) {
      throw new Error(
        config.partyType === "customer"
          ? "Total allocated to invoices exceeds the receipt amount."
          : "Total allocated to payables exceeds the payment amount."
      );
    }

    const unallocatedForeign = totalAmountMinor - sumAllocatedForeign;
    if (unallocatedForeign > 0) {
      const unallocatedBase = convertToBase(
        unallocatedForeign,
        rate.currencyMinorUnit,
        baseCur.minor_unit,
        rate.exchangeRateToBase,
      );
      sumSettlementBase += unallocatedBase;
      sumBaseCarryingReleased += unallocatedBase;
    }

    const targetStatus: "posted" | "pending_approval" = options?.resolveStatus
      ? options.resolveStatus(sumSettlementBase)
      : "posted";

    // D1: a receipt or payment gets its number when posted; one awaiting approval carries a draft reference.
    const numberKind = config.partyType === "customer" ? "receipt" : "supplierPayment";
    const paymentNumber = allocateDocumentNumber(sqlite, numberKind, targetStatus === "posted");

    sqlite.prepare(`
      INSERT INTO ${config.paymentTable} (
        id, ${config.paymentNumberColumn}, ${config.partyIdColumn}, date, bank_account_id, amount_minor,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
        reference, description, document_status, created_by, created_at,
        posted_at, voided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      id, paymentNumber, partyId, data.date, data.bankAccountId, totalAmountMinor,
      rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
      sumSettlementBase, sumBaseCarryingReleased, sumRealizedFx,
      data.reference || null, data.description || null, targetStatus, userId, now,
      targetStatus === "posted" ? now : null
    );
    if (targetStatus !== "posted") {
      sqlite.prepare(`UPDATE ${config.paymentTable} SET draft_number = ? WHERE id = ?`).run(paymentNumber, id);
    }

    for (const item of allocationsToInsert) {
      sqlite.prepare(`
        INSERT INTO ${config.allocationTable} (
          id, ${config.allocationPaymentIdColumn}, ${config.documentIdColumn}, amount_minor, foreign_amount_allocated,
          base_carrying_amount_released, settlement_base_amount, realized_fx_amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), id, item.documentId, item.amountMinor, item.foreignAmountAllocated,
        item.baseCarryingAmountReleased, item.settlementBaseAmount, item.realizedFxAmount
      );
    }

    if (targetStatus === "posted") {
      config.postSettlement(sqlite, {
        id,
        number: paymentNumber,
        partyId,
        date: data.date,
        bankAccountId: data.bankAccountId,
        baseAmountMinor: sumSettlementBase,
        releasedCarryingAmountMinor: sumBaseCarryingReleased,
        realizedFxAmountMinor: sumRealizedFx,
      });
    }

    const firstInvoiceId = allocationsToInsert[0]?.documentId || data.invoiceId || data.purchaseInvoiceId;
    return {
      id,
      invoiceId: firstInvoiceId,
      partyId,
      unallocatedMinor: unallocatedForeign,
      amountMinor: totalAmountMinor,
      baseAmountMinor: sumSettlementBase,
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
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as any;

    if (!payment) throw new Error("Settlement record not found.");
    if (payment.document_status === "posted") return;
    if (payment.document_status !== "pending_approval" && payment.document_status !== "draft") {
      throw new Error(`Cannot post settlement in "${payment.document_status}" status.`);
    }

    assertDateNotLocked(sqlite, payment.date, config.partyType === "customer" ? "Receipt" : "Payment");

    // Re-verify planned allocations against current open balances and
    // recompute the carrying release: other settlements may have posted since
    // this one was created, which changes each document's carrying amount.
    const plannedAllocations = sqlite.prepare(`
      SELECT id, ${config.documentIdColumn} AS document_id, foreign_amount_allocated,
        base_carrying_amount_released, settlement_base_amount
      FROM ${config.allocationTable}
      WHERE ${config.allocationPaymentIdColumn} = ?
    `).all(paymentId) as {
      id: string;
      document_id: string;
      foreign_amount_allocated: number;
      base_carrying_amount_released: number;
      settlement_base_amount: number;
    }[];

    const rate = resolveRateSnapshot(sqlite, {
      currencyCode: payment.currency_code,
      exchangeRateToBase: payment.exchange_rate_to_base,
      exchangeRateDate: payment.exchange_rate_date,
      exchangeRateSource: payment.exchange_rate_source,
      relevantDate: payment.date,
      enforceVatPolicy: false,
    });
    let releasedDelta = 0;
    let fxDelta = 0;
    const updateAllocation = sqlite.prepare(`
      UPDATE ${config.allocationTable}
      SET base_carrying_amount_released = ?, settlement_base_amount = ?, realized_fx_amount = ?
      WHERE id = ?
    `);
    for (const alloc of plannedAllocations) {
      const open = getOpenState(sqlite, config, alloc.document_id);
      if (!open || alloc.foreign_amount_allocated > open.foreign_open_minor) {
        throw new Error("A linked invoice no longer has enough open balance for this allocation.");
      }
      const recalculated = calculateSettlementAllocation({
        foreignAmountAllocated: alloc.foreign_amount_allocated,
        foreignOpenBefore: open.foreign_open_minor,
        baseCarryingBefore: open.base_carrying_minor,
        rate,
      });
      releasedDelta += recalculated.baseCarryingAmountReleased - alloc.base_carrying_amount_released;
      fxDelta += recalculated.realizedFxAmount - (alloc.settlement_base_amount - alloc.base_carrying_amount_released);
      updateAllocation.run(
        recalculated.baseCarryingAmountReleased,
        recalculated.settlementBaseAmount,
        recalculated.realizedFxAmount,
        alloc.id,
      );
    }
    if (releasedDelta !== 0 || fxDelta !== 0) {
      payment.released_carrying_amount_minor += releasedDelta;
      payment.realized_fx_amount_minor += fxDelta;
      sqlite.prepare(`
        UPDATE ${config.paymentTable}
        SET released_carrying_amount_minor = ?, realized_fx_amount_minor = ?
        WHERE id = ?
      `).run(payment.released_carrying_amount_minor, payment.realized_fx_amount_minor, paymentId);
    }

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
    });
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
      const plannedAllocations = sqlite.prepare(`
        SELECT ${config.documentIdColumn} AS document_id, foreign_amount_allocated
        FROM ${config.allocationTable}
        WHERE ${config.allocationPaymentIdColumn} = ?
      `).all(paymentId) as { document_id: string; foreign_amount_allocated: number }[];
      for (const alloc of plannedAllocations) {
        const open = getOpenState(sqlite, config, alloc.document_id);
        if (!open || alloc.foreign_amount_allocated > open.foreign_open_minor) {
          throw new Error("A linked invoice no longer has enough open balance for this allocation.");
        }
      }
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
export function postCreditAllocationFx(
  sqlite: any,
  config: Pick<SettlementConfig, "partyType">,
  input: { allocationId: string; paymentNumber: string; partyId: string; documentNumber: string; date: string; realizedFxMinor: number },
  sourceType?: string,
) {
  if (input.realizedFxMinor === 0) return;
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
    throw new Error(`${config.partyType === "customer" ? "Accounts Receivable" : "Accounts Payable"} account is not configured.`);
  }
  if (!settings?.realized_fx_gain_account_id || !settings.realized_fx_loss_account_id) {
    throw new Error("Realized FX Gain/Loss accounts are not configured.");
  }
  const amount = Math.abs(input.realizedFxMinor);
  const isGain = config.partyType === "customer" ? input.realizedFxMinor > 0 : input.realizedFxMinor < 0;
  const description = `Realized FX on applying ${input.paymentNumber} to ${input.documentNumber}`;
  const party = config.partyType === "customer" ? { customerId: input.partyId } : { supplierId: input.partyId };
  const controlIsDebit = config.partyType === "customer" ? isGain : !isGain;
  postTransaction(sqlite, {
    sourceType: sourceType ?? creditAllocationSourceType(config),
    sourceId: input.allocationId,
    date: input.date,
    description,
    lines: [
      {
        accountId: controlAccountId,
        description,
        ...(controlIsDebit ? { debitMinor: amount } : { creditMinor: amount }),
        ...party,
        reference: input.paymentNumber,
      },
      {
        accountId: isGain ? settings.realized_fx_gain_account_id : settings.realized_fx_loss_account_id,
        description,
        ...(controlIsDebit ? { creditMinor: amount } : { debitMinor: amount }),
        reference: input.paymentNumber,
      },
    ],
  });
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
        amount_minor, currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        document_status, date
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(data.paymentId) as any;
    if (!payment) throw new Error("Payment record not found.");
    if (payment.document_status !== "posted") throw new Error("Only posted payments can be allocated.");
    assertDateNotLocked(sqlite, payment.date, "Credit allocation");

    // Calculate current allocated total for this payment
    const currentAllocated = sqlite.prepare(`
      SELECT COALESCE(SUM(foreign_amount_allocated), 0) AS total_allocated
      FROM ${config.allocationTable}
      WHERE ${config.allocationPaymentIdColumn} = ?
    `).get(data.paymentId) as { total_allocated: number };

    const availableCredit = payment.amount_minor - currentAllocated.total_allocated;
    if (availableCredit <= 0) throw new Error("No unallocated credit available on this payment.");

    const rate = resolveRateSnapshot(sqlite, {
      currencyCode: payment.currency_code,
      exchangeRateToBase: payment.exchange_rate_to_base,
      exchangeRateDate: payment.exchange_rate_date,
      exchangeRateSource: payment.exchange_rate_source,
      relevantDate: payment.date,
      enforceVatPolicy: false,
    });

    const allocAmountMinor =
      typeof data.amount === "number"
        ? Math.round(data.amount)
        : parseCurrencyAmountToMinor(data.amount, rate.currencyMinorUnit);
    if (allocAmountMinor <= 0) throw new Error("Allocation amount must be greater than zero.");
    if (allocAmountMinor > availableCredit) {
      throw new Error("Allocation amount exceeds available unallocated credit.");
    }

    const invoice = sqlite.prepare(`
      SELECT id, currency_code, invoice_date, ${config.documentNumberColumn} AS doc_number
      FROM ${config.documentTable}
      WHERE id = ? AND ${config.partyIdColumn} = ? AND document_status = 'posted'
    `).get(data.documentId, payment.party_id) as any;
    if (!invoice) throw new Error("Invoice not found or not posted.");

    if (invoice.currency_code !== payment.currency_code) {
      throw new Error(`Cannot allocate ${payment.currency_code} credit to a ${invoice.currency_code} invoice.`);
    }

    const open = getOpenState(sqlite, config, invoice.id);
    if (!open || open.foreign_open_minor <= 0) {
      throw new Error(`Invoice ${invoice.doc_number} is already fully settled.`);
    }
    if (allocAmountMinor > open.foreign_open_minor) {
      throw new Error(`Allocation amount exceeds invoice ${invoice.doc_number} balance.`);
    }

    const allocationCalc = calculateSettlementAllocation({
      foreignAmountAllocated: allocAmountMinor,
      foreignOpenBefore: open.foreign_open_minor,
      baseCarryingBefore: open.base_carrying_minor,
      rate,
    });

    const allocId = randomUUID();
    sqlite.prepare(`
      INSERT INTO ${config.allocationTable} (
        id, ${config.allocationPaymentIdColumn}, ${config.documentIdColumn}, amount_minor, foreign_amount_allocated,
        base_carrying_amount_released, settlement_base_amount, realized_fx_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      allocId, payment.id, invoice.id, allocAmountMinor, allocationCalc.foreignAmountAllocated,
      allocationCalc.baseCarryingAmountReleased, allocationCalc.settlementBaseAmount, allocationCalc.realizedFxAmount
    );

    // The application happens when both documents exist: date it on the later one.
    const allocationDate = String(invoice.invoice_date) > String(payment.date) ? String(invoice.invoice_date) : String(payment.date);
    postCreditAllocationFx(sqlite, config, {
      allocationId: allocId,
      paymentNumber: payment.payment_number,
      partyId: payment.party_id,
      documentNumber: invoice.doc_number,
      date: allocationDate,
      realizedFxMinor: allocationCalc.realizedFxAmount,
    });

    return { ok: true, allocationId: allocId, allocatedMinor: allocAmountMinor };
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}

export function voidSettlement(
  sqlite: any,
  config: SettlementConfig,
  paymentId: string
) {
  const execute = () => {
    const now = new Date().toISOString();
    
    const payment = sqlite.prepare(`
      SELECT ${config.paymentNumberColumn} AS payment_number, document_status, date
      FROM ${config.paymentTable}
      WHERE id = ?
    `).get(paymentId) as any;
    if (!payment) throw new Error("Payment not found.");
    if (payment.document_status !== "posted") {
      throw new Error("Only a posted payment can be reversed.");
    }
    assertDateNotLocked(sqlite, payment.date, config.partyType === "customer" ? "Receipt void" : "Payment void");
    assertDateNotLocked(sqlite, getBusinessTodayIso(), config.partyType === "customer" ? "Receipt void" : "Payment void");

    releaseStatementMatchesForSource(sqlite, config.partyType === "customer" ? "receipt" : "supplier_payment", paymentId,
      "Cannot reverse a payment included in a completed bank reconciliation.");

    reverseTransaction(sqlite, {
      originalSourceType: config.partyType === "customer" ? "receipt" : "supplier_payment",
      originalSourceId: paymentId,
      reversalSourceType: config.partyType === "customer" ? "receipt_void" : "supplier_payment_void",
      reversalSourceId: paymentId,
      date: getBusinessTodayIso(),
      description: `Reverse ${config.partyType === "customer" ? "Receipt" : "Payment"} ${payment.payment_number}`,
    });

    // Reverse realized FX booked when this payment's credit was later applied.
    const creditFxEntries = sqlite.prepare(`
      SELECT je.source_id FROM journal_entries je
      INNER JOIN ${config.allocationTable} a ON a.id = je.source_id
      WHERE je.source_type = ? AND a.${config.allocationPaymentIdColumn} = ?
    `).all(creditAllocationSourceType(config), paymentId) as { source_id: string }[];
    for (const entry of creditFxEntries) {
      reverseTransaction(sqlite, {
        originalSourceType: creditAllocationSourceType(config),
        originalSourceId: entry.source_id,
        reversalSourceType: `${creditAllocationSourceType(config)}_void`,
        reversalSourceId: entry.source_id,
        date: getBusinessTodayIso(),
        description: `Reverse FX on credit applied from ${payment.payment_number}`,
      });
    }

    sqlite.prepare(`
      UPDATE ${config.paymentTable}
      SET document_status = 'void', voided_at = ?
      WHERE id = ?
    `).run(now, paymentId);
  };

  if (sqlite.inTransaction) {
    return execute();
  }
  return sqlite.transaction(execute)();
}
