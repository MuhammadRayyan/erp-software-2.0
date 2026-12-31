import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import type { DocumentVersion } from "./history-service";
import { emirateLabels } from "@/modules/tax/uae-vat-config";

/** What is different between two versions of a document, in words for the person who reads its history. */

type Row = Record<string, unknown>;
export type HistoryChange = { what: string; from: string; to: string };

type Kind = "text" | "date" | "money" | "name" | "quantity" | "emirate" | "yesno";
type Field = readonly [column: string, label: string, kind: Kind];

const HEADER_FIELDS: readonly Field[] = [
  ["customer_id", "Customer", "name"], ["supplier_id", "Supplier", "name"], ["employee_id", "Employee", "name"], ["contact_name", "Name", "text"], ["contact_trn", "TRN", "text"],
  ["supplier_invoice_number", "Supplier's number", "text"], ["payslip_number", "Number", "text"],
  ["invoice_date", "Date", "date"], ["supplier_invoice_date", "Date on the paper", "date"], ["debit_note_date", "Date", "date"], ["date", "Date", "date"], ["tax_date", "Tax date", "date"], ["due_date", "Due date", "date"], ["period", "Month", "text"], ["last_day", "Last working day", "date"], ["joining_date", "Joining date", "date"],
  ["bank_account_id", "Account", "name"], ["from_bank_account_id", "From account", "name"], ["to_bank_account_id", "To account", "name"], ["account_id", "Account", "name"], ["location_id", "Location", "name"], ["item_id", "Item", "name"],
  ["amount_minor", "Amount", "money"], ["closed_minor", "Closed without money", "money"], ["to_amount_minor", "Amount received", "money"], ["total_minor", "Total", "money"], ["net_amount_minor", "Net pay", "money"], ["monthly_deduction_minor", "Monthly deduction", "money"], ["deduct_from", "Deducted from", "text"], ["quantity_delta_micros", "Quantity", "quantity"], ["unit_cost_minor", "Unit cost", "money"],
  ["currency_code", "Currency", "text"], ["exchange_rate_to_base", "Exchange rate", "text"], ["supply_emirate", "VAT emirate", "emirate"], ["amounts_include_tax", "Amounts include VAT", "yesno"], ["document_discount_value", "Discount on the total", "text"],
  ["project_id", "Project", "name"], ["sales_order_id", "Sales order", "name"], ["purchase_order_id", "Purchase order", "name"], ["quote_id", "Quote", "name"], ["sales_invoice_id", "Invoice", "name"], ["purchase_invoice_id", "Purchase invoice", "name"],
  ["reference", "Reference", "text"], ["subject", "Subject", "text"], ["reason", "Reason", "text"], ["narration", "Description", "text"], ["description", "Description", "text"], ["notes", "Notes", "text"], ["terms", "Terms", "text"],
];
const LINE_FIELDS: readonly Field[] = [
  ["description", "Description", "text"], ["item_id", "Item", "name"], ["quantity_micros", "Quantity", "quantity"], ["unit_price_minor", "Price", "money"], ["unit_cost_minor", "Cost", "money"], ["discount_value", "Discount", "text"],
  ["sales_account_id", "Account", "name"], ["expense_account_id", "Account", "name"], ["account_id", "Account", "name"], ["tax_code_id", "Tax code", "name"], ["project_id", "Project", "name"],
  ["debit_minor", "Debit", "money"], ["credit_minor", "Credit", "money"],
];
/** Worked out from the rest: said only when nothing else explains it. */
const LINE_TOTALS: readonly Field[] = [["amount_minor", "Amount", "money"], ["gross_amount_minor", "Amount", "money"]];

const MADE_OF = (table: string) => (table.endsWith("_allocations") || /refund_lines|salary_payment_lines/.test(table));
const DOCUMENT_COLUMNS = ["sales_invoice_id", "purchase_invoice_id", "credit_note_id", "debit_note_id", "receipt_id", "supplier_payment_id", "payslip_id"];

const EMPTY = "none";

const currencyOf = (version: DocumentVersion, baseCurrency: string) => String(version.header?.currency_code ?? baseCurrency);

