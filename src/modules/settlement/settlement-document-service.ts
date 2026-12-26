import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import {
  applySettlementCredit,
  createSettlement,
  deleteDraftSettlement,
  postPendingSettlement,
  revertPendingSettlementToDraft,
  submitOrPostDraftSettlement,
  updateSettlement,
  voidSettlement,
  type SettlementConfig,
} from "./settlement-service";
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
 * Commands and list queries shared by receipts and supplier payments.
 *
 * The settlement itself (allocations, FX, numbering, posting, void, credit)
 * lives in `settlement-service.ts` and is driven by a {@link SettlementConfig}.
 * This module adds what each document service wrapped around it: the
 * permission checks (sales or purchases), the approval policy, the activity
 * log entry and the list page queries. A receipt and a supplier payment differ
 * here only in names, which a {@link SettlementDocumentDefinition} carries.
 *
 * What stays in the document services: input schemas, the detail page query
 * (receipts also show the invoice subject), the party's unallocated credit
 * and the per-party list, whose result shapes differ.
 *
 * Every exported command asserts its own permission; the receipt and
 * supplier payment services delegate to these.
 */

/** Input after the document's own schema (and normalisation), as `createSettlement` takes it. */
type ParsedSettlementInput = Record<string, unknown> & DocumentExtras & { amount: string; currencyCode: string };

/** Apply-credit input mapped to the settlement's terms. */
type SettlementCreditInput = { paymentId: string; documentId: string; amount: string };

export type SettlementDocumentDefinition<Input, CreditInput> = {
  settlement: SettlementConfig;
  /** Permission module: receipts are sales, supplier payments purchases. */
  module: "sales" | "purchases";
  /** Approval and activity-log entity type. */
  entityType: "receipt" | "supplier_payment";
  /** Activity details key for the party id. */
  partyKey: "customerId" | "supplierId";
  /** Activity wording for recording, submitting and voiding: "payment receipt" / "supplier payment". */
  recordNoun: string;
  /** Activity wording for drafts: "receipt" / "supplier payment". */
  draftNoun: string;
  /** Entity number logged when a new settlement has none: "Receipt" / "Payment". */
  fallbackNumber: string;
  /** Parses (and normalises) create input; runs after the create permission check. */
  parseInput: (input: Input) => ParsedSettlementInput;
  /** Maps (and validates, where the document does) apply-credit input; runs after the post permission check. */
  parseCreditInput: (input: CreditInput) => SettlementCreditInput;
  list: SettlementListConfig;
};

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

