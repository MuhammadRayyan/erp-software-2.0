import "server-only";

import { keepVersion } from "@/modules/history/history-service";
import type Database from "better-sqlite3";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertSourceMutable } from "@/modules/documents/source-mutability";
import { SALES_NOTES, type NoteSide } from "@/modules/documents/engine/invoice-notes";
import { effectiveProjectId } from "@/modules/projects/project-validation";
import { moveTaxEntriesToProjects } from "@/modules/tax/tax-entry-service";

/**
 * A credit or debit note belongs to its invoice, so when the invoice (or one
 * of its lines) moves to another project, what the note takes back moves too;
 * otherwise one project keeps only the credit and the other the full sale.
 *
 * The project is no figure of the ledger or the VAT return: only `project_id`
 * changes, on the note, its journal lines and its VAT rows, also in a closed
 * month and after the e-invoice was sent. A note somebody put on another
 * project than its invoice stays there.
 */

type Sqlite = Database.Database;
type Coded = { itemId: string | null; description: string; projectId: string | null };

const LINES = {
  sales_credit_notes: { lines: "sales_credit_note_lines", parent: "credit_note_id", account: "sales_account_id", source: "sales_credit_note" },
  debit_notes: { lines: "debit_note_lines", parent: "debit_note_id", account: "expense_account_id", source: "debit_note" },
} as const;

const goods = (line: Coded) => line.itemId ?? line.description.trim().toLowerCase();
/** A debit note's lines name no item, only its description. */
const sameGoods = (a: Coded, b: Coded) => goods(a) === goods(b) || a.description.trim().toLowerCase() === b.description.trim().toLowerCase();

export type InvoiceProjects = { head: string | null; lines: Coded[] };

/** The projects of the invoice and each of its lines as they are stored, before and after it is saved. */
export function invoiceLineProjects(sqlite: Sqlite, { order }: NoteSide, invoiceId: string): InvoiceProjects {
  const head = sqlite.prepare(`SELECT project_id FROM ${order.invoices} WHERE id = ?`).pluck().get(invoiceId) as string | null;
  return { head, lines: sqlite.prepare(`SELECT l.item_id AS itemId, l.description, COALESCE(l.project_id, i.project_id) AS projectId
    FROM ${order.invoiceLines} l INNER JOIN ${order.invoices} i ON i.id = l.${order.invoiceLineInvoice} WHERE i.id = ? ORDER BY l.position`).all(invoiceId) as Coded[] };
}

/**
 * The line of the saved invoice that each of its lines became. Lines of the
 * same goods go together: in their order, or when one of several was taken
 * off, those that stayed on their project first. A line that is in neither
 * list was reworded when it still has its place; otherwise it was taken off or
 * can't be told, and has no successor.
 */
function successors(before: Coded[], after: Coded[]): Map<Coded, Coded> {
  const found = new Map<Coded, Coded>();
  const free = Map.groupBy(after, goods);
  for (const [key, lines] of Map.groupBy(before, goods)) {
    const now = free.get(key) ?? [];
    const pair = (line: Coded, index: number) => { if (index >= 0) found.set(line, now.splice(index, 1)[0]); };
    if (now.length !== lines.length) for (const line of lines) pair(line, now.findIndex((entry) => entry.projectId === line.projectId));
    for (const line of lines) if (!found.has(line)) pair(line, now.length ? 0 : -1);
  }
  const taken = new Set(found.values());
  const gone = before.filter((line) => !found.has(line));
  if (gone.length === after.length - taken.size) {
    for (const line of gone) {
      const there = after[before.indexOf(line)];
      if (there && !taken.has(there)) found.set(line, there);
    }
  }
  return found;
}

/**
 * Where a line of the note goes: with the invoice line it takes back, or where
 * everything on its project went, or with the invoice itself; undefined when
 * that can't be told, and then it stays.
 */
function projectFinder(before: InvoiceProjects, after: InvoiceProjects) {
  const moves = [...successors(before.lines, after.lines)].map(([line, now]) => ({ line, to: now.projectId }));
  return (line: Coded): string | null | undefined => {
    const from = moves.filter((move) => move.line.projectId === line.projectId);
    const same = from.filter((move) => sameGoods(move.line, line));
    const targets = new Set((same.length ? same : from).map((move) => move.to));
    if (targets.size) return targets.size === 1 ? [...targets][0] : undefined;
    return line.projectId === before.head ? after.head : undefined;
  };
}

