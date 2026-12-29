import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { createHash, randomUUID } from "node:crypto";
import { refuseChanged } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import Decimal from "decimal.js";
import { formatDate, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { convertToBase, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { resolveRateSnapshot } from "@/modules/currency/validation";
import { bankAccountCurrency, type BankCurrency } from "./bank-currency";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { postTransaction, reverseTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { listAmendmentHistory, supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { bankTransferInputSchema, type BankTransferInput } from "./bank-transfer-input";
import { assertSourceNotReconciled, releaseStatementMatchesForSource } from "./matching-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

type TransferSide = { currency: BankCurrency; amountMinor: number };

function spotRate(sqlite: Sqlite, currency: BankCurrency, date: string) {
  if (currency.isBase) return "1";
  try {
    return resolveRateSnapshot(sqlite, { currencyCode: currency.code, relevantDate: date, bankRate: true }).exchangeRateToBase;
  } catch {
    return null;
  }
}

function impliedRate(baseMinor: number, baseMinorUnit: number, foreignMinor: number, foreignMinorUnit: number) {
  return new Decimal(baseMinor).div(new Decimal(10).pow(baseMinorUnit))
    .div(new Decimal(foreignMinor).div(new Decimal(10).pow(foreignMinorUnit)))
    .toDecimalPlaces(8).toString();
}

/**
 * Values both legs of a transfer in base currency. A base leg is its own base
 * value; a foreign leg is valued at the stored spot rate for the date, or, when
 * no rate is stored and the other leg is in base, at the transfer's implied
 * rate. Any difference between the two base values is realized FX on the
 * conversion (e.g. the bank's spread).
 */
function valueTransferLegs(sqlite: Sqlite, date: string, from: TransferSide, to: TransferSide) {
  const value = (side: TransferSide, rate: string | null) => rate === null
    ? null
    : convertToBase(side.amountMinor, side.currency.minorUnit, side.currency.baseMinorUnit, rate);
  let fromRate = spotRate(sqlite, from.currency, date);
  let fromBaseMinor = value(from, fromRate);
  // The same currency on both sides moves at one rate: no FX difference.
  let toRate = from.currency.code === to.currency.code ? fromRate : spotRate(sqlite, to.currency, date);
  let toBaseMinor = value(to, toRate);
  if (fromBaseMinor === null && toBaseMinor === null) {
    throw new Error(`${from.currency.code} has no exchange rate for ${formatDate(date)}. Add it in Settings → Currencies.`);
  }
  if (fromBaseMinor === null) {
    fromBaseMinor = toBaseMinor!;
    fromRate = impliedRate(fromBaseMinor, from.currency.baseMinorUnit, from.amountMinor, from.currency.minorUnit);
  }
  if (toBaseMinor === null) {
    toBaseMinor = fromBaseMinor;
    toRate = impliedRate(toBaseMinor, to.currency.baseMinorUnit, to.amountMinor, to.currency.minorUnit);
  }
  if (fromBaseMinor <= 0 || toBaseMinor <= 0) throw new Error("The base-currency value of this transfer is zero.");
  return { fromBaseMinor, toBaseMinor, fromRate: fromRate!, toRate: toRate! };
}

type TransferRow = {
  id: string; transfer_number: string; from_bank_account_id: string; to_bank_account_id: string; date: string; amount_minor: number; to_amount_minor: number;
  from_rate_to_base: string; to_rate_to_base: string; from_base_amount_minor: number; to_base_amount_minor: number; realized_fx_amount_minor: number;
  reference: string | null; description: string | null; document_status: "posted" | "void";
};
const readTransfer = (sqlite: Sqlite, id: string) => sqlite.prepare("SELECT * FROM bank_transfers WHERE id = ?").get(id) as TransferRow | undefined;

/** Changes whenever the transfer does (it keeps no time of its last change); an edit form sends back the one it was opened with. */
const transferVersion = (row: TransferRow) => createHash("sha256").update(JSON.stringify([
  row.from_bank_account_id, row.to_bank_account_id, row.date, row.amount_minor, row.to_amount_minor, row.reference, row.description, row.document_status,
])).digest("hex").slice(0, 32);

/** The accounts and amounts as entered. `current`: a posted transfer keeps an account made inactive since. */
function readSides(sqlite: Sqlite, data: ReturnType<typeof bankTransferInputSchema.parse>, current?: TransferRow) {
  const accounts = sqlite.prepare(`
    SELECT ba.id, ba.ledger_account_id, ba.is_active AND a.is_active AS active
    FROM bank_accounts ba INNER JOIN accounts a ON a.id = ba.ledger_account_id
    WHERE ba.id IN (?, ?)
  `).all(data.fromBankAccountId, data.toBankAccountId) as { id: string; ledger_account_id: string; active: number }[];
  const kept = [current?.from_bank_account_id, current?.to_bank_account_id];
  if (accounts.length !== 2 || accounts.some((account) => !account.active && !kept.includes(account.id))) throw new Error("Choose two active bank or cash accounts.");
  const side = (id: string) => ({ id, ledgerId: accounts.find((account) => account.id === id)!.ledger_account_id, currency: bankAccountCurrency(sqlite, id) });
  const [from, to] = [side(data.fromBankAccountId), side(data.toBankAccountId)];
  const amountMinor = parseCurrencyAmountToMinor(data.amount, from.currency.minorUnit, "Amount");
  let toAmountMinor = amountMinor;
  if (from.currency.code !== to.currency.code) {
    if (!data.toAmount) throw new Error(`Enter the ${to.currency.code} amount received.`);
    toAmountMinor = parseCurrencyAmountToMinor(data.toAmount, to.currency.minorUnit, "Amount received");
  }
  return { from: { ...from, amountMinor }, to: { ...to, amountMinor: toAmountMinor } };
}
type Sides = ReturnType<typeof readSides>;

function postTransfer(sqlite: Sqlite, transfer: { id: string; number: string; date: string; description: string }, { from, to }: Sides, legs: ReturnType<typeof valueTransferLegs>) {
  const { number, description } = transfer;
  const realizedFxMinor = legs.toBaseMinor - legs.fromBaseMinor;
  const lines: JournalLineInput[] = [
    {
      accountId: to.ledgerId, description: description || `Transfer from ${number}`,
      debitMinor: legs.toBaseMinor, reference: number,
      currencyAmountMinor: to.currency.isBase ? null : to.amountMinor,
    },
    {
      accountId: from.ledgerId, description: description || `Transfer to ${number}`,
      creditMinor: legs.fromBaseMinor, reference: number,
      currencyAmountMinor: from.currency.isBase ? null : -from.amountMinor,
    },
  ];
  if (realizedFxMinor !== 0) {
    const fx = sqlite.prepare(`
      SELECT realized_fx_gain_account_id AS gain, realized_fx_loss_account_id AS loss
      FROM business_accounting_settings WHERE id = 'default'
    `).get() as { gain: string | null; loss: string | null } | undefined;
    if (!fx?.gain || !fx.loss) throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
    lines.push(realizedFxMinor > 0
      ? { accountId: fx.gain, description: `Realized FX gain on transfer ${number}`, creditMinor: realizedFxMinor, reference: number }
      : { accountId: fx.loss, description: `Realized FX loss on transfer ${number}`, debitMinor: -realizedFxMinor, reference: number });
  }
  return postTransaction(sqlite, {
    sourceType: "bank_transfer", sourceId: transfer.id, date: transfer.date, description: `Bank Transfer ${number}`, lines,
    keptAccountIds: [from.ledgerId, to.ledgerId],
  });
}

const amountText = ({ currency, amountMinor }: TransferSide) => `${currency.code} ${minorToDecimalString(amountMinor, currency.code, currency.minorUnit)}`;

export function createBankTransfer(businessId: string, userId: string, input: BankTransferInput) {
  assertMutationPermission(businessId, userId, "banking", "create", "post");
  const data = bankTransferInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    assertDateNotLocked(sqlite, data.date, "Bank transfer");
    const sides = readSides(sqlite, data);
    const legs = valueTransferLegs(sqlite, data.date, sides.from, sides.to);
    assertDocumentCapacity(businessId, sqlite, "bank_transfers");
    const transferNumber = allocateNumber(sqlite, "bankTransfer");
    sqlite.prepare(`
      INSERT INTO bank_transfers (
        id, transfer_number, from_bank_account_id, to_bank_account_id, date,
        amount_minor, to_amount_minor, from_rate_to_base, to_rate_to_base,
        from_base_amount_minor, to_base_amount_minor, realized_fx_amount_minor,
        reference, description, document_status, created_by,
        created_at, posted_at, voided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, NULL)
    `).run(id, transferNumber, sides.from.id, sides.to.id, data.date,
      sides.from.amountMinor, sides.to.amountMinor, legs.fromRate, legs.toRate, legs.fromBaseMinor, legs.toBaseMinor, legs.toBaseMinor - legs.fromBaseMinor,
      data.reference || null, data.description || null, userId, now, now);
    postTransfer(sqlite, { id, number: transferNumber, date: data.date, description: data.description }, sides, legs);
    recordActivity(businessId, {
      userId,
      action: "posted",
      entityType: "bank_transfer",
      entityId: id,
      entityNumber: transferNumber,
      summary: `Posted bank transfer ${transferNumber} for ${amountText(sides.from)}`,
      details: { fromBankAccountId: sides.from.id, toBankAccountId: sides.to.id, amountMinor: sides.from.amountMinor, toAmountMinor: sides.to.amountMinor, date: data.date },
      sqlite,
    });
  }).immediate();
  return id;
}

const closedText = (sqlite: Sqlite, date: string) => {
  const closed = closedPeriodText(sqlite, date);
  return closed && `${closed} Only the reference and description can be changed. For the rest, record another transfer on an open date.`;
};
const RECONCILED = "This transfer is in a completed bank reconciliation, so its date, account and amount there can’t be changed.";

/** What of a posted transfer can't be changed any more, or null. For its form. */
export function bankTransferEditLock(businessId: string, userId: string, transferId: string): string | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = readTransfer(sqlite, transferId);
  if (row?.document_status !== "posted") return null;
  const closed = closedText(sqlite, row.date);
  if (closed) return closed;
  try {
    assertSourceNotReconciled(sqlite, "bank_transfer", transferId, RECONCILED);
    return null;
  } catch (error) { return (error as Error).message; }
}

/**
 * Changes a posted transfer under its number, by the rules of receipts and
 * payments: the old entry is reversed on its own day and the new one posted at
 * the rates of its date. Words alone leave the ledger as it is. A bank line is
 * freed only on the side that changes.
 */
export function updateBankTransfer(businessId: string, userId: string, transferId: string, input: BankTransferInput) {
  assertMutationPermission(businessId, userId, "banking", "edit", "post");
  const data = bankTransferInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const current = readTransfer(sqlite, transferId);
    if (!current) throw new Error("Transfer not found.");
    if (current.document_status !== "posted") throw new Error("A void transfer can’t be edited. Duplicate it instead.");
    if (data.version && data.version !== transferVersion(current)) refuseChanged(sqlite, transferId, "transfer");
    const sides = readSides(sqlite, data, current);
    const sideChanged = {
      from: sides.from.id !== current.from_bank_account_id || sides.from.amountMinor !== current.amount_minor,
      to: sides.to.id !== current.to_bank_account_id || sides.to.amountMinor !== current.to_amount_minor,
    };
    sqlite.prepare("UPDATE bank_transfers SET reference = ?, description = ? WHERE id = ?").run(data.reference || null, data.description || null, transferId);
    let journal = "";
    if (sideChanged.from || sideChanged.to || data.date !== current.date) {
      const closed = closedText(sqlite, current.date);
      if (closed) throw new Error(closed);
      assertDateNotLocked(sqlite, data.date, "Bank transfer");
      for (const [changed, bankAccountId] of [[sideChanged.from, current.from_bank_account_id], [sideChanged.to, current.to_bank_account_id]] as const) {
        if (changed) releaseStatementMatchesForSource(sqlite, "bank_transfer", transferId, RECONCILED, { bankAccountId });
        // Moved past the statement line it is matched to, it would keep that statement from ever agreeing with the books.
        else if (data.date > current.date) releaseStatementMatchesForSource(sqlite, "bank_transfer", transferId, RECONCILED, { bankAccountId, datedBefore: data.date });
        else if (data.date !== current.date) assertSourceNotReconciled(sqlite, "bank_transfer", transferId, RECONCILED, bankAccountId);
      }
      const legs = valueTransferLegs(sqlite, data.date, sides.from, sides.to);
      const number = current.transfer_number;
      const amendment = supersedePosting(sqlite, { sourceType: "bank_transfer", documentId: transferId, documentLabel: "transfer", documentNumber: number, taxDate: current.date });
      sqlite.prepare(`
        UPDATE bank_transfers SET from_bank_account_id = ?, to_bank_account_id = ?, date = ?, amount_minor = ?, to_amount_minor = ?, from_rate_to_base = ?, to_rate_to_base = ?,
          from_base_amount_minor = ?, to_base_amount_minor = ?, realized_fx_amount_minor = ? WHERE id = ?
      `).run(sides.from.id, sides.to.id, data.date, sides.from.amountMinor, sides.to.amountMinor, legs.fromRate, legs.toRate,
        legs.fromBaseMinor, legs.toBaseMinor, legs.toBaseMinor - legs.fromBaseMinor, transferId);
      const posted = postTransfer(sqlite, { id: transferId, number, date: data.date, description: data.description }, sides, legs);
      // The other side may be in a completed reconciliation: it goes on standing on the entry that counts now.
      sqlite.prepare("UPDATE bank_reconciliation_items SET journal_entry_id = ? WHERE journal_entry_id = ?").run(posted.id, amendment.supersededEntryId);
      journal = `; journal ${amendment.supersededEntryNumber} reversed by ${amendment.reversalEntryNumber} and posted again`;
    }
    const was = amountText({ currency: bankAccountCurrency(sqlite, current.from_bank_account_id), amountMinor: current.amount_minor });
    const now = amountText(sides.from);
    recordActivity(businessId, {
      userId, action: "updated", entityType: "bank_transfer", entityId: transferId, entityNumber: current.transfer_number,
      summary: `Updated bank transfer ${current.transfer_number}${was === now ? "" : ` from ${was} to ${now}`}${journal}`,
      details: {
        fromBankAccountId: sides.from.id, toBankAccountId: sides.to.id, amountMinor: sides.from.amountMinor, toAmountMinor: sides.to.amountMinor, date: data.date,
        before: { fromBankAccountId: current.from_bank_account_id, toBankAccountId: current.to_bank_account_id, amountMinor: current.amount_minor, toAmountMinor: current.to_amount_minor, date: current.date },
      },
      sqlite,
    });
  }).immediate();
  return transferId;
}

