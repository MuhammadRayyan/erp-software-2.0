import "server-only";

import { customType, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * A date in a table Better Auth reads too: stored as ISO text, the way it
 * writes them. Numbers here failed its session cache check on every request.
 */
const authTimestamp = customType<{ data: Date; driverData: string | number }>({
  dataType: () => "integer",
  toDriver: (value) => value.toISOString(),
  fromDriver: (value) => new Date(value),
});

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: integer("version").primaryKey(),
  name: text("name").notNull(),
  appliedAt: text("applied_at").notNull(),
});

export const users = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: authTimestamp("createdAt").notNull(),
  updatedAt: authTimestamp("updatedAt").notNull(),
  isSuperAdmin: integer("is_super_admin", { mode: "boolean" }).notNull().default(false),
  status: text("status", { enum: ["active", "suspended"] }).notNull().default("active"),
  maxBusinesses: integer("max_businesses").notNull().default(3),
  maxUsers: integer("max_users").notNull().default(5),
  isTenantAdmin: integer("is_tenant_admin", { mode: "boolean" }).notNull().default(false),
  createdByUserId: text("created_by_user_id"),
  allowedModulesJson: text("allowed_modules_json"),
  /** System v12: plan (see core/admin/plans.ts). Every account is 'custom' since v15 (no plan to choose). */
  planKey: text("plan_key", { enum: ["trial", "solo", "business", "plus", "custom"] }).notNull().default("custom"),
  /** ISO instant the trial ends (midnight after its last day, Asia/Dubai); null when not on a trial. */
  trialEndsAt: text("trial_ends_at"),
  accountStatus: text("account_status", { enum: ["active", "trialing", "read_only"] }).notNull().default("active"),
  /** System v13: features that differ from their defaults (see core/permissions/account-features.ts); null = all defaults. */
  accountFeaturesJson: text("account_features_json"),
  /** System v13: when the account's invite was last emailed (ISO); null = never sent. */
  inviteSentAt: text("invite_sent_at"),
},(table) => [index("user_created_by_user_idx").on(table.createdByUserId)]);

export const userSettings = sqliteTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  themeFont: text("theme_font").notNull().default("inter"),
  themeSize: text("theme_size").notNull().default("normal"),
  /** NULL until first saved; the browser's current theme is then adopted. */
  themeMode: text("theme_mode"),
  /** NULL until first saved; the browser's current density is then adopted. */
  tableDensity: text("table_density"),
  /** System v18: colour style and sidebar style (modules/appearance/appearance-options.ts); null = never chosen. */
  themeAccent: text("theme_accent"),
  navStyle: text("nav_style"),
  /** System v18: how the person left the app (modules/appearance/ui-state.ts); null = nothing yet. */
  uiStateJson: text("ui_state_json"),
});

export const sessions = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: authTimestamp("expiresAt").notNull(),
    token: text("token").notNull().unique(),
    createdAt: authTimestamp("createdAt").notNull(),
    updatedAt: authTimestamp("updatedAt").notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const authAccounts = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: authTimestamp("accessTokenExpiresAt"),
    refreshTokenExpiresAt: authTimestamp("refreshTokenExpiresAt"),
    scope: text("scope"),
    password: text("password"),
    createdAt: authTimestamp("createdAt").notNull(),
    updatedAt: authTimestamp("updatedAt").notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verifications = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: authTimestamp("expiresAt").notNull(),
    createdAt: authTimestamp("createdAt"),
    updatedAt: authTimestamp("updatedAt"),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const businesses = sqliteTable("businesses", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  country: text("country").notNull(),
  currency: text("currency").notNull(),
  financialYearStartMonth: integer("financial_year_start_month").notNull(),
  directoryKey: text("directory_key").notNull().unique(),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  status: text("status", { enum: ["active", "suspended", "trash"] }).notNull().default("active"),
  ownerUserId: text("owner_user_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  lastOpenedAt: text("last_opened_at"),
  /** Set when the owner (or the platform admin) deleted it: status is then 'trash'. */
  deletedAt: text("deleted_at"),
  deletedByUserId: text("deleted_by_user_id"),
  /** Why it is closed to everyone for now (being restored, or its database is damaged); null when open. */
  maintenanceReason: text("maintenance_reason"),
}, (table) => [index("businesses_owner_user_idx").on(table.ownerUserId)]);

/** Copies of a business to put it back to (restore-point-service.ts). */
export const businessRestorePoints = sqliteTable("business_restore_points", {
  id: text("id").primaryKey(),
  businessId: text("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["manual", "daily", "before_restore"] }).notNull(),
  schemaVersion: integer("schema_version").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdByUserId: text("created_by_user_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("business_restore_points_business_idx").on(table.businessId, table.createdAt)]);

export const memberships = sqliteTable(
  "business_memberships",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["administrator", "standard"] }).notNull(),
    modulesJson: text("modules_json").notNull(),
    requiresApproval: integer("requires_approval", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    /** Suspended by a business administrator: no access to this business. */
    status: text("status", { enum: ["active", "suspended"] }).notNull().default("active"),
  },
  (table) => [uniqueIndex("membership_business_user_idx").on(table.businessId, table.userId)],
);

/**
 * Per-user, per-business UI preferences. Each row is one key/value pair
 * (e.g. `cols.sales-invoices` → `{"dueDate":false}`). Used to sync UI
 * state — column visibility, KPI card toggles, etc. — across devices for
 * the same account+business combination. The composite primary key
 * guarantees one value per (user, business, key).
 */
export const userBusinessPreferences = sqliteTable(
  "user_business_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: authTimestamp("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.businessId, table.key] }),
    index("user_business_pref_business_idx").on(table.businessId),
  ],
);

export const systemLogs = sqliteTable(
  "system_logs",
  {
    id: text("id").primaryKey(),
    level: text("level", { enum: ["debug", "info", "warn", "error"] }).notNull(),
    message: text("message").notNull(),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    businessId: text("business_id"),
    userId: text("user_id"),
    metadataJson: text("metadata_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("system_logs_created_idx").on(table.createdAt),
    index("system_logs_business_idx").on(table.businessId),
    index("system_logs_level_idx").on(table.level),
  ],
);


/**
 * Append-only audit trail (system v11): triggers refuse UPDATE and DELETE.
 * Write through `recordAuditEvent` in core/admin/audit-service.
 */
export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    at: text("at").notNull(),
    actorUserId: text("actor_user_id"),
    actorKind: text("actor_kind", { enum: ["user", "platform_admin", "system"] }).notNull(),
    businessId: text("business_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    ip: text("ip"),
    metadataJson: text("metadata_json"),
  },
  (table) => [
    index("audit_events_at_idx").on(table.at),
    index("audit_events_business_idx").on(table.businessId, table.at),
    index("audit_events_actor_idx").on(table.actorUserId, table.at),
    index("audit_events_action_idx").on(table.action, table.at),
  ],
);

/** Platform-wide settings (key → JSON value) managed by platform admins. */
export const platformSettings = sqliteTable("platform_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedByUserId: text("updated_by_user_id"),
});