/** Call inside the transaction that saved the invoice. `before`: `invoiceLineProjects` from before it. */
export function moveNotesWithInvoice(sqlite: Sqlite, actor: { businessId: string; userId: string }, side: NoteSide, invoiceId: string, before: InvoiceProjects) {
  const after = invoiceLineProjects(sqlite, side, invoiceId);
  const projects = ({ head, lines }: InvoiceProjects) => JSON.stringify([head, lines.map((line) => line.projectId)]);
  if (projects(before) === projects(after)) return;
  const target = projectFinder(before, after);
  const t = LINES[side.notes as keyof typeof LINES];
  const invoice = sqlite.prepare(`SELECT ${side.order.invoiceNumber} AS number, 1 FROM ${side.order.invoices} WHERE id = ?`).get(invoiceId) as { number: string };
  const notes = sqlite.prepare(`SELECT id, ${side.numberColumn} AS number, project_id AS projectId FROM ${side.notes} WHERE ${side.invoiceColumn} = ? AND document_status <> 'void'`).all(invoiceId) as { id: string; number: string; projectId: string | null }[];
  for (const note of notes) {
    const lines = sqlite.prepare(`SELECT id, item_id AS itemId, description, project_id AS ownProjectId, ${t.account} AS accountId FROM ${t.lines} WHERE ${t.parent} = ? ORDER BY position`).all(note.id) as { id: string; itemId: string | null; description: string; ownProjectId: string | null; accountId: string }[];
    const moved = lines.map((line) => {
      const from = effectiveProjectId(line.ownProjectId, note.projectId);
      const to = target({ itemId: line.itemId, description: line.description, projectId: from });
      return { ...line, from, to: to === undefined ? from : to };
    });
    // The journal has one row per account and project: it moves as a whole, or stays. Goods on a debit note can stand on the item's cost of sales too.
    const costOf = new Map(side === SALES_NOTES ? [] : (sqlite.prepare(`SELECT id, cost_of_sales_account_id AS accountId FROM inventory_items WHERE id IN (SELECT item_id FROM ${t.lines} WHERE ${t.parent} = ?)`).all(note.id) as { id: string; accountId: string }[]).map((item) => [item.id, item.accountId]));
    const rowsOfLines = moved.flatMap((line) => [...new Set([line.accountId, costOf.get(line.itemId ?? "") ?? line.accountId])].map((accountId) => ({ accountId, line })));
    const groups = [...Map.groupBy(rowsOfLines, ({ accountId, line }) => `${accountId}|${line.from ?? ""}`).values()];
    for (let held = true; held;) {
      held = false;
      for (const group of groups) {
        if (new Set(group.map(({ line }) => line.to)).size < 2) continue;
        for (const { line } of group) line.to = line.from;
        held = true;
      }
    }
    const changed = moved.filter((line) => line.from !== line.to);
    if (!changed.length) continue;
    keepVersion(sqlite, { type: t.source, id: note.id, action: "edited", userId: actor.userId, reason: `It follows ${invoice.number} to another project` });
    if (side === SALES_NOTES) assertSourceMutable(sqlite, "sales_credit_note", note.id, "internal", actor);
    // The head goes along with the invoice's, or with all of the lines; a line that is elsewhere names its own project.
    const head = moved.every((line) => line.to === moved[0].to) ? moved[0].to : note.projectId === before.head ? after.head : note.projectId;
    if (moved.some((line) => line.to === null) && head !== null) continue;
    sqlite.prepare(`UPDATE ${side.notes} SET project_id = ?, updated_at = ? WHERE id = ?`).run(head, new Date().toISOString(), note.id);
    const setLine = sqlite.prepare(`UPDATE ${t.lines} SET project_id = ? WHERE id = ?`);
    for (const line of moved) setLine.run(line.to === head && line.ownProjectId === null ? null : line.to, line.id);
    const rowsOf = sqlite.prepare(`SELECT jl.id FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.source_type = '${t.source}' AND je.source_id = ? AND jl.account_id = ? AND jl.project_id IS ?`).pluck();
    // All rows are found before the first moves, so two projects can change places.
    const journal = groups.map(([{ accountId, line }]) => ({ accountId, from: line.from, to: line.to })).filter(({ from, to }) => from !== to)
      .flatMap(({ accountId, from, to }) => (rowsOf.all(note.id, accountId, from) as string[]).map((id) => ({ id, to })));
    const setJournal = sqlite.prepare("UPDATE journal_lines SET project_id = ? WHERE id = ?");
    for (const row of journal) setJournal.run(row.to, row.id);
    moveTaxEntriesToProjects(sqlite, t.source, note.id, moved.map((line) => ({ id: line.id, projectId: line.to })));
    recordActivity(actor.businessId, {
      userId: actor.userId, action: "updated", entityType: t.source, entityId: note.id, entityNumber: note.number,
      summary: `${side.label} ${note.number} went to another project with its ${side.invoiceLabel} ${invoice.number}`, details: { projectId: head }, sqlite,
    });
  }
}
