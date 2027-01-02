import { getBusinessDb } from "@/core/db/business";
import { validIsoDate } from "@/core/dates";
import { addMinor } from "@/modules/accounting/calculations/money";
import { sortByChart } from "@/modules/accounting/chart-layout";
import { reportEnd } from "./report-periods";
import { FIRST_POSITION } from "@/modules/accounting/services/emptied-account-service";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";

/*
 * What came into and went out of the bank and cash accounts in a period, by
 * the accounts on the other side of each entry (the direct method). An entry
 * balances, so its other lines always add up to what it moved in cash: opening
 * balance + every line here = closing balance, whatever was posted. Not the
 * cash flow forecast, which looks ahead from open documents.
 */

type Section = "operating" | "investing" | "financing" | "other";
/** `accountId`: only on a line that is one account. */
export type CashFlowLine = { key: string; name: string; accountId?: string; amountMinor: number };
type Movement = { entryId: string; entryNumber: string; date: string; sourceType: string; sourceId: string; description: string; lineKey: string; amountMinor: number };
type EntryLine = { entryId: string; entryNumber: string; date: string; sourceType: string; sourceId: string; description: string; accountId: string; name: string; type: string; subtype: string; groupName: string | null; cashMinor: number; /** Of it, what closed a foreign account that is empty. */ emptiedMinor: number };

/** Lines that are not one account, in the order they are listed. */
const NAMED_LINES: Record<string, { name: string; section: Section }> = {
  customers: { name: "Received from customers", section: "operating" },
  suppliers: { name: "Paid to suppliers", section: "operating" },
  vat: { name: "VAT", section: "operating" },
  opening: { name: "Opening balances entered", section: "other" },
  revaluation: { name: "Revaluation of foreign currency accounts", section: "other" },
  exchange: { name: "Exchange differences", section: "other" },
};
const SECTION_TITLES: Record<Exclude<Section, "other">, string> = { operating: "Operating activities", investing: "Investing activities", financing: "Financing activities" };

/** No account subtype tells a loan from other liabilities, so its name or its group's does. */
const isLoan = (line: EntryLine) => line.type === "liability" && /\b(loans?|borrowings?|mortgages?)\b/i.test(`${line.name} ${line.groupName ?? ""}`);
const sectionOf = (line: EntryLine): Section => (line.subtype === "fixed_asset" ? "investing" : line.type === "equity" || isLoan(line) ? "financing" : "operating");

