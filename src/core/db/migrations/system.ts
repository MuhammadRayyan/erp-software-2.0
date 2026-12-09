import type { SqliteMigration } from "./runner";

export const systemMigrations = [
  {
    version: 1,
    name: "phase_0_system_schema",
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "user" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "name" TEXT NOT NULL,
          "email" TEXT NOT NULL UNIQUE,
          "emailVerified" INTEGER NOT NULL DEFAULT 0,
          "image" TEXT,
          "createdAt" INTEGER NOT NULL,
          "updatedAt" INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS "session" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "expiresAt" INTEGER NOT NULL,
          "token" TEXT NOT NULL UNIQUE,
          "createdAt" INTEGER NOT NULL,
          "updatedAt" INTEGER NOT NULL,
          "ipAddress" TEXT,
          "userAgent" TEXT,
          "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");
        CREATE TABLE IF NOT EXISTS "account" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "accountId" TEXT NOT NULL,
          "providerId" TEXT NOT NULL,
          "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
          "accessToken" TEXT,
          "refreshToken" TEXT,
          "idToken" TEXT,
          "accessTokenExpiresAt" INTEGER,
          "refreshTokenExpiresAt" INTEGER,
          "scope" TEXT,
          "password" TEXT,
          "createdAt" INTEGER NOT NULL,
          "updatedAt" INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId");
        CREATE TABLE IF NOT EXISTS "verification" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "identifier" TEXT NOT NULL,
          "value" TEXT NOT NULL,
          "expiresAt" INTEGER NOT NULL,
          "createdAt" INTEGER,
          "updatedAt" INTEGER
        );
        CREATE INDEX IF NOT EXISTS "verification_identifier_idx"
          ON "verification" ("identifier");
        CREATE TABLE IF NOT EXISTS "businesses" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "name" TEXT NOT NULL,
          "country" TEXT NOT NULL,
          "currency" TEXT NOT NULL,
          "financial_year_start_month" INTEGER NOT NULL,
          "directory_key" TEXT NOT NULL UNIQUE,
          "archived" INTEGER NOT NULL DEFAULT 0,
          "created_at" TEXT NOT NULL,
          "updated_at" TEXT NOT NULL,
          "last_opened_at" TEXT
        );
        CREATE TABLE IF NOT EXISTS "business_memberships" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "business_id" TEXT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
          "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
          "role" TEXT NOT NULL CHECK ("role" IN ('administrator', 'standard')),
          "modules_json" TEXT NOT NULL,
          "created_at" TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "membership_business_user_idx"
          ON "business_memberships" ("business_id", "user_id");
      `);
    },
  },
  {
    version: 2,
    name: "phase_1_user_settings",
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "user_settings" (
          "user_id" TEXT PRIMARY KEY NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
          "theme_font" TEXT NOT NULL DEFAULT 'inter',
          "theme_size" TEXT NOT NULL DEFAULT 'normal'
        );
      `);
    },
  },
  {
    version: 3,
    name: "review_4_user_business_preferences",
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "user_business_preferences" (
          "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
          "business_id" TEXT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
          "key" TEXT NOT NULL,
          "value" TEXT NOT NULL,
          "updated_at" INTEGER NOT NULL,
          PRIMARY KEY ("user_id", "business_id", "key")
        );
        CREATE INDEX IF NOT EXISTS "user_business_pref_business_idx"
          ON "user_business_preferences" ("business_id");
      `);
    },
  },
  {
    version: 4,
    name: "phase_11_system_logs",
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "system_logs" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "level" TEXT NOT NULL CHECK ("level" IN ('debug', 'info', 'warn', 'error')),
          "message" TEXT NOT NULL,
          "trace_id" TEXT,
          "span_id" TEXT,
          "business_id" TEXT,
          "user_id" TEXT,
          "metadata_json" TEXT,
          "created_at" TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "system_logs_created_idx"
          ON "system_logs" ("created_at" DESC);
        CREATE INDEX IF NOT EXISTS "system_logs_business_idx"
          ON "system_logs" ("business_id");
        CREATE INDEX IF NOT EXISTS "system_logs_level_idx"
          ON "system_logs" ("level");
      `);
    },
  },
  {
    version: 5,
    name: "phase_12_super_admin_and_business_status",
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE "user" ADD COLUMN "is_super_admin" INTEGER NOT NULL DEFAULT 0;
        CREATE TRIGGER IF NOT EXISTS "prevent_superadmin_deletion"
        BEFORE DELETE ON "user"
        FOR EACH ROW
        WHEN OLD.is_super_admin = 1
        BEGIN
          SELECT RAISE(ABORT, 'IMMUTABLE_ROOT_ACCOUNT: Super-admin cannot be deleted.');
        END;
        ALTER TABLE "businesses" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'suspended', 'trash'));
      `);
    },
  },
  {
    version: 6,
    name: "phase_13_tenants_and_quotas",
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE "user" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'suspended'));
        ALTER TABLE "user" ADD COLUMN "max_businesses" INTEGER NOT NULL DEFAULT 3;
        ALTER TABLE "user" ADD COLUMN "max_users" INTEGER NOT NULL DEFAULT 5;
        ALTER TABLE "user" ADD COLUMN "is_tenant_admin" INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE "user" ADD COLUMN "created_by_user_id" TEXT;
        ALTER TABLE "businesses" ADD COLUMN "owner_user_id" TEXT;

        CREATE INDEX IF NOT EXISTS "businesses_owner_user_idx" ON "businesses" ("owner_user_id");
        CREATE INDEX IF NOT EXISTS "user_created_by_user_idx" ON "user" ("created_by_user_id");

        UPDATE "businesses"
        SET "owner_user_id" = (
          SELECT "user_id"
          FROM "business_memberships"
          WHERE "business_memberships"."business_id" = "businesses"."id"
            AND "business_memberships"."role" = 'administrator'
          ORDER BY "business_memberships"."created_at" ASC
          LIMIT 1
        )
        WHERE "owner_user_id" IS NULL;

        UPDATE "user"
        SET "is_tenant_admin" = 1
        WHERE "is_super_admin" = 0
          AND "id" IN (SELECT DISTINCT "owner_user_id" FROM "businesses" WHERE "owner_user_id" IS NOT NULL);
      `);
    },
  },
  {
    version: 7,
    name: "membership_approval_controls",
    up(sqlite) {
      const cols = (sqlite.prepare(`PRAGMA table_info("business_memberships")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("requires_approval")) {
        sqlite.exec(`ALTER TABLE "business_memberships" ADD COLUMN "requires_approval" INTEGER NOT NULL DEFAULT 0;`);
      }
    },
  },
  {
    version: 8,
    name: "tenant_allowed_modules",
    up(sqlite) {
      // NULL = every module. Otherwise a JSON array of module keys the super admin
      // allows for this tenant; applies to every business the tenant owns.
      const cols = (sqlite.prepare(`PRAGMA table_info("user")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("allowed_modules_json")) {
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "allowed_modules_json" TEXT;`);
      }
    },
  },
  {
    version: 9,
    name: "platform_settings",
    up(sqlite) {
      // Platform-wide key/value settings managed by platform admins (e.g. the
      // sender used for account invites and password resets). Secrets are sealed.
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "platform_settings" (
          "key" TEXT PRIMARY KEY NOT NULL,
          "value" TEXT NOT NULL,
          "updated_at" TEXT NOT NULL,
          "updated_by_user_id" TEXT
        );
      `);
    },
  },
  {
    version: 10,
    name: "user_settings_theme_and_density",
    up(sqlite) {
      // Colour theme and table density were kept only in the browser; store them
      // with font and text size so they follow the person to any device. NULL
      // until first set: the app then adopts the browser's current choice.
      const cols = (sqlite.prepare(`PRAGMA table_info("user_settings")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("theme_mode")) {
        sqlite.exec(`ALTER TABLE "user_settings" ADD COLUMN "theme_mode" TEXT;`);
      }
      if (!cols.includes("table_density")) {
        sqlite.exec(`ALTER TABLE "user_settings" ADD COLUMN "table_density" TEXT;`);
      }
    },
  },
] satisfies readonly SqliteMigration[];
