// A separate Node process that creates (or imports) one business for an owner.
// tests/platform/audit-fixes-2026-12.test.ts starts several at once against the
// same data directory to race the business limit across processes: each prints
// "ready", waits for "go" on stdin, then prints "ok <id>" or "refused <message>".
import { readFileSync } from "node:fs";

const [mode, ownerId, backupPath] = process.argv.slice(2);
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { importBusinessBackup } = await import("../../src/core/businesses/backup-service");
const backup = mode === "import" ? readFileSync(backupPath) : null;

process.stdout.write("ready\n");
await new Promise<void>((resolve) => process.stdin.once("data", () => resolve()));

try {
  const id = backup
    ? await importBusinessBackup(backup, ownerId)
    : createBusiness({ name: `Race ${process.pid}`, country: "AE", currency: "AED", financialYearStartMonth: 1 }, ownerId).id;
  process.stdout.write(`ok ${id}\n`);
} catch (error) {
  process.stdout.write(`refused ${error instanceof Error ? error.message : String(error)}\n`);
}
process.exit(0);
