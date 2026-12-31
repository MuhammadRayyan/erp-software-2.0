import type { VoidOptions } from "@/modules/settlement/settlement-service";
import { onDayText } from "@/modules/accounting/services/void-day-service";
import { assertDeleteDraftPermission, assertMutationPermission, assertPostDraftPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { typedRateNote } from "@/modules/currency/rates";
import { rememberTypedRate, storedRateSnapshot } from "@/modules/currency/validation";
import { applySettlementCredit, type SettlementConfig } from "./settlement-service";
import { closedText } from "./closed-words";
import { logReappliedCredit } from "./note-credit";
import { chequeOfPayment, followToCopy } from "@/modules/banking/invoice-cheques";
import type { SettledLine, SettlementEngine, SettlementResult } from "./settlement-engine";
import { assertMayPostAlone, evaluateApprovalRequirement, recordPendingApprovalInTransaction } from "@/modules/approvals/approval-policy";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { minorToDecimalString } from "@/core/format";
import { saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import type { DocumentExtras } from "@/modules/documents/document-extras-input";
import { getCurrency } from "@/modules/currency/currency";

/**
 * Commands shared by receipts, supplier payments and refunds.
 *
 * What the document does (allocations, FX, numbering, posting, void) is its
 * {@link SettlementEngine}: settlement-service.ts for receipts and payments,
 * refund-service.ts for refunds. This module adds what each document service
 * wrapped around it: the permission checks (sales or purchases), the approval
 * policy and the activity log entry. The documents differ here only in names,
 * which a {@link SettlementDocumentDefinition} carries.
 *
 * What stays in the document services: input schemas, the detail page query
 * (receipts also show the invoice subject), the party's unallocated credit
 * and the per-party list, whose result shapes differ. The Receipts and
 * Payments lists are document lists like the others
 * (documents/lists/document-list-sources.ts).
 *
 * Every exported command asserts its own permission; the receipt and
 * supplier payment services and the refund service delegate to these.
 */

/** Input after the document's own schema (and normalisation), as `createSettlement` takes it. */
type ParsedSettlementInput = Record<string, unknown> & DocumentExtras;

/** Apply-credit input mapped to the settlement's terms. */
type SettlementCreditInput = { paymentId: string; documentId: string; amount: string };

export type SettlementDocumentDefinition<Input, Line extends SettledLine = SettledLine> = {
  engine: SettlementEngine<Line>;
  /** Permission module: a customer's documents are sales, a supplier's purchases. */
  module: "sales" | "purchases";
  /** Approval, attachment and activity-log entity type. */
  entityType: "receipt" | "supplier_payment" | "customer_refund" | "supplier_refund";
  /** Activity details key for the party id. */
  partyKey: "customerId" | "supplierId";
  /** Activity wording for recording, submitting and voiding: "payment receipt" / "supplier payment". */
  recordNoun: string;
  /** Activity wording for drafts: "receipt" / "supplier payment". */
  draftNoun: string;
  /** Entity number logged when a new settlement has none: "Receipt" / "Payment". */
  fallbackNumber: string;
  /** Activity wording for what it was made for: a receipt "settles" invoices, a refund "pays back" credit. */
  settledVerb: string;
  /** Parses (and normalises) create input; runs after the create permission check. */
  parseInput: (input: Input) => ParsedSettlementInput;
};

/** Receipts and payments can put unused money on another document later. */
export type SettlementCreditDefinition<CreditInput> = {
  settlement: SettlementConfig;
  module: "sales" | "purchases";
  /** Maps (and validates, where the document does) apply-credit input; runs after the post permission check. */
  parseCreditInput: (input: CreditInput) => SettlementCreditInput;
};

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** An amount as typed in a form: "1500.00". */
const plainAmount = (sqlite: Sqlite, amountMinor: number, currencyCode: string) =>
  minorToDecimalString(amountMinor, currencyCode, getCurrency(sqlite, currencyCode, false).minor_unit);

/** Decides posted vs pending approval for a settlement of `baseAmountMinor`; posting needs `post`. */
function approvalStatusResolver(
  businessId: string,
  userId: string,
  definition: Pick<SettlementDocumentDefinition<never>, "entityType" | "module">,
  sqlite: Sqlite,
) {
  return (baseAmountMinor: number): "posted" | "pending_approval" => {
    const evalResult = evaluateApprovalRequirement(businessId, userId, definition.entityType, baseAmountMinor, sqlite);
    if (evalResult.requiresApproval) {
      return "pending_approval";
    }
    assertMutationPermission(businessId, userId, definition.module, "post");
    return "posted";
  };
}

/** Refunds have no custom fields. */
function saveCustomFields(sqlite: Sqlite, { entityType }: Pick<SettlementDocumentDefinition<never>, "entityType">, id: string, data: ParsedSettlementInput) {
  if (data.customFields && (entityType === "receipt" || entityType === "supplier_payment")) saveCustomFieldValuesInTransaction(sqlite, entityType, id, data.customFields);
}

function recordPendingApproval(
  businessId: string,
  userId: string,
  definition: Pick<SettlementDocumentDefinition<never>, "entityType">,
  sqlite: Sqlite,
  settlement: { id: string; paymentNumber: string; amountMinor: number; baseAmountMinor: number; currencyCode: string },
) {
  recordPendingApprovalInTransaction(sqlite, {
    businessId,
    userId,
    entityType: definition.entityType,
    entityId: settlement.id,
    entityNumber: settlement.paymentNumber,
    amountMinor: settlement.amountMinor,
    baseAmountMinor: settlement.baseAmountMinor,
    currencyCode: settlement.currencyCode,
    targetIntent: "post",
  });
}

const savedRate = (sqlite: Sqlite, table: string, id: string) =>
  storedRateSnapshot(sqlite, sqlite.prepare(`SELECT currency_code AS currencyCode, exchange_rate_to_base AS exchangeRateToBase, exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource FROM ${table} WHERE id = ?`).get(id) as never);

/** What the log adds when the rest of an invoice was closed with it; refunds close nothing. */
function closedNote(sqlite: Sqlite, table: string, id: string) {
  if (table !== "receipts" && table !== "supplier_payments") return "";
  const row = sqlite.prepare(`SELECT closed_minor AS minor, closed_as AS closedAs, currency_code AS currencyCode FROM ${table} WHERE id = ?`).get(id) as { minor: number; closedAs: string | null; currencyCode: string };
  return row.minor > 0 ? `, ${row.currencyCode} ${plainAmount(sqlite, row.minor, row.currencyCode)} more closed as ${closedText(row.closedAs).toLowerCase()}` : "";
}

export function createSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  input: Input,
) {
  assertMutationPermission(businessId, userId, definition.module, "create");
  const data = definition.parseInput(input);
  const context = getBusinessDb(businessId, userId);

  const preCheck = evaluateApprovalRequirement(businessId, userId, definition.entityType, 0, context.sqlite);
  if (!preCheck.requiresApproval && !preCheck.ruleEnabled) {
    assertMutationPermission(businessId, userId, definition.module, "post");
  }

  let result!: SettlementResult;
  context.sqlite.transaction(() => {
    result = definition.engine.create(context.sqlite, data as never, userId, {
      resolveStatus: approvalStatusResolver(businessId, userId, definition, context.sqlite),
      capBusinessId: businessId,
    });

    // The first rate of a currency is offered on the next receipt, payment or refund too, but on no other document.
    if (result.documentStatus === "posted") rememberTypedRate(context.sqlite, businessId, userId, savedRate(context.sqlite, definition.engine.table, result.id), { bankRate: true });
    saveCustomFields(context.sqlite, definition, result.id, data);
    if (result.documentStatus === "pending_approval") {
      recordPendingApproval(businessId, userId, definition, context.sqlite, result);
    }
  }).immediate();

  const number = result.paymentNumber || definition.fallbackNumber;
  const amount = plainAmount(context.sqlite, result.amountMinor, result.currencyCode);

  recordActivity(businessId, {
    userId,
    action: result.documentStatus === "pending_approval" ? "created" : "posted",
    entityType: definition.entityType,
    entityId: result.id,
    entityNumber: number,
    summary:
      result.documentStatus === "pending_approval"
        ? `Submitted ${definition.recordNoun} ${number} for approval (${result.currencyCode} ${amount})`
        : `Recorded ${definition.recordNoun} ${number} for ${result.currencyCode} ${amount}${closedNote(context.sqlite, definition.engine.table, result.id)}${typedRateNote(savedRate(context.sqlite, definition.engine.table, result.id))}`,
    details: { [definition.partyKey]: result.partyId, amount, currency: result.currencyCode, status: result.documentStatus },
  });

  return result;
}

/** Edits a draft or posted document. */
export function updateSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
  input: Input,
) {
  assertSavePermission(businessId, userId, definition.module, paymentId);
  const data = definition.parseInput(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const { engine } = definition;
  const updated = runImmediateTransaction(sqlite, () => {
    const row = sqlite.prepare(`SELECT document_status FROM ${engine.table} WHERE id = ?`).get(paymentId) as { document_status: string } | undefined;
    if (row?.document_status === "posted") assertMutationPermission(businessId, userId, definition.module, "post");
    saveCustomFields(sqlite, definition, paymentId, data);
    const result = engine.update(sqlite, paymentId, data as never, {
      // A posted document cannot go back to "pending approval", so whoever would need approval cannot change its money.
      assertMayChangePosted: (baseAmountMinor) => assertMayPostAlone(businessId, userId, definition.entityType, baseAmountMinor, sqlite, definition.draftNoun),
    });
    logReappliedCredit(businessId, userId, sqlite, engine.side, result.reapplied);
    return result.updated;
  });

  const { before, amendment, settled } = updated;
  const list = (rows: SettledLine[]) => rows.map((row) => `${row.number} ${plainAmount(sqlite, row.amountMinor, updated.currencyCode)}`).join(", ") || "nothing";
  const was = `${before.currency_code} ${plainAmount(sqlite, before.amount_minor, before.currency_code)}`;
  const amount = plainAmount(sqlite, updated.amountMinor, updated.currencyCode);
  const now = `${updated.currencyCode} ${amount}`;
  const amountChanged = before.amount_minor !== updated.amountMinor || before.currency_code !== updated.currencyCode;
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: definition.entityType,
    entityId: paymentId,
    entityNumber: updated.paymentNumber,
    summary: `Updated ${updated.documentStatus === "posted" ? "" : "draft "}${definition.draftNoun} ${updated.paymentNumber}${amountChanged ? ` from ${was} to ${now}` : ""}${settled ? closedNote(sqlite, engine.table, paymentId) : ""}${updated.documentStatus === "posted" && !amendment ? "" : typedRateNote(savedRate(sqlite, engine.table, paymentId))}${amendment ? `; journal entry ${amendment.entryNumber} updated` : ""}${settled ? `; ${definition.settledVerb} ${list(settled.after)} instead of ${list(settled.before)}` : ""}`,
    details: { [definition.partyKey]: updated.partyId, before: { partyId: before.party_id, date: before.date, bankAccountId: before.bank_account_id, amountMinor: before.amount_minor, currency: before.currency_code }, ...(settled ? { settled } : {}), amount, currency: updated.currencyCode, date: data.date, bankAccountId: data.bankAccountId },
  });
  return updated;
}

