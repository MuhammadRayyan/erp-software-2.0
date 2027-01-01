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
  {
    version: 11,
    name: "audit_events_and_membership_status",
    up(sqlite) {
      // 1. Append-only audit trail for security-relevant actions. No foreign keys:
      //    events outlive the businesses and people they mention.
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "audit_events" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "at" TEXT NOT NULL,
          "actor_user_id" TEXT,
          "actor_kind" TEXT NOT NULL CHECK ("actor_kind" IN ('user', 'platform_admin', 'system')),
          "business_id" TEXT,
          "action" TEXT NOT NULL,
          "target_type" TEXT,
          "target_id" TEXT,
          "ip" TEXT,
          "metadata_json" TEXT
        );
        CREATE INDEX IF NOT EXISTS "audit_events_at_idx" ON "audit_events" ("at");
        CREATE INDEX IF NOT EXISTS "audit_events_business_idx" ON "audit_events" ("business_id", "at");
        CREATE INDEX IF NOT EXISTS "audit_events_actor_idx" ON "audit_events" ("actor_user_id", "at");
        CREATE INDEX IF NOT EXISTS "audit_events_action_idx" ON "audit_events" ("action", "at");
        CREATE TRIGGER IF NOT EXISTS "audit_events_no_update"
        BEFORE UPDATE ON "audit_events"
        BEGIN
          SELECT RAISE(ABORT, 'AUDIT_EVENTS_APPEND_ONLY: audit events cannot be changed.');
        END;
        CREATE TRIGGER IF NOT EXISTS "audit_events_no_delete"
        BEFORE DELETE ON "audit_events"
        BEGIN
          SELECT RAISE(ABORT, 'AUDIT_EVENTS_APPEND_ONLY: audit events cannot be deleted.');
        END;
      `);

      // 2. Suspension by a business administrator lives on the membership;
      //    "user".status is the platform admin's account-wide switch only.
      const membershipCols = (sqlite.prepare(`PRAGMA table_info("business_memberships")`).all() as { name: string }[]).map((c) => c.name);
      if (!membershipCols.includes("status")) {
        sqlite.exec(`ALTER TABLE "business_memberships" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'suspended'));`);
      }

      // Existing account-wide suspensions: a business administrator could only
      // suspend team members (never account owners or platform admins), so a
      // suspended team member whose latest platform-admin status change was a
      // reactivation was suspended since by a business admin. Move that
      // suspension to every membership they have (the same reach it had) and
      // clear the account-wide flag. Owners, platform admins, team members the
      // platform admin suspended, and team members with no platform status
      // line at all (system logs are pruned after 90 days, so who suspended
      // them is unknown) keep the account-wide suspension: the safer side,
      // which the platform admin can lift.
      const suspended = sqlite
        .prepare(`SELECT "id", "email" FROM "user" WHERE "status" = 'suspended' AND "is_super_admin" = 0 AND "is_tenant_admin" = 0`)
        .all() as { id: string; email: string }[];
      const latestPlatformChange = sqlite.prepare(`
        SELECT "message" FROM "system_logs"
        WHERE "message" LIKE ? ESCAPE '\\' AND "message" LIKE '%status changed to %'
        ORDER BY "created_at" DESC LIMIT 1
      `);
      const suspendMemberships = sqlite.prepare(`UPDATE "business_memberships" SET "status" = 'suspended' WHERE "user_id" = ?`);
      const reactivateUser = sqlite.prepare(`UPDATE "user" SET "status" = 'active' WHERE "id" = ?`);
      for (const user of suspended) {
        const pattern = `%(${user.email.replace(/[\\%_]/g, (c) => `\\${c}`)})%`;
        const latest = latestPlatformChange.get(pattern) as { message: string } | undefined;
        if (!latest || latest.message.includes("status changed to 'suspended'")) continue;
        suspendMemberships.run(user.id);
        reactivateUser.run(user.id);
      }

      // 3. Everyone who owns a business is an account owner (v6 did the same for
      //    owners at that time); quota and module limits apply to account owners only.
      sqlite.exec(`
        UPDATE "user" SET "is_tenant_admin" = 1
        WHERE "is_super_admin" = 0 AND "is_tenant_admin" = 0
          AND "id" IN (SELECT DISTINCT "owner_user_id" FROM "businesses" WHERE "owner_user_id" IS NOT NULL AND "status" != 'trash');
      `);
    },
  },
  {
    version: 12,
    name: "account_plans_and_trials",
    up(sqlite) {
      // SaaS groundwork: the account holder's plan, trial end and account
      // status sit on the user row next to the existing limits (max_businesses,
      // max_users, allowed_modules_json), named so they can move to an
      // accounts table later unchanged. Every existing account becomes
      // Custom / active: its limits and modules stay exactly as they were.
      const cols = (sqlite.prepare(`PRAGMA table_info("user")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("plan_key")) {
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "plan_key" TEXT NOT NULL DEFAULT 'custom' CHECK ("plan_key" IN ('trial', 'solo', 'business', 'plus', 'custom'));`);
      }
      if (!cols.includes("trial_ends_at")) {
        // The instant the trial ends (ISO, UTC): midnight after its last day in Asia/Dubai.
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "trial_ends_at" TEXT;`);
      }
      if (!cols.includes("account_status")) {
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "account_status" TEXT NOT NULL DEFAULT 'active' CHECK ("account_status" IN ('active', 'trialing', 'read_only'));`);
      }
    },
  },
  {
    version: 13,
    name: "account_features_and_invite_sent",
    up(sqlite) {
      // Account features: only what differs from the defaults in code, so
      // NULL (every existing account) keeps everything it has today.
      const cols = (sqlite.prepare(`PRAGMA table_info("user")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("account_features_json")) {
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "account_features_json" TEXT;`);
      }
      // An account can now be created without an invite. Until v13 anyone
      // without a password had always been emailed an invite (creating an
      // account needed an invite or a password), so they keep showing "Invited".
      if (!cols.includes("invite_sent_at")) {
        sqlite.exec(`ALTER TABLE "user" ADD COLUMN "invite_sent_at" TEXT;`);
        sqlite.exec(`
          UPDATE "user"
          SET "invite_sent_at" = strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt" / 1000.0, 'unixepoch')
          WHERE NOT EXISTS (SELECT 1 FROM "account" WHERE "account"."userId" = "user"."id" AND "account"."password" IS NOT NULL AND "account"."password" != '');
        `);
      }
    },
  },
  {
    version: 14,
    name: "business_soft_delete",
    up(sqlite) {
      // Deleting a business from My businesses now only marks it deleted
      // (status 'trash', which every access, list and limit check already
      // skips): its database and files stay so the platform admin can restore
      // it or hand the owner a backup. When and by whom, for the admin's list.
      const cols = (sqlite.prepare(`PRAGMA table_info("businesses")`).all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes("deleted_at")) {
        sqlite.exec(`ALTER TABLE "businesses" ADD COLUMN "deleted_at" TEXT;`);
      }
      if (!cols.includes("deleted_by_user_id")) {
        sqlite.exec(`ALTER TABLE "businesses" ADD COLUMN "deleted_by_user_id" TEXT;`);
      }
    },
  },
  {
    version: 15,
    name: "every_account_on_custom",
    up(sqlite) {
      // There are no plans to choose any more (owner decision 2026-12-18):
      // every account is Custom, its limits and modules set by hand. Accounts
      // on Trial, Solo, Business or Plus keep the limits and modules they have
      // now; a trial ends (no end date, no document cap, no watermark) and its
      // account is active. Only the platform admin's read-only switch stays.
      sqlite.exec(`
        UPDATE "user"
        SET "plan_key" = 'custom',
            "trial_ends_at" = NULL,
            "account_status" = CASE WHEN "account_status" = 'read_only' THEN 'read_only' ELSE 'active' END
        WHERE "plan_key" != 'custom' OR "trial_ends_at" IS NOT NULL OR "account_status" NOT IN ('active', 'read_only');
      `);
    },
  },
  {
    version: 16,
    name: "auth_dates_as_text",
    up(sqlite) {
      // People added by the app had their dates stored as numbers while Better
      // Auth stores ISO text; its session cache refused the numbers.
      for (const table of ["user", "session", "account", "verification"]) {
        const dates = (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((column) => column.name).filter((name) => ["createdAt", "updatedAt", "expiresAt", "accessTokenExpiresAt", "refreshTokenExpiresAt"].includes(name));
        for (const column of dates) {
          sqlite.exec(`UPDATE "${table}" SET "${column}" = strftime('%Y-%m-%dT%H:%M:%fZ', "${column}" / 1000.0, 'unixepoch') WHERE typeof("${column}") IN ('integer', 'real')`);
        }
      }
    },
  },
  {
    version: 17,
    name: "restore_points_and_maintenance",
    up(sqlite) {
      // Restore points: copies of a business's database kept beside it, listed
      // here so they survive the restore of the business itself.
      // `maintenance_reason` closes one business (being restored, or its
      // database damaged) while every other one keeps working.
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS "business_restore_points" (
          "id" TEXT PRIMARY KEY NOT NULL,
          "business_id" TEXT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
          "kind" TEXT NOT NULL CHECK ("kind" IN ('manual', 'daily', 'before_restore')),
          "schema_version" INTEGER NOT NULL,
          "size_bytes" INTEGER NOT NULL,
          "created_by_user_id" TEXT,
          "created_at" TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "business_restore_points_business_idx" ON "business_restore_points" ("business_id", "created_at");
      `);
      const columns = (sqlite.prepare(`PRAGMA table_info("businesses")`).all() as { name: string }[]).map((column) => column.name);
      if (!columns.includes("maintenance_reason")) sqlite.exec(`ALTER TABLE "businesses" ADD COLUMN "maintenance_reason" TEXT;`);
    },
  },
  {
    version: 18,
    name: "user_settings_colours_and_ui_state",
    up(sqlite) {
      // Colour style, sidebar style and how the person left the app (narrow
      // sidebar, closed menu groups, column widths) were kept in the browser;
      // now they belong to the login. NULL until chosen.
      const columns = (sqlite.prepare(`PRAGMA table_info("user_settings")`).all() as { name: string }[]).map((column) => column.name);
      for (const column of ["theme_accent", "nav_style", "ui_state_json"]) {
        if (!columns.includes(column)) sqlite.exec(`ALTER TABLE "user_settings" ADD COLUMN "${column}" TEXT;`);
      }
    },
  },
  {
    version: 19,
    name: "remove_requires_approval",
    up(sqlite) {
      // The approval process was taken out (business v104 drops its tables).
      const columns = (sqlite.prepare(`PRAGMA table_info("business_memberships")`).all() as { name: string }[]).map((column) => column.name);
      if (columns.includes("requires_approval")) sqlite.exec(`ALTER TABLE "business_memberships" DROP COLUMN "requires_approval";`);
    },
  },
] satisfies readonly SqliteMigration[];
