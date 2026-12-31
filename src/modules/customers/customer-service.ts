import { assertUnchanged } from "@/modules/shared/record-version";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, or, sql, type SQL } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { customers } from "@/core/db/business-schema";
import { saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { customerInputSchema, type CustomerDetails, type CustomerInput } from "./customer-input";
import { partyIdentityFormValues } from "@/modules/shared/party-identity";
import { partyIdentityColumns } from "@/core/validation/party-schemas";
import { getBaseCurrency, getCurrency } from "@/modules/currency/currency";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import type { ListSortDir } from "@/lib/list-query-params";
import {
  buildLikePattern,
  clampPositiveInt,
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
} from "@/modules/shared/list-query-helpers";
import type Database from "better-sqlite3";
import { agreedTermColumns } from "@/modules/payment-terms/payment-terms-service";
import { runBatch } from "@/modules/shared/batch";
import { partyBalancesSql } from "@/modules/shared/party-balances";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

export function listCustomers(businessId: string, userId: string, includeInactive = false) {
  const db = getBusinessDb(businessId, userId).db;
  return db
    .select()
    .from(customers)
    .where(includeInactive ? undefined : eq(customers.isActive, true))
    .orderBy(asc(customers.name))
    .all();
}

/** Filters accepted by the paginated customer list. Currently only `includeInactive`, but
 *  shaped as an object so future filters (search term, status) can be added without
 *  breaking the call signature. */
export type CustomerListFilters = {
  /** When true, inactive customers are included unless `status` narrows further. */
  includeInactive?: boolean;
  q?: string;
  status?: "" | "active" | "inactive" | string;
  sort?: string;
  dir?: ListSortDir;
  /** Maximum rows to return (server-side LIMIT). */
  take?: number;
  /** Number of rows to skip (server-side OFFSET). */
  skip?: number;
};

export type DirectoryListSummary = {
  unfilteredTotal: number;
  filteredTotal: number;
  activeCount: number;
};

/** Result of `listCustomersPaginated`. The `rows` slice is just the rows for the requested
 *  page; `total` is the filtered count across the database. */
export type PaginatedCustomers = {
  /** With what each owes in the business's own currency, as on its page; below zero when we owe them. */
  rows: (ReturnType<typeof listCustomers>[number] & { balanceMinor: number })[];
  total: number;
  summary: DirectoryListSummary & { totalOwedMinor: number };
  /** 1-indexed page number actually returned (clamped to the last valid page). */
  page: number;
  /** Rows per page that were requested. */
  pageSize: number;
  /** Total number of pages computed from `total` / `pageSize`. */
  totalPages: number;
};

/**
 * Paginated customer list with SQL filtering, sorting, and what all of them owe together.
 */
export function listCustomersPaginated(
  businessId: string,
  userId: string,
  filters: CustomerListFilters & { page?: number; pageSize?: number } = {},
): PaginatedCustomers {
  const { db, sqlite } = getBusinessDb(businessId, userId);
  const page = clampPositiveInt(filters.page, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampPositiveInt(filters.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);

  const drizzleConditions: SQL[] = [];
  const sqlConditions: string[] = [];
  const sqlValues: Array<string | number> = [];

  if (filters.status === "active" || (!filters.status && !filters.includeInactive)) {
    drizzleConditions.push(eq(customers.isActive, true));
    sqlConditions.push("is_active = 1");
  } else if (filters.status === "inactive") {
    drizzleConditions.push(eq(customers.isActive, false));
    sqlConditions.push("is_active = 0");
  }

  const likePattern = buildLikePattern(filters.q);
  if (likePattern) {
    const dLike = or(
      sql`lower(${customers.name}) LIKE ${likePattern} ESCAPE '\\'`,
      sql`lower(COALESCE(${customers.email}, '')) LIKE ${likePattern} ESCAPE '\\'`,
      sql`lower(COALESCE(${customers.phone}, '')) LIKE ${likePattern} ESCAPE '\\'`,
    );
    if (dLike) drizzleConditions.push(dLike);
    sqlConditions.push(
      "(lower(name) LIKE ? ESCAPE '\\' OR lower(COALESCE(email, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(phone, '')) LIKE ? ESCAPE '\\')",
    );
    sqlValues.push(likePattern, likePattern, likePattern);
  }

  const sqlWhere = sqlConditions.length ? `WHERE ${sqlConditions.join(" AND ")}` : "";
  const unfilteredRow = sqlite.prepare("SELECT COUNT(*) AS total FROM customers").get() as { total: number };
  const summaryRow = sqlite
    .prepare(
      `SELECT COUNT(*) AS filtered_total, COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_count,
        COALESCE(SUM(b.balance_minor), 0) AS total_owed_minor
      FROM customers LEFT JOIN (${partyBalancesSql("customer")}) b ON b.party_id = customers.id ${sqlWhere}`,
    )
    .get(...sqlValues) as { filtered_total: number; active_count: number; total_owed_minor: number };

  const total = summaryRow.filtered_total;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const effectivePage = Math.min(page, maxPage);
  const offset = (effectivePage - 1) * pageSize;

  const balance = sql<number>`COALESCE(b.balance_minor, 0)`;
  const isDesc = filters.dir === "desc";
  const sortOrder = (() => {
    switch (filters.sort) {
      case "email":
        return [isDesc ? desc(sql`lower(COALESCE(${customers.email}, ''))`) : asc(sql`lower(COALESCE(${customers.email}, ''))`), asc(customers.name)];
      case "phone":
        return [isDesc ? desc(sql`COALESCE(${customers.phone}, '')`) : asc(sql`COALESCE(${customers.phone}, '')`), asc(customers.name)];
      case "outstanding":
        return [isDesc ? desc(balance) : asc(balance), asc(customers.name)];
      case "status":
        return [isDesc ? desc(customers.isActive) : asc(customers.isActive), asc(customers.name)];
      case "name":
      default:
        return [isDesc ? desc(customers.name) : asc(customers.name), asc(customers.id)];
    }
  })();

  const whereExpr = drizzleConditions.length ? and(...drizzleConditions) : undefined;
  const rows = db
    .select({ ...getTableColumns(customers), balanceMinor: balance })
    .from(customers)
    .leftJoin(sql`(${sql.raw(partyBalancesSql("customer"))}) b`, sql`b.party_id = ${customers.id}`)
    .where(whereExpr)
    .orderBy(...sortOrder)
    .limit(pageSize)
    .offset(offset)
    .all();

  return {
    rows,
    total,
    summary: {
      unfilteredTotal: unfilteredRow.total,
      filteredTotal: total,
      activeCount: summaryRow.active_count,
      totalOwedMinor: summaryRow.total_owed_minor,
    },
    page: effectivePage,
    pageSize,
    totalPages: maxPage,
  };
}

export function getCustomer(businessId: string, userId: string, customerId: string) {
  return getBusinessDb(businessId, userId).db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
    .get();
}

/** Maps parsed form input to customer columns (empty strings become NULL). */
function customerColumns(sqlite: Database.Database, data: ReturnType<typeof customerInputSchema.parse>, baseMinorUnit: number) {
  return {
    name: data.name,
    email: data.email || null,
    phone: data.phone || null,
    ...partyIdentityColumns(data),
    tin: data.tin || null,
    einvoiceDelivery: data.einvoiceDelivery,
    buyerReference: data.buyerReference || null,
    einvoicePartyKind: data.einvoicePartyKind,
    einvoiceSameTaxGroup: data.einvoiceSameTaxGroup,
    deliveryAddress: data.deliveryAddress || null,
    ...agreedTermColumns(sqlite, data),
    creditLimitMinor: data.creditLimit ? parseCurrencyAmountToMinor(data.creditLimit, baseMinorUnit, "Credit limit") : null,
    isActive: data.isActive,
  };
}

export function createCustomer(
  businessId: string,
  userId: string,
  input: CustomerInput,
  customFieldValues?: Record<string, string>,
) {
  assertMutationPermission(businessId, userId, "sales", "create");
  const data = customerInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  // Kept up to date by the database: the currency of the customer's latest document (until then the one given, else the base).
  const base = getBaseCurrency(context.sqlite);
  const defaultCurrencyCode = data.defaultCurrencyCode ? getCurrency(context.sqlite, data.defaultCurrencyCode).code : base.code;
  const now = new Date().toISOString();
  const id = randomUUID();
  const insertCustomer = () =>
    context.db
      .insert(customers)
      .values({
        id,
        ...customerColumns(context.sqlite, data, base.minor_unit),
        defaultCurrencyCode,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  if (!customFieldValues) {
    insertCustomer();
  } else {
    // The drizzle handle and the raw sqlite handle share one connection, so the
    // customer row and its custom field values are saved atomically.
    context.sqlite.transaction(() => {
      insertCustomer();
      saveCustomFieldValuesInTransaction(context.sqlite, "customer", id, customFieldValues);
    }).immediate();
  }

  recordActivity(businessId, {
    userId,
    action: "created",
    entityType: "customer",
    entityId: id,
    entityNumber: data.name,
    summary: `Created customer ${data.name}`,
    details: { email: data.email, phone: data.phone },
  });

  return id;
}

export function updateCustomer(
  businessId: string,
  userId: string,
  customerId: string,
  input: CustomerInput,
  customFieldValues?: Record<string, string>,
) {
  assertMutationPermission(businessId, userId, "sales", "edit");
  const data = customerInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const base = getBaseCurrency(context.sqlite);
  const current = getCustomer(businessId, userId, customerId);
  if (!current) throw new Error("CUSTOMER_NOT_FOUND");
  const updateCustomerRow = () =>
    context.db
      .update(customers)
      .set({
        ...customerColumns(context.sqlite, data, base.minor_unit),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(customers.id, customerId))
      .run();
  context.sqlite.transaction(() => {
    assertUnchanged(context.sqlite, "customers", customerId, data.version, "customer");
    updateCustomerRow();
    if (customFieldValues) saveCustomFieldValuesInTransaction(context.sqlite, "customer", customerId, customFieldValues);
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "customer",
    entityId: customerId,
    entityNumber: data.name,
    summary: `Updated customer ${data.name}`,
    details: { email: data.email, phone: data.phone },
  });
  checkEInvoicesAgain(businessId, userId);
}

/** "Private person": the customer gets no e-invoice, so none of his invoices waits for a TRN any more. */
export function markCustomerPrivate(businessId: string, userId: string, customerId: string) {
  assertMutationPermission(businessId, userId, "sales", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const customer = sqlite.prepare("SELECT name, einvoice_party_kind AS kind FROM customers WHERE id = ?").get(customerId) as { name: string; kind: string | null } | undefined;
  if (!customer) throw new Error("Customer not found.");
  if (customer.kind === "consumer") return;
  sqlite.transaction(() => {
    sqlite.prepare("UPDATE customers SET einvoice_party_kind = 'consumer', updated_at = ? WHERE id = ?").run(new Date().toISOString(), customerId);
    recordActivity(businessId, { userId, action: "updated", entityType: "customer", entityId: customerId, entityNumber: customer.name, summary: `Customer ${customer.name} is a private person: no e-invoices`, sqlite });
  }).immediate();
  checkEInvoicesAgain(businessId, userId);
}

/** Fills in details the customer doesn't have yet. What somebody else entered meanwhile stays. */
export function fillInCustomer(businessId: string, userId: string, customerId: string, details: CustomerDetails) {
  assertMutationPermission(businessId, userId, "sales", "edit");
  const customer = getCustomer(businessId, userId, customerId);
  if (!customer) throw new Error("Customer not found.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const typed = Object.fromEntries(Object.entries(details).filter(([key, value]) => value && !customer[key as keyof CustomerDetails]?.trim())) as CustomerDetails;
  if (!Object.keys(typed).length) return;
  // The same rules as the customer's form.
  const { trn, addressLine1, city, countrySubdivision } = customerInputSchema.parse({ name: customer.name, ...partyIdentityFormValues(customer), ...typed });
  sqlite.transaction(() => {
    sqlite.prepare("UPDATE customers SET trn = ?, address_line_1 = ?, city = ?, country_subdivision = ?, updated_at = ? WHERE id = ?")
      .run(trn || null, addressLine1 || null, city || null, countrySubdivision || null, new Date().toISOString(), customerId);
    recordActivity(businessId, { userId, action: "updated", entityType: "customer", entityId: customerId, entityNumber: customer.name, summary: `Updated customer ${customer.name}`, details: typed, sqlite });
  }).immediate();
  checkEInvoicesAgain(businessId, userId);
}

/** Activates or deactivates several customers at once (inactive customers are hidden from pickers). */
export function setCustomersActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "sales", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const update = sqlite.prepare("UPDATE customers SET is_active = ?, updated_at = ? WHERE id = ?");
  const name = sqlite.prepare("SELECT name FROM customers WHERE id = ?");
  const now = new Date().toISOString();
  return runBatch(ids, (id) => {
    if (update.run(active ? 1 : 0, now, id).changes !== 1) throw new Error("Customer not found.");
  }, (id) => (name.get(id) as { name: string } | undefined)?.name);
}
