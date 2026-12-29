import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { validIsoDate } from "@/core/dates";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import type { DocumentListQuery } from "@/lib/list-query-params";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { buildLikePattern, resolvePage, resolveSortSql } from "@/modules/shared/list-query-helpers";
import { guessMapping, mapCsvRows, mappingComplete, parseCsv, rememberedMapping, statementFingerprints, type CsvMapping, type CsvTable } from "./csv-import";
import { bankAccountCurrency, type BankCurrency } from "./bank-currency";
import { statementFileProblem, type StatementLeftOut, type StatementPreview } from "./statement-file";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

function openForImport(businessId: string, userId: string, bankAccountId: string, fileName: string, csvText: string) {
  const problem = statementFileProblem(fileName, 0);
  if (problem) throw new Error(problem);
  const { sqlite } = getBusinessDb(businessId, userId);
  const bank = sqlite.prepare("SELECT id, name, is_cash_account, is_active FROM bank_accounts WHERE id = ?")
    .get(bankAccountId) as { id: string; name: string; is_cash_account: number; is_active: number } | undefined;
  if (!bank || !bank.is_active) throw new Error("Bank account not found or inactive.");
  if (bank.is_cash_account) throw new Error("Statements can’t be imported into cash accounts.");
  // Statement amounts are in the account's own currency.
  return { sqlite, bank, currency: bankAccountCurrency(sqlite, bank.id), table: parseCsv(csvText) };
}

/** The payments of the file, which of them are new, and why it can't be imported, if so. */
function readStatement(sqlite: Sqlite, bankAccountId: string, currency: BankCurrency, table: CsvTable, mapping: CsvMapping) {
  const read = mapCsvRows(table, mapping, currency.code, currency.minorUnit);
  const stored = new Map((sqlite.prepare("SELECT fingerprint, transaction_date, amount_minor FROM bank_statement_lines WHERE bank_account_id = ?")
    .all(bankAccountId) as { fingerprint: string; transaction_date: string; amount_minor: number }[])
    .map((line) => [line.fingerprint, { transactionDate: line.transaction_date, amountMinor: line.amount_minor }]));
  const fingerprints = statementFingerprints(bankAccountId, read.rows, stored);
  const lines = read.rows.map((row, index) => ({ ...row, fingerprint: fingerprints[index], here: stored.has(fingerprints[index]) }));
  const money = (minor: number) => formatMoney(minor, currency.code, currency.minorUnit);
  const { balance } = read;
  const problem = !lines.length ? read.leftOut.find((row) => row.wrong)?.reason ?? "There are no payments in this file."
    : balance && "row" in balance ? `Row ${balance.row} doesn’t fit the balance: ${money(balance.fromMinor)} and ${money(balance.amountMinor)} don’t make ${money(balance.toMinor)}. Check the columns. If the balance column holds something else, choose “Not used”.`
      : null;
  return { ...read, lines, problem };
}

const PREVIEW_LINES = 50;
const PREVIEW_LEFT_OUT = 100;

