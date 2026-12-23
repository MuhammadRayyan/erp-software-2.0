import { migrateDatabases } from "../src/core/db/migrate";

const { damaged } = migrateDatabases();
console.log("System and business databases are migrated.");
if (damaged.length > 0) console.warn(`Closed because their data file is damaged or missing: ${damaged.join(", ")}. Restore them from Platform admin > Businesses > Backups.`);
