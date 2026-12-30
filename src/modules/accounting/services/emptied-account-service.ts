import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { closedPeriodText } from "./financial-lock-service";

/**
 * A bank account in another currency that stands at zero can't still be worth
 * dirhams: money leaves at the day's rate, not at what it came in for. What is
 * left is exchange gain or loss, booked in the entry that emptied the account.
 *
 * It is worked out anew after every change on the account, from the day of that
 * change on, so an edit or a deletion takes exactly its own part back. A closed
 * month stays as it is; what is left there is closed on the next day the
 * account is at zero, or by the valuation at month end.
 *
 * A valuation of an account that was emptied before it, by an entry that came
 * in late, valued money that was gone: what it booked goes back inside it.
 */

/** The two lines of an emptied account stand behind all others of their entry; the place tells them apart. */
export const FIRST_POSITION = 1000;

export function closeEmptiedAccounts(sqlite: Database.Database, ledgerAccountIds: Iterable<string>, fromDate: string) {
  const settings = sqlite.prepare("SELECT realized_fx_gain_account_id AS gain, realized_fx_loss_account_id AS loss FROM business_accounting_settings WHERE id = 'default'")
    .get() as { gain: string | null; loss: string | null } | undefined;
  if (!settings?.gain || !settings.loss) return;
  for (const account of new Set(ledgerAccountIds)) closeEmptied(sqlite, account, fromDate, { gain: settings.gain, loss: settings.loss });
}

function closeEmptied(sqlite: Database.Database, account: string, fromDate: string, fx: { gain: string; loss: string }) {
  const isClosed = new Map<string, boolean>();
  const closed = (date: string) => {
    if (!isClosed.has(date)) isClosed.set(date, closedPeriodText(sqlite, date) !== null);
    return isClosed.get(date)!;
  };
  const before = sqlite.prepare(`
    SELECT l.id, l.journal_entry_id AS entryId, l.position, je.date FROM journal_lines l INNER JOIN journal_entries je ON je.id = l.journal_entry_id
    WHERE l.account_id = ? AND l.position >= ${FIRST_POSITION} AND je.date >= ?
  `).all(account, fromDate) as { id: string; entryId: string; position: number; date: string }[];
  const take = sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ? AND position IN (?, ?)");
  for (const line of before) if (!closed(line.date)) take.run(line.entryId, line.position, line.position + 1);

  // Where the account stands at the end of each day, in its own currency and in the business's.
  const days = sqlite.prepare(`
    SELECT * FROM (
      SELECT date, SUM(own) OVER (ORDER BY date) AS own, SUM(base) OVER (ORDER BY date) AS base FROM (
        SELECT je.date AS date, SUM(COALESCE(jl.currency_amount_minor, 0)) AS own, SUM(jl.debit_minor - jl.credit_minor) AS base
        FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
        WHERE jl.account_id = ? GROUP BY je.date
      )
    ) WHERE date >= ? AND own = 0 ORDER BY date
  `).all(account, fromDate) as { date: string; own: number; base: number }[];
  // The last money on the account that day; a valuation is no money.
  const lastEntry = sqlite.prepare(`
    SELECT je.id, je.entry_number AS number, MAX(${FIRST_POSITION} - 1, (SELECT MAX(position) FROM journal_lines WHERE journal_entry_id = je.id)) + 1 AS position
    FROM journal_entries je WHERE je.date = ? AND je.status = 'posted' AND je.source_type NOT GLOB 'fx_revaluation*'
      AND EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.journal_entry_id = je.id AND jl.account_id = ?)
    ORDER BY je.posted_at DESC, je.rowid DESC LIMIT 1
  `);
  // On a day with a valuation only: that one, and the account its own difference is on.
  const valuation = sqlite.prepare(`
    SELECT je.id, MAX(${FIRST_POSITION} - 1, (SELECT MAX(position) FROM journal_lines WHERE journal_entry_id = je.id)) + 1 AS position,
      COALESCE((
        SELECT jl.account_id FROM journal_lines jl WHERE jl.journal_entry_id = je.id AND jl.position < ${FIRST_POSITION}
          AND jl.account_id NOT IN (SELECT account_id FROM fx_revaluation_lines WHERE revaluation_id = je.source_id) LIMIT 1
      ), (SELECT unrealized_fx_account_id FROM business_accounting_settings WHERE id = 'default')) AS unrealized
    FROM journal_entries je WHERE je.date = ? AND je.status = 'posted' AND je.source_type GLOB 'fx_revaluation*'
      AND EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.journal_entry_id = je.id AND jl.account_id = ?)
    ORDER BY je.posted_at DESC, je.rowid DESC LIMIT 1
  `);
  const insert = sqlite.prepare(`
    INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit_minor, credit_minor, position, currency_amount_minor)
    VALUES (?, ?, ?, 'Exchange difference of the emptied account', ?, ?, ?, ?)
  `);
  let booked = 0;
  for (const day of days) {
    const left = day.base + booked;
    if (left === 0 || closed(day.date)) continue;
    const [worthLess, amount] = [left > 0, Math.abs(left)];
    const result = worthLess ? fx.loss : fx.gain;
    const entry = (lastEntry.get(day.date, account) ?? valuation.get(day.date, account)) as { id: string; position: number; unrealized?: string } | undefined;
    if (!entry) continue;
    insert.run(randomUUID(), entry.id, account, worthLess ? 0 : amount, worthLess ? amount : 0, entry.position, 0);
    insert.run(randomUUID(), entry.id, entry.unrealized ?? result, worthLess ? amount : 0, worthLess ? 0 : amount, entry.position + 1, null);
    booked -= left;
  }
}