/** What importing this file would do. Without `mapping` the columns are chosen as last time, or by their headings. */
export function previewBankStatement(businessId: string, userId: string, bankAccountId: string, fileName: string, csvText: string, mapping?: CsvMapping): StatementPreview {
  assertMutationPermission(businessId, userId, "banking", "create");
  const { sqlite, currency, table } = openForImport(businessId, userId, bankAccountId, fileName, csvText);
  const chosen = { ...guessMapping(table, currency.code), ...(mapping ?? rememberedMapping(table, sqlite.prepare("SELECT mapping_json FROM bank_statement_imports WHERE bank_account_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20").pluck().all(bankAccountId) as string[], currency.code)) };
  const preview: StatementPreview = {
    columns: table.headers.map((name, index) => ({ name, example: table.rows.find((row) => row[index])?.[index].slice(0, 40) ?? "" })),
    mapping: chosen, problem: null, chooseColumns: !mappingComplete(chosen), dateQuestion: null,
    lines: [], newCount: 0, moneyInMinor: 0, moneyOutMinor: 0, balance: null, leftOut: [], leftOutCount: 0,
  };
  if (preview.chooseColumns) return preview;
  const { lines, leftOut, balance, dateQuestion, problem } = readStatement(sqlite, bankAccountId, currency, table, chosen);
  const fresh = lines.filter((line) => !line.here);
  const all: StatementLeftOut[] = [
    ...leftOut.filter((row) => row.wrong), ...leftOut.filter((row) => !row.wrong),
    ...lines.filter((line) => line.here).map((line) => ({ row: line.row, text: `${formatDate(line.transactionDate)} · ${line.description} · ${formatMoney(line.amountMinor, currency.code, currency.minorUnit)}`, reason: "Already imported", wrong: false })),
  ];
  return {
    ...preview, problem, dateQuestion,
    lines: fresh.slice(0, PREVIEW_LINES).map(({ row, transactionDate, description, reference, amountMinor }) => ({ row, transactionDate, description, reference, amountMinor })),
    newCount: fresh.length,
    moneyInMinor: fresh.reduce((sum, line) => sum + Math.max(line.amountMinor, 0), 0),
    moneyOutMinor: fresh.reduce((sum, line) => sum + Math.max(-line.amountMinor, 0), 0),
    balance: balance && "openingMinor" in balance ? balance : null,
    leftOut: all.slice(0, PREVIEW_LEFT_OUT), leftOutCount: all.length,
  };
}

export function importBankStatement(
  businessId: string,
  userId: string,
  bankAccountId: string,
  fileName: string,
  csvText: string,
  mapping: CsvMapping,
) {
  assertMutationPermission(businessId, userId, "banking", "create");
  const { sqlite, bank, currency, table } = openForImport(businessId, userId, bankAccountId, fileName, csvText);
  const importId = randomUUID();
  const now = new Date().toISOString();
  return sqlite.transaction(() => {
    const read = readStatement(sqlite, bankAccountId, currency, table, mapping);
    if (read.problem) throw new Error(read.problem);
    const fresh = read.lines.filter((line) => !line.here);
    const importedCount = fresh.length;
    const duplicateCount = read.lines.length - importedCount;
    const leftOutCount = read.leftOut.length;
    sqlite.prepare(`
      INSERT INTO bank_statement_imports (
        id, bank_account_id, file_name, row_count, imported_count, duplicate_count,
        mapping_json, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)
    `).run(importId, bankAccountId, fileName.slice(0, 255), read.lines.length, importedCount, duplicateCount,
      // The headings are kept so that the next file with the same ones is read the same way.
      JSON.stringify({ ...read.mapping, headers: table.headers }), userId, now);
    const insert = sqlite.prepare(`
      INSERT INTO bank_statement_lines (
        id, import_id, bank_account_id, transaction_date, value_date, description,
        reference, amount_minor, external_id, fingerprint, match_status,
        matched_source_type, matched_source_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', NULL, NULL, ?)
    `);
    for (const row of fresh) {
      insert.run(randomUUID(), importId, bankAccountId, row.transactionDate,
        row.valueDate, row.description, row.reference, row.amountMinor, row.externalId, row.fingerprint, now);
    }
    recordActivity(businessId, {
      userId,
      action: "imported",
      entityType: "bank_statement",
      entityId: bankAccountId,
      entityNumber: bank.name,
      summary: `Imported statement "${fileName.slice(0, 255)}" into ${bank.name}: ${countLabel(importedCount, "line")}${duplicateCount ? `, ${duplicateCount} already there` : ""}${leftOutCount ? `, ${leftOutCount} left out` : ""}`,
      details: { importId, importedCount, duplicateCount, leftOutCount },
      sqlite,
    });
    return { importId, rowCount: read.lines.length, importedCount, duplicateCount, leftOutCount };
  }).immediate();
}