export function postPendingSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "post");
  const context = getBusinessDb(businessId, userId);
  runImmediateTransaction(context.sqlite, () => {
    definition.engine.postPending(context.sqlite, paymentId);
  });
}

export function revertSettlementDocumentToDraft<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "post");
  const context = getBusinessDb(businessId, userId);
  definition.engine.revertToDraft(context.sqlite, paymentId);
}

export function submitOrPostDraftSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
  intent: "post" | "submit_approval" = "post",
) {
  const context = getBusinessDb(businessId, userId);
  const result = runImmediateTransaction(context.sqlite, () => {
    const submitted = definition.engine.submitOrPostDraft(context.sqlite, paymentId, (baseAmountMinor) => {
      const forApproval = intent === "submit_approval" || evaluateApprovalRequirement(businessId, userId, definition.entityType, baseAmountMinor, context.sqlite).requiresApproval;
      assertPostDraftPermission(businessId, userId, definition.module, forApproval);
      return forApproval ? "pending_approval" : "posted";
    });

    if (submitted.documentStatus === "pending_approval") {
      recordPendingApproval(businessId, userId, definition, context.sqlite, submitted);
    } else rememberTypedRate(context.sqlite, businessId, userId, savedRate(context.sqlite, definition.engine.table, paymentId), { bankRate: true });
    return submitted;
  });

  recordActivity(businessId, {
    userId,
    action: result.documentStatus === "pending_approval" ? "updated" : "posted",
    entityType: definition.entityType,
    entityId: result.id,
    entityNumber: result.paymentNumber,
    summary:
      result.documentStatus === "pending_approval"
        ? `Submitted draft ${definition.draftNoun} ${result.paymentNumber} for approval`
        : `Posted draft ${definition.draftNoun} ${result.paymentNumber}`,
    details: { [definition.partyKey]: result.partyId, status: result.documentStatus },
  });

  return result;
}