/** Decides posted vs pending approval for a settlement of `baseAmountMinor`; posting needs `post`. */
function approvalStatusResolver(
  businessId: string,
  userId: string,
  definition: Pick<SettlementDocumentDefinition<never, never>, "entityType" | "module">,
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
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

function recordPendingApproval(
  businessId: string,
  userId: string,
  definition: Pick<SettlementDocumentDefinition<never, never>, "entityType">,
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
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

export function createSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  input: Input,
) {
  assertMutationPermission(businessId, userId, definition.module, "create");
  const data = definition.parseInput(input);
  const context = getBusinessDb(businessId, userId);

  const preCheck = evaluateApprovalRequirement(businessId, userId, definition.entityType, 0, context.sqlite);
  if (!preCheck.requiresApproval && !preCheck.ruleEnabled) {
    assertMutationPermission(businessId, userId, definition.module, "post");
  }

  let result!: ReturnType<typeof createSettlement>;
  context.sqlite.transaction(() => {
    result = createSettlement(context.sqlite, definition.settlement, data, userId, {
      resolveStatus: approvalStatusResolver(businessId, userId, definition, context.sqlite),
      capBusinessId: businessId,
    });

    if (data.customFields) saveCustomFieldValuesInTransaction(context.sqlite, definition.entityType, result.id, data.customFields);
    if (result.documentStatus === "pending_approval") {
      recordPendingApproval(businessId, userId, definition, context.sqlite, result);
    }
  }).immediate();

  const number = result.paymentNumber || definition.fallbackNumber;

  recordActivity(businessId, {
    userId,
    action: result.documentStatus === "pending_approval" ? "created" : "posted",
    entityType: definition.entityType,
    entityId: result.id,
    entityNumber: number,
    summary:
      result.documentStatus === "pending_approval"
        ? `Submitted ${definition.recordNoun} ${number} for approval (${data.currencyCode} ${data.amount})`
        : `Recorded ${definition.recordNoun} ${number} for ${data.currencyCode} ${data.amount}`,
    details: { [definition.partyKey]: data[definition.partyKey], amount: data.amount, currency: data.currencyCode, status: result.documentStatus },
  });

  return result;
}

/** Edits a draft or posted document (settlement-service.ts, `updateSettlement`). */
export function updateSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
  input: Input,
) {
  assertMutationPermission(businessId, userId, definition.module, "edit");
  const data = definition.parseInput(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const { settlement } = definition;
  const updated = runImmediateTransaction(sqlite, () => {
    const row = sqlite.prepare(`SELECT document_status FROM ${settlement.paymentTable} WHERE id = ?`).get(paymentId) as { document_status: string } | undefined;
    if (row?.document_status === "posted") assertMutationPermission(businessId, userId, definition.module, "post");
    if (data.customFields) saveCustomFieldValuesInTransaction(sqlite, definition.entityType, paymentId, data.customFields);
    return updateSettlement(sqlite, settlement, paymentId, data as unknown as Parameters<typeof updateSettlement>[3], {
      // A posted document cannot go back to "pending approval", so whoever would need approval cannot change its money.
      assertMayChangePosted: (baseAmountMinor) => {
        if (evaluateApprovalRequirement(businessId, userId, definition.entityType, baseAmountMinor, sqlite).requiresApproval) {
          throw new Error(`This change to a posted ${definition.draftNoun} needs approval. Ask an approver to make it.`);
        }
      },
    });
  });

  const { before, amendment, settled } = updated;
  const minorUnit = getCurrency(sqlite, updated.currencyCode).minor_unit;
  const list = (rows: { number: string; amountMinor: number }[]) => rows.map((row) => `${row.number} ${minorToDecimalString(row.amountMinor, updated.currencyCode, minorUnit)}`).join(", ") || "nothing";
  const was = `${before.currency_code} ${minorToDecimalString(before.amount_minor, before.currency_code, getCurrency(sqlite, before.currency_code).minor_unit)}`;
  const now = `${updated.currencyCode} ${data.amount}`;
  const amountChanged = before.amount_minor !== updated.amountMinor || before.currency_code !== updated.currencyCode;
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: definition.entityType,
    entityId: paymentId,
    entityNumber: updated.paymentNumber,
    summary: `Updated ${updated.documentStatus === "posted" ? "" : "draft "}${definition.draftNoun} ${updated.paymentNumber}${amountChanged ? ` from ${was} to ${now}` : ""}${amendment ? `; journal ${amendment.supersededEntryNumber} reversed by ${amendment.reversalEntryNumber} and posted again` : ""}${settled ? `; settles ${list(settled.after)} instead of ${list(settled.before)}` : ""}`,
    details: { [definition.partyKey]: data[definition.partyKey], before: { partyId: before.party_id, date: before.date, bankAccountId: before.bank_account_id, amountMinor: before.amount_minor, currency: before.currency_code }, ...(settled ? { settled } : {}), amount: data.amount, currency: updated.currencyCode, date: data.date, bankAccountId: data.bankAccountId },
  });
  return updated;
}

export function postPendingSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "post");
  const context = getBusinessDb(businessId, userId);
  runImmediateTransaction(context.sqlite, () => {
    postPendingSettlement(context.sqlite, definition.settlement, paymentId);
  });
}

export function revertSettlementDocumentToDraft<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "post");
  const context = getBusinessDb(businessId, userId);
  revertPendingSettlementToDraft(context.sqlite, definition.settlement, paymentId);
}

export function submitOrPostDraftSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
  intent: "post" | "submit_approval" = "post",
) {
  assertMutationPermission(businessId, userId, definition.module, "edit");
  const context = getBusinessDb(businessId, userId);
  const resolveStatus = approvalStatusResolver(businessId, userId, definition, context.sqlite);
  const result = runImmediateTransaction(context.sqlite, () => {
    const submitted = submitOrPostDraftSettlement(
      context.sqlite,
      definition.settlement,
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

export function deleteDraftSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "delete");
  const context = getBusinessDb(businessId, userId);
  let filesToRemove: string[] = [];
  const deleted = runImmediateTransaction(context.sqlite, () => {
    const result = deleteDraftSettlement(context.sqlite, definition.settlement, paymentId);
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

export function voidSettlementDocument<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
  paymentId: string,
) {
  assertMutationPermission(businessId, userId, definition.module, "delete");
  const context = getBusinessDb(businessId, userId);
  const { settlement } = definition;
  const payment = context.sqlite
    .prepare(`SELECT ${settlement.paymentNumberColumn} AS number, ${settlement.partyIdColumn} AS party_id FROM ${settlement.paymentTable} WHERE id = ?`)
    .get(paymentId) as { number: string; party_id: string } | undefined;

  context.sqlite.transaction(() => {
    voidSettlement(context.sqlite, settlement, paymentId);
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

export function applySettlementDocumentCredit<Input, CreditInput>(
  businessId: string,
  userId: string,
  definition: SettlementDocumentDefinition<Input, CreditInput>,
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
  definition: Pick<SettlementDocumentDefinition<never, never>, "entityType" | "list">,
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
