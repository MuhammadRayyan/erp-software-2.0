/**
 * Data for the speed check (check.mjs): the demo business, which has a bit of
 * everything, and a large one (5,000 invoices, 1,667 bills, 2,500 receipts), in
 * the disposable folder ERP_DATA_DIR. Writes their ids to SPEED_META.
 */
import { writeFileSync } from "node:fs";

if (!process.env.ERP_DATA_DIR?.includes("erp-speed-") || !process.env.SPEED_META) throw new Error("The speed fixture needs its own disposable folder.");
Object.assign(process.env, { ERP_MIGRATION_MODE: "auto", NODE_ENV: "test" });
const { closeAllBusinessConnections } = await import("../../src/core/db/business");
const { getSystemSqlite } = await import("../../src/core/db/system");
const { seedDemoData } = await import("../../src/core/db/seed");
const { importManagerBackupToNewBusiness } = await import("../../src/modules/migration/manager-importer");
const { buildSyntheticManagerBackup } = await import("../../tests/support/synthetic-manager-backup");

const { business, admin } = await seedDemoData();
getSystemSqlite().prepare("UPDATE user SET max_businesses = 50 WHERE id = ?").run(admin.id);
const large = await importManagerBackupToNewBusiness(
  buildSyntheticManagerBackup({ invoices: 5_000, customers: 400, suppliers: 150 }),
  admin.id,
  { documentStatus: "posted" },
);
closeAllBusinessConnections();
writeFileSync(process.env.SPEED_META, JSON.stringify({ small: business.id, large: large.businessId, email: "admin@demo.local", password: "demo12345" }));