/** Whether a statement was ever imported: without one there is nothing to reconcile with. */
export function hasStatementLines(businessId: string, userId: string, bankAccountId: string) {
  return Boolean(getBusinessDb(businessId, userId).sqlite.prepare("SELECT 1 FROM bank_statement_lines WHERE bank_account_id = ? LIMIT 1").get(bankAccountId));
}

/** A statement line nothing stands on: not matched, not in a reconciliation, no draft made from it. */
const FREE_LINE = `bsl.match_status IN ('unmatched', 'ignored')
  AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_items bri WHERE bri.statement_line_id = bsl.id)
  AND bsl.id NOT IN (SELECT statement_line_id FROM bank_transactions WHERE statement_line_id IS NOT NULL)`;

export type StatementImportRow = {
  id: string; file_name: string; row_count: number; imported_count: number;
  duplicate_count: number; created_by: string; created_at: string;
  /** Lines still there, and those of them `deleteStatementImport` takes away. */
  line_count: number; free_count: number;
};

export function listStatementImports(businessId: string, userId: string, bankAccountId: string) {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT bsi.id, bsi.file_name, bsi.row_count, bsi.imported_count, bsi.duplicate_count, bsi.created_by, bsi.created_at,
      COUNT(bsl.id) AS line_count, COALESCE(SUM(CASE WHEN ${FREE_LINE} THEN 1 ELSE 0 END), 0) AS free_count
    FROM bank_statement_imports bsi LEFT JOIN bank_statement_lines bsl ON bsl.import_id = bsi.id
    WHERE bsi.bank_account_id = ?
    GROUP BY bsi.id ORDER BY bsi.created_at DESC, bsi.rowid DESC
  `).all(bankAccountId) as StatementImportRow[];
}

/**
 * Takes an imported file back: its lines that are neither matched nor in a
 * reconciliation go, and the import with them when none is left. The books
 * aren't touched: a line is only what the bank said.
 */
export function deleteStatementImport(businessId: string, userId: string, bankAccountId: string, importId: string) {
  assertMutationPermission(businessId, userId, "banking", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    const found = sqlite.prepare(`
      SELECT bsi.file_name, ba.name FROM bank_statement_imports bsi INNER JOIN bank_accounts ba ON ba.id = bsi.bank_account_id
      WHERE bsi.id = ? AND bsi.bank_account_id = ?
    `).get(importId, bankAccountId) as { file_name: string; name: string } | undefined;
    if (!found) throw new Error("This import was already deleted.");
    const deletedCount = sqlite.prepare(`
      DELETE FROM bank_statement_lines WHERE id IN (SELECT bsl.id FROM bank_statement_lines bsl WHERE bsl.import_id = ? AND ${FREE_LINE})
    `).run(importId).changes;
    const keptCount = sqlite.prepare("SELECT COUNT(*) FROM bank_statement_lines WHERE import_id = ?").pluck().get(importId) as number;
    if (!deletedCount && keptCount) throw new Error("All lines of this import are matched. Unmatch them first.");
    if (keptCount) sqlite.prepare("UPDATE bank_statement_imports SET imported_count = ? WHERE id = ?").run(keptCount, importId);
    else sqlite.prepare("DELETE FROM bank_statement_imports WHERE id = ?").run(importId);
    recordActivity(businessId, {
      userId, action: "deleted", entityType: "bank_statement", entityId: bankAccountId, entityNumber: found.name,
      summary: `Deleted the imported statement "${found.file_name}" of ${found.name}: ${countLabel(deletedCount, "line")}${keptCount ? `, ${keptCount} kept` : ""}`,
      details: { importId, deletedCount, keptCount }, sqlite,
    });
    return { deletedCount, keptCount };
  }).immediate();
}

export type StatementLineRow = {
  id: string; import_id: string; bank_account_id: string; transaction_date: string;
  value_date: string | null; description: string; reference: string | null;
  amount_minor: number; external_id: string | null; match_status: "unmatched" | "matched" | "created" | "ignored";
  matched_source_type: string | null; matched_source_id: string | null; created_at: string;
  import_file_name: string; reconciled: number;
};

const LINE_SORT = {
  transaction_date: "bsl.transaction_date", description: "bsl.description COLLATE NOCASE",
  amount_minor: "bsl.amount_minor", match_status: "bsl.match_status",
};
const LINE_ORDER = "bsl.transaction_date DESC, bsl.created_at DESC, bsl.rowid";

function lineFilter(bankAccountId: string, query: DocumentListQuery) {
  const conditions = ["bsl.bank_account_id = ?"];
  const params: string[] = [bankAccountId];
  const add = (sql: string, value: string | undefined) => { if (value) { conditions.push(sql); params.push(value); } };
  add("bsl.match_status = ?", query.status);
  add("bsl.transaction_date >= ?", validIsoDate(query.from));
  add("bsl.transaction_date <= ?", validIsoDate(query.to));
  add("lower(CONCAT_WS(' ', bsl.description, bsl.reference)) LIKE ? ESCAPE '\\'", buildLikePattern(query.q));
  return { where: conditions.join(" AND "), params };
}

function selectLines(sqlite: Sqlite, { where, params }: ReturnType<typeof lineFilter>, query: DocumentListQuery, page?: { pageSize: number; offset: number }) {
  return sqlite.prepare(`
    SELECT bsl.*, bsi.file_name AS import_file_name,
      EXISTS (
        SELECT 1 FROM bank_reconciliation_items bri
        INNER JOIN bank_reconciliations br ON br.id = bri.reconciliation_id AND br.status = 'completed'
        WHERE bri.statement_line_id = bsl.id
      ) AS reconciled
    FROM bank_statement_lines bsl
    INNER JOIN bank_statement_imports bsi ON bsi.id = bsl.import_id
    WHERE ${where}
    ORDER BY ${resolveSortSql(query.sort, query.dir, LINE_SORT, LINE_ORDER)} ${page ? "LIMIT ? OFFSET ?" : ""}
  `).all(...params, ...(page ? [page.pageSize, page.offset] : [])) as StatementLineRow[];
}

/** Every line that matches the filters: for the CSV. The page itself takes `listStatementLinesPaginated`. */
export function listStatementLines(businessId: string, userId: string, bankAccountId: string, query: DocumentListQuery = {}) {
  return selectLines(getBusinessDb(businessId, userId).sqlite, lineFilter(bankAccountId, query), query);
}

/** One page of the imported lines, with the sums of all that match the filters. */
export function listStatementLinesPaginated(businessId: string, userId: string, bankAccountId: string, query: DocumentListQuery) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const filter = lineFilter(bankAccountId, query);
  const totals = sqlite.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(MAX(amount_minor, 0)), 0) AS moneyInMinor, COALESCE(SUM(MAX(-amount_minor, 0)), 0) AS moneyOutMinor
    FROM bank_statement_lines bsl WHERE ${filter.where}
  `).get(...filter.params) as { total: number; moneyInMinor: number; moneyOutMinor: number };
  const { offset, ...info } = resolvePage(totals.total, query);
  return { rows: selectLines(sqlite, filter, query, { pageSize: info.pageSize, offset }), ...info, moneyInMinor: totals.moneyInMinor, moneyOutMinor: totals.moneyOutMinor };
}

export function getStatementLine(businessId: string, userId: string, statementLineId: string) {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT bsl.*, ba.name AS bank_account_name FROM bank_statement_lines bsl
    INNER JOIN bank_accounts ba ON ba.id = bsl.bank_account_id WHERE bsl.id = ?
  `).get(statementLineId) as (StatementLineRow & { bank_account_name: string }) | undefined;
}