function shown(version: DocumentVersion, row: Row | undefined, [column, , kind]: Field, baseCurrency: string): string {
  const value = row?.[column];
  if (value === null || value === undefined || value === "") return EMPTY;
  switch (kind) {
    case "date": return formatDate(String(value));
    case "money": return formatMoney(Number(value), currencyOf(version, baseCurrency));
    case "quantity": return quantityMicrosToInput(Number(value));
    case "name": return version.names[String(value)] ?? "(no longer there)";
    case "emirate": return emirateLabels[value as keyof typeof emirateLabels] ?? String(value);
    case "yesno": return Number(value) ? "Yes" : "No";
    default: return String(value);
  }
}

/** The document's own fields as they were, without the empty ones. */
export function versionFacts(version: DocumentVersion, baseCurrency: string) {
  return HEADER_FIELDS.filter(([column]) => version.header && column in version.header)
    .map((field) => ({ what: field[1], value: shown(version, version.header, field, baseCurrency) }))
    // An invoice in dirhams has no currency or exchange rate to speak of, and no discount is none.
    .filter((fact) => fact.value !== EMPTY && !(fact.what === "Exchange rate" && Number(fact.value) === 1) && !(fact.what === "Currency" && fact.value === baseCurrency) && !(fact.what === "Discount on the total" && Number(fact.value) === 0));
}

/** Its lines (or what it settled) as they were, one text each. */
export function versionLines(version: DocumentVersion, baseCurrency: string): string[] {
  return Object.entries(version.children).flatMap(([table, rows]) => rows.map((row) => {
    if (MADE_OF(table)) {
      const id = String(DOCUMENT_COLUMNS.map((column) => row[column]).find(Boolean) ?? "");
      return `${version.names[id] ?? "A document"}: ${formatMoney(Number(row.foreign_amount_allocated || row.amount_minor || 0), currencyOf(version, baseCurrency))}`;
    }
    return [...LINE_FIELDS, ...LINE_TOTALS].filter(([column]) => column in row && row[column] !== 0)
      .map((field) => [field[1], shown(version, row, field, baseCurrency)] as const).filter(([what, value]) => value !== EMPTY && value !== "0" && !(what === "Item" && value === row.description))
      .map(([what, value]) => (what === "Description" ? value : `${what} ${value}`)).join(" · ");
  }));
}

export function changesBetween(before: DocumentVersion, after: DocumentVersion, baseCurrency: string): HistoryChange[] {
  if (!before.header || !after.header) return postingChanges(before, after, baseCurrency);
  const show = (version: DocumentVersion, row: Row | undefined, field: Field) => shown(version, row, field, baseCurrency);
  const currency = (version: DocumentVersion) => currencyOf(version, baseCurrency);
  const compare = (from: Row, to: Row, fields: readonly Field[], prefix = "") => fields.flatMap((field): HistoryChange[] => {
    if (!(field[0] in from) && !(field[0] in to)) return [];
    if ((from[field[0]] ?? "") === (to[field[0]] ?? "")) return [];
    // The same item under a new id (deleted and made again) reads the same.
    const [was, is] = [show(before, from, field), show(after, to, field)];
    return was === is ? [] : [{ what: `${prefix}${field[1]}`, from: was, to: is }];
  });

  const changes = compare(before.header, after.header, HEADER_FIELDS);
  for (const table of new Set([...Object.keys(before.children), ...Object.keys(after.children)])) {
    const old = before.children[table] ?? [], now = after.children[table] ?? [];
    changes.push(...(MADE_OF(table) ? settledChanges(before, after, old, now, currency) : lineChanges(before, after, old, now, compare, currency)));
  }
  if (before.files.join("\n") !== after.files.join("\n")) changes.push({ what: "Files", from: before.files.join(", ") || EMPTY, to: after.files.join(", ") || EMPTY });
  return changes;
}