/** Each posted entry that moved cash in the period, split over the lines of the statement. */
function cashMovements(businessId: string, userId: string, filters: { dateFrom?: string; dateTo?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const settings = sqlite.prepare(`
    SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap, pdc_receivable_account_id AS chequesIn, pdc_payable_account_id AS chequesOut,
      vat_output_account_id AS vatOut, input_vat_account_id AS vatIn, realized_fx_gain_account_id AS gain, realized_fx_loss_account_id AS loss, unrealized_fx_account_id AS unrealized
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as Record<string, string | null>;
  const vatAccounts = sqlite.prepare("SELECT sales_tax_account_id AS id FROM tax_codes UNION SELECT purchase_tax_account_id FROM tax_codes").pluck().all() as (string | null)[];
  const named = new Map<string | null, string>([
    ...vatAccounts.map((id) => [id, "vat"] as const), [settings.vatOut, "vat"], [settings.vatIn, "vat"],
    [settings.gain, "exchange"], [settings.loss, "exchange"], [settings.unrealized, "exchange"],
    [settings.ar, "customers"], [settings.chequesIn ?? "acct-pdc-receivable-1120", "customers"],
    [settings.ap, "suppliers"], [settings.chequesOut ?? "acct-pdc-payable-2020", "suppliers"],
    ["acct-opening-balance-equity", "opening"],
  ]);
  const lineKey = (line: EntryLine) => named.get(line.accountId) ?? (line.subtype === "accounts_receivable" ? "customers" : line.subtype === "accounts_payable" ? "suppliers" : line.accountId);

  const rows = sqlite.prepare(`
    SELECT je.id AS entryId, je.entry_number AS entryNumber, je.date, je.source_type AS sourceType, je.source_id AS sourceId, je.description,
      a.id AS accountId, a.name, a.type, a.subtype, g.name AS groupName, SUM(jl.credit_minor - jl.debit_minor) AS cashMinor,
      SUM(CASE WHEN jl.position >= ${FIRST_POSITION} THEN jl.credit_minor - jl.debit_minor ELSE 0 END) AS emptiedMinor
    FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    INNER JOIN accounts a ON a.id = jl.account_id
    LEFT JOIN account_groups g ON g.id = a.group_id
    WHERE je.status = 'posted' AND je.date >= @from AND je.date <= @to AND EXISTS (
      SELECT 1 FROM journal_lines cash INNER JOIN accounts ca ON ca.id = cash.account_id
      WHERE cash.journal_entry_id = je.id AND ca.subtype IN ('bank', 'cash'))
    GROUP BY je.id, a.id
    ORDER BY je.date, je.entry_number
  `).all({ from: validIsoDate(filters.dateFrom) ?? "0000-01-01", to: reportEnd(filters.dateTo, filters.dateFrom) }) as EntryLine[];

  const accounts = new Map<string, EntryLine>();
  const movements = [...Map.groupBy(rows, (row) => row.entryId).values()].flatMap((entry): Movement[] => {
    const others = entry.filter((line) => line.subtype !== "bank" && line.subtype !== "cash");
    const movedMinor = addMinor(others.map((line) => line.cashMinor));
    // Between own accounts, or lines beside cash that cancel out.
    if (movedMinor === 0) return [];
    const [{ entryId, entryNumber, date, sourceType, sourceId, description }] = entry;
    const amounts = new Map<string, number>();
    const add = (key: string, minor: number) => amounts.set(key, addMinor([amounts.get(key) ?? 0, minor]));
    if (sourceType === "opening_balance") add("opening", movedMinor);
    else if (sourceType.startsWith("fx_revaluation")) add("revaluation", movedMinor);
    else {
      const keys = others.map(lineKey);
      // A settlement's exchange gain or loss moved no cash: the customer paid what reached the bank.
      const party = keys.find((key) => key === "customers" || key === "suppliers");
      others.forEach((line, index) => {
        // What was left on a foreign account that is empty now: nobody paid it, its value changed.
        if (line.emptiedMinor) add("revaluation", line.emptiedMinor);
        const key = keys[index] === "exchange" && party ? party : keys[index];
        if (key === line.accountId) accounts.set(key, line);
        add(key, line.cashMinor - line.emptiedMinor);
      });
    }
    return [...amounts].filter(([, minor]) => minor !== 0).map(([key, amountMinor]) => ({ entryId, entryNumber, date, sourceType, sourceId, description, lineKey: key, amountMinor }));
  });
  return { movements, accounts };
}

function cashBalances(businessId: string, userId: string, filters: { dateFrom?: string; dateTo?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return (sqlite.prepare(`
    SELECT a.id, a.name, a.type, a.subtype,
      SUM(CASE WHEN je.date < @from THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS openingMinor,
      SUM(jl.debit_minor - jl.credit_minor) AS closingMinor
    FROM accounts a
    INNER JOIN journal_lines jl ON jl.account_id = a.id
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.date <= @to
    WHERE a.subtype IN ('bank', 'cash')
    GROUP BY a.id
  `).all({ from: validIsoDate(filters.dateFrom) ?? "0000-01-01", to: reportEnd(filters.dateTo, filters.dateFrom) }) as { id: string; name: string; type: string; subtype: string; openingMinor: number; closingMinor: number }[]);
}

export function getCashFlowStatement(businessId: string, userId: string, filters: { dateFrom?: string; dateTo?: string }) {
  const { movements, accounts } = cashMovements(businessId, userId, filters);
  const layout = getChartLayout(businessId, userId);
  const amounts = new Map([...Map.groupBy(movements, (movement) => movement.lineKey)].map(([key, own]) => [key, addMinor(own.map((movement) => movement.amountMinor))]));
  const namedLines = (section: Section, keys = Object.keys(NAMED_LINES)): CashFlowLine[] =>
    keys.filter((key) => NAMED_LINES[key].section === section).map((key) => ({ key, name: NAMED_LINES[key].name, amountMinor: amounts.get(key) ?? 0 }));
  const inChartOrder = sortByChart([...accounts].map(([id, line]) => ({ id, name: line.name, type: line.type, subtype: line.subtype, section: sectionOf(line) })), layout.groups, layout.membership);
  const sections = (["operating", "investing", "financing"] as const).map((section) => {
    const lines = [
      ...namedLines(section, ["customers", "suppliers"]),
      ...inChartOrder.filter((account) => account.section === section).map((account) => ({ key: account.id, name: account.name, accountId: account.id, amountMinor: amounts.get(account.id) ?? 0 })),
      ...namedLines(section, ["vat"]),
    ].filter((line) => line.amountMinor !== 0);
    return { key: section, title: SECTION_TITLES[section], lines, totalMinor: addMinor(lines.map((line) => line.amountMinor)) };
  }).filter((section) => section.lines.length);
  const balances = sortByChart(cashBalances(businessId, userId, filters), layout.groups, layout.membership).filter((account) => account.openingMinor || account.closingMinor);
  return {
    openingMinor: addMinor(balances.map((account) => account.openingMinor)),
    sections,
    /** Changes in the balances that are not money received or paid. */
    otherLines: namedLines("other").filter((line) => line.amountMinor !== 0),
    closingMinor: addMinor(balances.map((account) => account.closingMinor)),
    accounts: balances,
  };
}

/** The entries behind a line. The two of an edited document's earlier version cancel out on one date, so they are left out. */
export function listCashFlowEntries(businessId: string, userId: string, lineKey: string, filters: { dateFrom?: string; dateTo?: string }) {
  const { movements, accounts } = cashMovements(businessId, userId, filters);
  return {
    name: NAMED_LINES[lineKey]?.name ?? accounts.get(lineKey)?.name ?? "Transactions",
    entries: movements.filter((movement) => movement.lineKey === lineKey && !/_(superseded|amendment)$/.test(movement.sourceType)),
  };
}