/** For the forms: an edit, or with `copy` a new transfer like it, today and without the bank's reference. */
export function bankTransferToInput({ transfer }: NonNullable<ReturnType<typeof getBankTransfer>>, { copy = false } = {}): BankTransferInput {
  const row = transfer as TransferRow & { from_currency_code: string; to_currency_code: string };
  const oneCurrency = row.from_currency_code === row.to_currency_code;
  return {
    version: copy ? undefined : transferVersion(row),
    fromBankAccountId: row.from_bank_account_id,
    toBankAccountId: row.to_bank_account_id,
    date: copy ? getBusinessTodayIso() : row.date,
    amount: minorToDecimalString(row.amount_minor, row.from_currency_code),
    toAmount: oneCurrency ? "" : minorToDecimalString(row.to_amount_minor, row.to_currency_code),
    reference: copy ? "" : row.reference ?? "",
    description: row.description ?? "",
  };
}

export function getBankTransfer(businessId: string, userId: string, transferId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const transfer = sqlite.prepare(`
    SELECT bt.*, source.name AS from_account_name, destination.name AS to_account_name,
      source.currency_code AS from_currency_code, destination.currency_code AS to_currency_code
    FROM bank_transfers bt
    INNER JOIN bank_accounts source ON source.id = bt.from_bank_account_id
    INNER JOIN bank_accounts destination ON destination.id = bt.to_bank_account_id
    WHERE bt.id = ?
  `).get(transferId) as Record<string, unknown> | undefined;
  if (!transfer) return null;
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date FROM journal_entries
    WHERE source_id = ? AND source_type IN ('bank_transfer', 'bank_transfer_void')
    ORDER BY CASE source_type WHEN 'bank_transfer' THEN 0 ELSE 1 END
  `).all(transferId) as { id: string; entry_number: string; source_type: string; date: string }[];
  return { transfer, journals, amendmentJournals: listAmendmentHistory(sqlite, "bank_transfer", transferId) };
}

export function voidBankTransfer(businessId: string, userId: string, transferId: string) {
  assertMutationPermission(businessId, userId, "banking", "delete");
  const context = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  context.sqlite.transaction(() => {
    const transfer = context.sqlite.prepare(`
      SELECT transfer_number, document_status, date FROM bank_transfers WHERE id = ?
    `).get(transferId) as { transfer_number: string; document_status: string; date: string } | undefined;
    if (!transfer) throw new Error("Transfer not found.");
    if (transfer.document_status !== "posted") throw new Error("Only a posted transfer can be voided.");
    assertDateNotLocked(context.sqlite, transfer.date, "Bank transfer");
    assertDateNotLocked(context.sqlite, getBusinessTodayIso(), "Bank transfer void");
    releaseStatementMatchesForSource(context.sqlite, "bank_transfer", transferId,
      "This transfer is in a completed reconciliation and can’t be voided.");
    reverseTransaction(context.sqlite, {
      originalSourceType: "bank_transfer", originalSourceId: transferId,
      reversalSourceType: "bank_transfer_void", reversalSourceId: transferId,
      date: getBusinessTodayIso(), description: `Reverse Bank Transfer ${transfer.transfer_number}`,
    });
    context.sqlite.prepare("UPDATE bank_transfers SET document_status = 'void', voided_at = ? WHERE id = ?")
      .run(now, transferId);
    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "bank_transfer",
      entityId: transferId,
      entityNumber: transfer.transfer_number,
      summary: `Voided bank transfer ${transfer.transfer_number}`,
      sqlite: context.sqlite,
    });
  }).immediate();
}