/** Allocations and paid payslips: what goes on which document. */
function settledChanges(before: DocumentVersion, after: DocumentVersion, old: Row[], now: Row[], currency: (version: DocumentVersion) => string): HistoryChange[] {
  const target = (row: Row) => String(DOCUMENT_COLUMNS.map((column) => row[column]).find(Boolean) ?? "");
  const amount = (rows: Row[], id: string) => rows.filter((row) => target(row) === id).reduce((sum, row) => sum + Number(row.foreign_amount_allocated || row.amount_minor || 0), 0);
  return [...new Set([...old, ...now].map(target))].filter((id) => amount(old, id) !== amount(now, id)).map((id) => ({
    what: `On ${before.names[id] ?? after.names[id] ?? "a document"}`,
    from: amount(old, id) ? formatMoney(amount(old, id), currency(before)) : EMPTY,
    to: amount(now, id) ? formatMoney(amount(now, id), currency(after)) : EMPTY,
  }));
}

function lineChanges(
  before: DocumentVersion, after: DocumentVersion, old: Row[], now: Row[],
  compare: (from: Row, to: Row, fields: readonly Field[], prefix?: string) => HistoryChange[], currency: (version: DocumentVersion) => string,
): HistoryChange[] {
  const key = (row: Row) => JSON.stringify([...LINE_FIELDS, ...LINE_TOTALS].map(([column]) => row[column] ?? null));
  // Lines that stayed exactly as they were stand aside; the rest are compared in their order.
  const same = Map.groupBy(now, key);
  const leftOld = old.map((row, index) => ({ row, index })).filter(({ row }) => !same.get(key(row))?.shift());
  const taken = new Set([...same.values()].flat());
  const leftNow = now.map((row, index) => ({ row, index })).filter(({ row }) => taken.has(row));
  const title = (row: Row) => String(row.description ?? "").split("\n")[0].slice(0, 60);
  const worth = (version: DocumentVersion, row: Row) => {
    const value = row.gross_amount_minor ?? row.amount_minor ?? row.debit_minor ?? null;
    return [title(row), value === null ? "" : formatMoney(Number(value) || Number(row.credit_minor ?? 0), currency(version))].filter(Boolean).join(" · ") || "a line";
  };
  const changes: HistoryChange[] = [];
  for (let index = 0; index < Math.max(leftOld.length, leftNow.length); index += 1) {
    const was = leftOld[index], is = leftNow[index];
    if (was && is) {
      const prefix = `Line ${is.index + 1}${title(is.row) ? ` (${title(is.row)})` : ""}: `;
      const found = compare(was.row, is.row, LINE_FIELDS, prefix);
      changes.push(...(found.length ? found : compare(was.row, is.row, LINE_TOTALS, prefix)));
    } else if (was) changes.push({ what: `Line ${was.index + 1} removed`, from: worth(before, was.row), to: EMPTY });
    else changes.push({ what: `Line ${is.index + 1} added`, from: EMPTY, to: worth(after, is.row) });
  }
  return changes;
}

/** Of a version from before the whole document was kept: what the ledger and the VAT return had. */
function postingChanges(before: DocumentVersion, after: DocumentVersion, baseCurrency: string): HistoryChange[] {
  const balances = (version: DocumentVersion) => {
    const byAccount = new Map<string, number>();
    for (const entry of version.entries) for (const line of entry.lines) byAccount.set(String(line.account_id), (byAccount.get(String(line.account_id)) ?? 0) + Number(line.debit_minor) - Number(line.credit_minor));
    return byAccount;
  };
  const [was, is] = [balances(before), balances(after)];
  const text = (minor: number) => (minor ? `${formatMoney(Math.abs(minor), baseCurrency)} ${minor > 0 ? "debit" : "credit"}` : EMPTY);
  const changes = [...new Set([...was.keys(), ...is.keys()])].filter((id) => (was.get(id) ?? 0) !== (is.get(id) ?? 0))
    .map((id) => ({ what: before.names[id] ?? after.names[id] ?? "Account", from: text(was.get(id) ?? 0), to: text(is.get(id) ?? 0) }));
  const dates = (version: DocumentVersion) => [...new Set(version.entries.map((entry) => formatDate(entry.date)))].join(", ");
  if (before.entries.length && after.entries.length && dates(before) !== dates(after)) changes.unshift({ what: "Date", from: dates(before), to: dates(after) });
  const codes = (version: DocumentVersion) => [...new Set(version.vat.map((row) => String(row.tax_code_name)))].join(", ") || EMPTY;
  if (codes(before) !== codes(after)) changes.push({ what: "Tax code", from: codes(before), to: codes(after) });
  return changes;
}