export function deleteDraftSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
) {
  assertDeleteDraftPermission(businessId, userId, definition.module, paymentId);
  const context = getBusinessDb(businessId, userId);
  let filesToRemove: string[] = [];
  const deleted = runImmediateTransaction(context.sqlite, () => {
    const result = definition.engine.deleteDraft(context.sqlite, paymentId);
    context.sqlite.prepare("DELETE FROM custom_field_values WHERE entity_id = ?").run(paymentId);
    filesToRemove = detachDocumentAttachmentsInTransaction(context.sqlite, definition.entityType, paymentId);
    return result;
  });
  removeStoredFiles(context.paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: definition.entityType,
    entityId: deleted.id,
    entityNumber: deleted.paymentNumber,
    summary: `Deleted draft ${definition.draftNoun} ${deleted.paymentNumber}`,
    details: { [definition.partyKey]: deleted.partyId },
  });
}

export function voidSettlementDocument<Input, Line extends SettledLine>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, Line>,
  paymentId: string,
  /** `day`: when it leaves the books (void-day-service.ts). `cameBack`: the bank took the money back then. */
  options: VoidOptions = {},
) {
  assertMutationPermission(businessId, userId, definition.module, "delete");
  const context = getBusinessDb(businessId, userId);
  const { engine } = definition;
  const payment = context.sqlite
    .prepare(`SELECT ${engine.numberColumn} AS number, ${engine.partyColumn} AS party_id FROM ${engine.table} WHERE id = ?`)
    .get(paymentId) as { number: string; party_id: string } | undefined;

  const day = context.sqlite.transaction(() => {
    const cheque = chequeOfPayment(context.sqlite, paymentId);
    const { reapplied, day } = engine.void(context.sqlite, paymentId, options);
    if (cheque) followToCopy(businessId, userId, context.sqlite, cheque);
    logReappliedCredit(businessId, userId, context.sqlite, engine.side, reapplied);
    return day;
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "voided",
    entityType: definition.entityType,
    entityId: paymentId,
    entityNumber: payment?.number ?? null,
    summary: options.cameBack ? `${definition.recordNoun.charAt(0).toUpperCase()}${definition.recordNoun.slice(1)} ${payment?.number || paymentId} came back from the bank${onDayText(day)}` : `Cancelled ${definition.recordNoun} ${payment?.number || paymentId}${onDayText(day)}`,
    details: { [definition.partyKey]: payment?.party_id },
  });
}

export function applySettlementDocumentCredit<CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementCreditDefinition<CreditInput>,
  input: CreditInput,
) {
  assertMutationPermission(businessId, userId, definition.module, "post");
  const data = definition.parseCreditInput(input);
  const context = getBusinessDb(businessId, userId);
  let result!: ReturnType<typeof applySettlementCredit>;
  context.sqlite.transaction(() => {
    result = applySettlementCredit(context.sqlite, definition.settlement, data);
  }).immediate();
  return result;
}
