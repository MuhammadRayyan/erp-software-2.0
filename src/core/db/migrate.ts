import "server-only";

import { eq } from "drizzle-orm";
import { getSystemDb, getSystemSqlite, migrateSystemDatabase } from "./system";
import { businesses } from "./system-schema";
import { openBusinessDatabase } from "./business";
import { DAMAGED, isDamagedDatabase } from "./maintenance";
import { getBusinessPaths } from "./paths";
import { synchronizeBusinessBaseCurrency } from "@/modules/currency/exchange-rate";

/**
 * Brings every database up to date. A business whose file is damaged is
 * closed (`maintenance_reason`) and left out, so it can't stop the others from
 * starting; a migration that fails on a healthy business still fails the
 * whole run, because the release itself is wrong. Returns the ids left out.
 */
export function migrateDatabases(): { damaged: string[] } {
  migrateSystemDatabase(getSystemSqlite());
  const damaged: string[] = [];
  const setReason = (id: string, maintenanceReason: string | null) => getSystemDb().update(businesses).set({ maintenanceReason }).where(eq(businesses.id, id)).run();
  for (const business of getSystemDb().select().from(businesses).all()) {
    if (isDamagedDatabase(getBusinessPaths(business.directoryKey).database)) {
      damaged.push(business.id);
      setReason(business.id, DAMAGED);
      continue;
    }
    const context = openBusinessDatabase(business.directoryKey);
    synchronizeBusinessBaseCurrency(context.sqlite, business.currency);
    // Repaired by hand, or a restore the server stopped halfway (the file changes in one transaction).
    if (business.maintenanceReason) setReason(business.id, null);
  }
  return { damaged };
}
