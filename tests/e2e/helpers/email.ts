import Database from "better-sqlite3";
import { getBusinessPaths, SYSTEM_DB_PATH } from "../../../src/core/db/paths";
import { demoBusinessId } from "./session";

/**
 * Runs with an email account that is connected on paper only (nothing answers
 * there): the email window opens to be written in, where it otherwise says
 * that email isn't connected. What was set before is put back.
 */
export async function withEmailConnected(run: () => Promise<void>) {
  const file = databaseOf(demoBusinessId());
  const change = <T>(work: (db: Database.Database) => T): T => {
    const db = new Database(file, { timeout: 10_000 });
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  const before = change((db) => {
    const row = db.prepare("SELECT * FROM email_settings WHERE id = 'default'").get() as Record<string, unknown> | undefined;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO email_settings (id, sender_email, smtp_host, smtp_port, smtp_secure, is_active, created_at, updated_at) VALUES ('default', 'office@demo.example', '127.0.0.1', 9, 0, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, is_active = 1`).run(now, now);
    return row;
  });
  try {
    await run();
  } finally {
    change((db) => {
      if (before) db.prepare("UPDATE email_settings SET smtp_host = ?, smtp_port = ?, is_active = ? WHERE id = 'default'").run(before.smtp_host, before.smtp_port, before.is_active);
      else db.prepare("DELETE FROM email_settings WHERE id = 'default'").run();
    });
  }
}

function databaseOf(businessId: string): string {
  const system = new Database(SYSTEM_DB_PATH, { readonly: true });
  try {
    return getBusinessPaths((system.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(businessId) as { directory_key: string }).directory_key).database;
  } finally {
    system.close();
  }
}
