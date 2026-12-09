import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";

// Next.js builds collect page data in several worker processes at once; on a
// fresh data directory each one migrates the system database. They must not
// trip over each other (each migration applies exactly once).
test("parallel processes migrating a fresh system database all succeed", async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "erp-migration-race-"));
  try {
    const script = 'import("./src/core/db/system.ts").then((m) => { m.migrateSystemDatabase(); console.log("ok"); })';
    const runs = Array.from({ length: 4 }, () =>
      new Promise<{ code: number | null; output: string }>((resolve) => {
        const child = spawn(process.execPath, ["--import", "tsx", "--import", "./scripts/server-only-node.mjs", "-e", script], {
          cwd: process.cwd(),
          env: { ...process.env, ERP_DATA_DIR: dataDir },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("close", (code) => resolve({ code, output }));
      }),
    );
    const results = await Promise.all(runs);
    for (const result of results) assert.equal(result.code, 0, result.output);

    const sqlite = new Database(path.join(dataDir, "system", "system.sqlite"), { readonly: true });
    const rows = sqlite.prepare("SELECT version, COUNT(*) AS n FROM schema_migrations GROUP BY version").all() as { version: number; n: number }[];
    sqlite.close();
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.n === 1));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
