import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { applySettlementCredit, type SettlementConfig } from "./settlement-service";
import { logReappliedCredit } from "./note-credit";
import type { SettledLine, SettlementEngine, SettlementResult } from "./settlement-engine";
import { evaluateApprovalRequirement, recordPendingApprovalInTransaction } from "@/modules/approvals/approval-policy";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { minorToDecimalString } from "@/core/format";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { customFieldValuesForEntitiesInDb, listedCustomFields, saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import type { DocumentExtras } from "@/modules/documents/document-extras-input";
import type { ListSortDir } from "@/lib/list-query-params";
import { getCurrency } from "@/modules/currency/currency";
import {
  buildCashDocumentWhere,
  clampPositiveInt,
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  queryCashDocumentSummary,
  resolveSortSql,
  type CashDocumentListSummary,
} from "@/modules/shared/list-query-helpers";

/**
 * Commands shared by receipts, supplier payments and refunds, and the list
 * queries of the first two.
 *
 * What the document does (allocations, FX, numbering, posting, void) is its
 * {@link SettlementEngine}: settlement-service.ts for receipts and payments,
 * refund-service.ts for refunds. This module adds what each document service
 * wrapped around it: the permission checks (sales or purchases), the approval
 * policy, the activity log entry and the list page queries. The documents
 * differ here only in names, which a {@link SettlementDocumentDefinition}
 * carries.
 *
 * What stays in the document services: input schemas, the detail page query
 * (receipts also show the invoice subject), the party's unallocated credit
 * and the per-party list, whose result shapes differ.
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

/** What the list page of a receipt or payment asks for. */
export type SettlementListDefinition = { entityType: "receipt" | "supplier_payment"; list: SettlementListConfig };

type SettlementListConfig = {
  tableName: string;
  docAlias: string;
  numberCol: string;
  partyTable: string;
  partyAlias: string;
  partyFk: string;
  /** Column alias of the party name in list rows, e.g. `customer_name`. */
  partyNameCol: string;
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
        : `Recorded ${definition.recordNoun} ${number} for ${result.currencyCode} ${amount}`,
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
  assertMutationPermission(businessId, userId, definition.module, "edit");
  const data = definition.parseInput(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const { engine } = definition;
  const updated = runImmediateTransaction(sqlite, () => {
    const row = sqlite.prepare(`SELECT document_status FROM ${engine.table} WHERE id = ?`).get(paymentId) as { document_status: string } | undefined;
    if (row?.document_status === "posted") assertMutationPermission(businessId, userId, definition.module, "post");
    saveCustomFields(sqlite, definition, paymentId, data);
    const result = engine.update(sqlite, paymentId, data as never, {
      // A posted document cannot go back to "pending approval", so whoever would need approval cannot change its money.
      assertMayChangePosted: (baseAmountMinor) => {
        if (evaluateApprovalRequirement(businessId, userId, definition.entityType, baseAmountMinor, sqlite).requiresApproval) {
          throw new Error(`This change to a posted ${definition.draftNoun} needs approval. Ask an approver to make it.`);
        }
      },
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
    summary: `Updated ${updated.documentStatus === "posted" ? "" : "draft "}${definition.draftNoun} ${updated.paymentNumber}${amountChanged ? ` from ${was} to ${now}` : ""}${amendment ? `; journal ${amendment.supersededEntryNumber} reversed by ${amendment.reversalEntryNumber} and posted again` : ""}${settled ? `; ${definition.settledVerb} ${list(settled.after)} instead of ${list(settled.before)}` : ""}`,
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
  assertMutationPermission(businessId, userId, definition.module, "edit");
  const context = getBusinessDb(businessId, userId);
  const resolveStatus = approvalStatusResolver(businessId, userId, definition, context.sqlite);
  const result = runImmediateTransaction(context.sqlite, () => {
    const submitted = definition.engine.submitOrPostDraft(
      context.sqlite,
      paymentId,
      (baseAmountMinor) => (intent === "submit_approval" ? "pending_approval" : resolveStatus(baseAmountMinor)),
    );

    if (submitted.documentStatus === "pending_approval") {
      recordPendingApproval(businessId, userId, definition, context.sqlite, submitted);
    }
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
  assertMutationPermission(businessId, userId, definition.module, "delete");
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
) {
  assertMutationPermission(businessId, userId, definition.module, "delete");
  const context = getBusinessDb(businessId, userId);
  const { engine } = definition;
  const payment = context.sqlite
    .prepare(`SELECT ${engine.numberColumn} AS number, ${engine.partyColumn} AS party_id FROM ${engine.table} WHERE id = ?`)
    .get(paymentId) as { number: string; party_id: string } | undefined;

  context.sqlite.transaction(() => {
    const { reapplied } = engine.void(context.sqlite, paymentId);
    logReappliedCredit(businessId, userId, context.sqlite, engine.side, reapplied);
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "voided",
    entityType: definition.entityType,
    entityId: paymentId,
    entityNumber: payment?.number ?? null,
    summary: `Voided ${definition.recordNoun} ${payment?.number || paymentId}`,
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

// ---------------------------------------------------------------------------
// List page
// ---------------------------------------------------------------------------

export type SettlementListFilters = {
  q?: string;
  status?: string;
  /** Inclusive lower bound on the document date (YYYY-MM-DD). Invalid values are ignored. */
  from?: string;
  /** Inclusive upper bound on the document date (YYYY-MM-DD). Invalid values are ignored. */
  to?: string;
  sort?: string;
  dir?: ListSortDir;
  /** Maximum rows to return (server-side LIMIT). Used by the paginated list path. */
  take?: number;
  /** Number of rows to skip (server-side OFFSET). Used by the paginated list path. */
  skip?: number;
};

/** A paginated list: the rows of the requested page plus DB-wide totals of every matching row. */
export type PaginatedSettlementList<Row> = {
  rows: (Row & { customValues?: Record<string, string> })[];
  /** Columns of the fields marked "Shows in list". */
  customFields: CustomFieldColumn[];
  total: number;
  summary: CashDocumentListSummary;
  /** 1-indexed page number actually returned (clamped to the last valid page). */
  page: number;
  /** Rows per page that were requested. */
  pageSize: number;
  /** Total number of pages computed from `total` / `pageSize`. */
  totalPages: number;
};

/**
 * List rows with SQL search, status/date filtering and sorting. Rows carry
 * the document number and party columns under the document's own names
 * (`receipt_number`, `customer_id`, `customer_name` / `payment_number`, ...).
 */
export function listSettlementDocuments<Row>(
  businessId: string,
  userId: string,
  definition: { list: SettlementListConfig },
  filters?: SettlementListFilters,
): Row[] {
  const cfg = definition.list;
  const d = cfg.docAlias;
  const p = cfg.partyAlias;
  const { sqlite } = getBusinessDb(businessId, userId);
  const { where, values } = buildCashDocumentWhere(filters, cfg);
  const sortColumns: Record<string, string> = {
    [cfg.numberCol]: `${d}.${cfg.numberCol}`,
    [cfg.partyNameCol]: `${p}.name`,
    date: `${d}.date`,
    bank_account_name: "a.name",
    reference: `COALESCE(${d}.reference, '')`,
    amount_minor: `${d}.amount_minor`,
    base_amount_minor: `${d}.base_amount_minor`,
    document_status: `${d}.document_status`,
  };
  const orderByClause = resolveSortSql(filters?.sort, filters?.dir, sortColumns, `${d}.date DESC, ${d}.created_at DESC, ${d}.rowid DESC`);
  const limitClause = filters?.take !== undefined && Number.isFinite(filters.take) && filters.take >= 0 ? `LIMIT ${Math.floor(filters.take)}` : "";
  const offsetClause = filters?.skip !== undefined && Number.isFinite(filters.skip) && filters.skip >= 0 ? `OFFSET ${Math.floor(filters.skip)}` : "";
  const pagination = `${limitClause} ${offsetClause}`.trim();
  return sqlite.prepare(`
    SELECT ${d}.id, ${d}.${cfg.numberCol}, ${d}.date, ${d}.amount_minor, ${d}.base_amount_minor, ${d}.currency_code,
      cur.minor_unit AS currency_minor_unit, ${d}.reference,
      ${d}.document_status, ${d}.created_at, ${p}.id AS ${cfg.partyFk}, ${p}.name AS ${cfg.partyNameCol},
      a.id AS bank_account_id, COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM ${cfg.tableName} ${d}
    INNER JOIN ${cfg.partyTable} ${p} ON ${p}.id = ${d}.${cfg.partyFk}
    INNER JOIN accounts a ON a.id = ${d}.bank_account_id
    INNER JOIN currencies cur ON cur.code = ${d}.currency_code
    ${where}
    ORDER BY ${orderByClause}
    ${pagination}
  `).all(...values) as Row[];
}

/** One page of {@link listSettlementDocuments} with the totals of every matching row. */
export function listSettlementDocumentsPaginated<Row extends { id: string }>(
  businessId: string,
  userId: string,
  definition: SettlementListDefinition,
  filters: SettlementListFilters & { page?: number; pageSize?: number } = {},
): PaginatedSettlementList<Row> {
  const { sqlite } = getBusinessDb(businessId, userId);
  const page = clampPositiveInt(filters.page, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampPositiveInt(filters.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);
  const summary = queryCashDocumentSummary(sqlite, filters, definition.list);
  const total = summary.filteredTotal;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const effectivePage = Math.min(page, maxPage);
  const offset = (effectivePage - 1) * pageSize;
  const listed = listSettlementDocuments<Row>(businessId, userId, definition, { ...filters, take: pageSize, skip: offset });
  const customFields = listedCustomFields(businessId, userId, definition.entityType);
  const values = customFields.length ? customFieldValuesForEntitiesInDb(sqlite, definition.entityType, listed.map((row) => row.id)) : null;
  const rows = values ? listed.map((row) => ({ ...row, customValues: values.get(row.id) })) : listed;
  return { rows, customFields, total, summary, page: effectivePage, pageSize, totalPages: maxPage };
}
