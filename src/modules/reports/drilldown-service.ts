import { getBusinessDb } from "@/core/db/business";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { maySeePay, onePayrollRow, PAYROLL_DAY, PAYROLL_DAY_WORDS } from "@/modules/accounting/services/payroll-privacy";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { describeEntries, getGeneralLedger, ledgerWords } from "./report-service";
import { hasActionPermission } from "@/core/permissions/permissions";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getProjectLedgerLines } from "@/modules/projects/project-view-service";
import { getVatTransactionDetail } from "@/modules/tax/vat-report-service";
import { emirateLabels, vatReportBuckets, type Emirate } from "@/modules/tax/uae-vat-config";
import { validIsoDate } from "@/core/dates";
import { addMinor, splitMinorRatios } from "@/modules/accounting/calculations/money";
import { listCashAllocationsOf, movedMoneySql } from "./cash-basis";
import { listCashFlowEntries } from "./cash-flow-statement-service";
import { periodText, reportEnd } from "./report-periods";
import { listTradeLines } from "./trade-report-service";

type DrilldownRow = {
  id: string;
  date: string;
  /** The document's own number; the entry's where nothing else was posted. */
  documentNumber: string;
  sourceType: string;
  sourceLabel: string;
  /** Null where there is no page, or none this person may open. */
  href: string | null;
  /** The customer or supplier. */
  name: string;
  description: string;
  debitMinor: number;
  creditMinor: number;
  netMinor: number;
  balanceMinor?: number;
};

type AmountColumn = { title: string; key: "debitMinor" | "creditMinor" | "netMinor" | "balanceMinor" };

export type DrilldownResult = {
  title: string;
  subtitle: string;
  fullReportHref: string;
  fullReportLabel: string;
  totalNetMinor: number;
  /** Each is totalled; one of them is the amount that was clicked. */
  columns: AmountColumn[];
  /** Title of the column before the description, where it is not the customer or supplier. */
  nameTitle?: string;
  rows: DrilldownRow[];
};

const AMOUNT: AmountColumn[] = [{ title: "Amount", key: "netMinor" }];

export const DRILLDOWN_KINDS = ["account", "cash_pnl", "profit", "vat_bucket", "sales", "purchases", "cash_flow", "project"] as const;

export type DrilldownParams = {
  kind: (typeof DRILLDOWN_KINDS)[number];
  accountId?: string;
  dateFrom?: string;
  dateTo?: string;
  periodId?: string;
  bucket?: string;
  emirate?: string;
  /** The row of a sales or purchases report: its customer or supplier, item, or free text; and the report's project. */
  partyId?: string;
  itemId?: string;
  text?: string;
  projectId?: string;
  /** The line of the cash flow statement, or a project's "income" or "expense". */
  lineKey?: string;
};

/** What an amount in a report is made of. Whoever may not see what each person earns gets the payroll of a day in one row. */
export function getReportDrilldown(businessId: string, userId: string, params: DrilldownParams): DrilldownResult {
  assertMutationPermission(businessId, userId, params.kind === "sales" ? "sales-reports" : params.kind === "purchases" ? "purchase-reports" : "financials", "view");
  const result = drilldown(businessId, userId, params);
  if (maySeePay(businessId, userId)) return result;
  return {
    ...result,
    rows: onePayrollRow(result.rows, (row) => ({ sourceType: row.sourceType, key: row.date }), (rows) => ({
      ...rows.at(-1)!,
      id: `${PAYROLL_DAY}-${rows[0].date}`, documentNumber: "", sourceType: PAYROLL_DAY, sourceLabel: PAYROLL_DAY_WORDS, href: null, name: "", description: "",
      debitMinor: addMinor(rows.map((row) => row.debitMinor)), creditMinor: addMinor(rows.map((row) => row.creditMinor)), netMinor: addMinor(rows.map((row) => row.netMinor)),
    })),
  };
}

function drilldown(businessId: string, userId: string, params: DrilldownParams): DrilldownResult {
  const { sqlite } = getBusinessDb(businessId, userId);
  const links = openableLinks(businessId, userId);
  const dateFrom = validIsoDate(params.dateFrom);
  const dateTo = validIsoDate(params.dateTo);
  const period = periodText(dateFrom, reportEnd(dateTo, dateFrom));
  const dates = new URLSearchParams({ ...(dateFrom ? { dateFrom } : {}), ...(dateTo ? { dateTo } : {}) });
  const open = (sourceType: string, sourceId: string, entryId?: string) => links.source(sourceType, sourceId) ?? (entryId ? links.entry(entryId) : null);

  /** Lines of the ledger, each with its document, who it was with and what it says. */
  const ledgerRows = (rows: ReturnType<typeof getGeneralLedger>, describe = (row: (typeof rows)[number]) => ledgerWords(row).words) => rows.map((row): DrilldownRow => {
    const naturalDebit = row.account_type === "asset" || row.account_type === "expense";
    return {
      id: `${row.journal_entry_id}-${row.position}`,
      date: row.date,
      documentNumber: row.reference || row.entry_number,
      sourceType: row.source_type,
      sourceLabel: journalSourceLabel(row.source_type),
      href: open(row.source_type, row.source_id, row.journal_entry_id),
      name: row.party_name ?? "",
      description: describe(row) ?? "",
      debitMinor: row.debit_minor,
      creditMinor: row.credit_minor,
      netMinor: naturalDebit ? row.debit_minor - row.credit_minor : row.credit_minor - row.debit_minor,
      balanceMinor: row.balanceMinor,
    };
  });
  const askedAccount = () => {
    const account = sqlite.prepare("SELECT id, name, type FROM accounts WHERE id = ?").get(params.accountId) as { id: string; name: string; type: string } | undefined;
    if (!account) throw new Error("Account not found.");
    return account;
  };

  if (params.kind === "account" && params.accountId) {
    const account = askedAccount();
    const rows = ledgerRows(getGeneralLedger(businessId, userId, { accountId: account.id, dateFrom, dateTo }));
    return {
      title: account.name,
      subtitle: period,
      fullReportHref: `/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(account.id)}&${dates}`,
      fullReportLabel: "Open in general ledger",
      totalNetMinor: addMinor(rows.map((row) => row.netMinor)),
      columns: account.type === "income" || account.type === "expense" ? AMOUNT
        : [{ title: "Debit", key: "debitMinor" }, { title: "Credit", key: "creditMinor" }, { title: "Balance", key: "balanceMinor" }],
      rows,
    };
  }

  if (params.kind === "cash_pnl" && params.accountId) {
    const account = askedAccount();
    const from = dateFrom ?? "0000-01-01";
    const to = reportEnd(dateTo, dateFrom);

    // 1. Entries on this account that moved money themselves
    const moved = new Set(sqlite.prepare(`
      SELECT DISTINCT je.id FROM journal_entries je
      INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id INNER JOIN accounts a ON a.id = jl.account_id
      WHERE je.date >= ? AND je.date <= ? AND je.source_type NOT IN ('sales_invoice', 'purchase_invoice') AND ${movedMoneySql("a")}
    `).pluck().all(from, to) as string[]);
    const rows = ledgerRows(getGeneralLedger(businessId, userId, { accountId: account.id, dateFrom, dateTo }, moved));

    // 2. Receipts, payments and refunds, each for the part of its invoice or note on this account
    for (const { sourceType, side, rows: lines } of listCashAllocationsOf(sqlite, account.id, from, to)) {
      const groups = [...Map.groupBy(lines, (line) => `${line.documentId}:${line.settledId}`)];
      const amounts = splitMinorRatios(groups.map(([, group]) => group));
      groups.forEach(([key, group], index) => {
        const amountMinor = amounts[index];
        if (amountMinor === 0) return;
        const [first] = group;
        const debitMinor = side === "debit_total" ? amountMinor : 0;
        const creditMinor = side === "credit_total" ? amountMinor : 0;
        rows.push({
          id: `${sourceType}-${key}`,
          date: first.date,
          documentNumber: first.documentNumber,
          sourceType,
          sourceLabel: journalSourceLabel(sourceType),
          href: open(sourceType, first.documentId),
          name: first.partyName,
          description: `${first.settledNumber}: ${[...new Set(group.map((line) => line.lineDescription))].join(", ")}`,
          debitMinor,
          creditMinor,
          netMinor: account.type === "income" ? creditMinor - debitMinor : debitMinor - creditMinor,
        });
      });
    }

    rows.sort((a, b) => a.date.localeCompare(b.date) || a.documentNumber.localeCompare(b.documentNumber));
    return {
      title: `${account.name} (cash basis)`,
      subtitle: `${period} · counted when paid`,
      fullReportHref: `/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(account.id)}&${dates}`,
      fullReportLabel: "Open in general ledger",
      totalNetMinor: addMinor(rows.map((row) => row.netMinor)),
      columns: AMOUNT,
      rows,
    };
  }

  // The profit of the days given: one of the two lines at the end of the balance sheet.
  if (params.kind === "profit") {
    const rows = ledgerRows(
      getGeneralLedger(businessId, userId, { dateFrom, dateTo }).filter((row) => row.account_type === "income" || row.account_type === "expense"),
      (row) => row.account_name,
    ).map((row) => ({ ...row, netMinor: row.creditMinor - row.debitMinor }));
    return {
      title: "Net profit / (loss)",
      subtitle: period,
      fullReportHref: `/b/${businessId}/reports/profit-loss?${dates}`,
      fullReportLabel: "Open profit & loss",
      totalNetMinor: addMinor(rows.map((row) => row.netMinor)),
      columns: AMOUNT,
      rows,
    };
  }

  if (params.kind === "vat_bucket") {
    const detailRows = getVatTransactionDetail(businessId, userId, {
      periodId: params.periodId,
      bucket: params.bucket,
      emirate: params.emirate,
      direction: params.emirate ? "sales" : undefined,
      category: params.emirate ? "standard" : undefined,
    });

    const rows: DrilldownRow[] = detailRows.map((row) => {
      const vatMinor = row.direction === "sales" ? row.output_vat_minor : row.recoverable_vat_minor;
      return {
        id: row.id,
        date: row.tax_date,
        documentNumber: row.source_number,
        sourceType: row.source_type,
        sourceLabel: journalSourceLabel(row.source_type),
        href: open(row.source_type, row.source_id),
        name: row.party_name ?? "",
        description: `${row.tax_code_name}${row.supply_emirate ? ` · ${emirateLabels[row.supply_emirate as Emirate] ?? row.supply_emirate}` : ""}`,
        debitMinor: row.net_amount_minor,
        creditMinor: vatMinor,
        netMinor: vatMinor,
      };
    });

    const qs = new URLSearchParams();
    if (params.periodId) qs.set("periodId", params.periodId);
    else qs.set("dateFrom", "");
    if (params.bucket) qs.set("bucket", params.bucket);
    if (params.emirate) {
      qs.set("emirate", params.emirate);
      qs.set("direction", "sales");
      qs.set("category", "standard");
    }

    const label = params.emirate
      ? `Standard-rated sales — ${emirateLabels[params.emirate as Emirate] ?? params.emirate}`
      : params.bucket
      ? (vatReportBuckets.find((bucket) => bucket.id === params.bucket)?.label ?? params.bucket.replaceAll("_", " "))
      : "VAT transactions";

    return {
      title: label,
      subtitle: "",
      fullReportHref: `/b/${businessId}/reports/vat-transactions?${qs.toString()}`,
      fullReportLabel: "Open VAT transactions",
      totalNetMinor: addMinor(rows.map((row) => row.netMinor)),
      columns: [{ title: "Net", key: "debitMinor" }, { title: "VAT", key: "creditMinor" }],
      rows,
    };
  }

  if (params.kind === "sales" || params.kind === "purchases") {
    const { kind, partyId, itemId, text, projectId } = params;
    const lines = listTradeLines(businessId, userId, kind, { partyId, itemId, text, projectId, dateFrom, dateTo });
    const rows: DrilldownRow[] = [...Map.groupBy(lines, (line) => line.entryId).values()].map((own) => {
      const [first] = own;
      const netMinor = addMinor(own.map((line) => line.netMinor));
      const vatMinor = addMinor(own.map((line) => line.vatMinor));
      return {
        id: first.entryId,
        date: first.date,
        documentNumber: first.number,
        sourceType: first.sourceType,
        sourceLabel: journalSourceLabel(first.sourceType),
        href: open(first.sourceType, first.documentId, first.entryId),
        name: first.partyName,
        description: own.map((line) => line.title).join(", "),
        debitMinor: netMinor,
        creditMinor: vatMinor,
        netMinor: addMinor([netMinor, vatMinor]),
      };
    }).sort((a, b) => a.date.localeCompare(b.date) || a.documentNumber.localeCompare(b.documentNumber));
    const qs = new URLSearchParams({ [kind === "sales" ? "customerId" : "supplierId"]: partyId ?? "" });
    if (projectId) qs.set("projectId", projectId);
    if (dateFrom) qs.set("from", dateFrom);
    if (dateTo) qs.set("to", dateTo);
    const [first] = lines;
    return {
      title: (itemId ? first?.itemName : text ? first?.title : first?.partyName) ?? "Documents",
      subtitle: period,
      fullReportHref: partyId && !itemId && !text ? `/b/${businessId}/${kind}/invoices?${qs.toString()}` : "",
      fullReportLabel: "Open invoices",
      totalNetMinor: addMinor(rows.map((row) => row.netMinor)),
      columns: [{ title: "Net", key: "debitMinor" }, { title: "VAT", key: "creditMinor" }, { title: "Total", key: "netMinor" }],
      rows,
    };
  }

  if (params.kind === "cash_flow" && params.lineKey) {
    const { name, entries } = listCashFlowEntries(businessId, userId, params.lineKey, { dateFrom, dateTo });
    const documents = describeEntries(businessId, userId, entries.map((entry) => entry.entryId));
    return {
      title: name,
      subtitle: period,
      fullReportHref: "",
      fullReportLabel: "",
      totalNetMinor: addMinor(entries.map((entry) => entry.amountMinor)),
      columns: [{ title: "Money in", key: "debitMinor" }, { title: "Money out", key: "creditMinor" }, { title: "Net", key: "netMinor" }],
      rows: entries.map((entry) => { const { number, name: party } = documents.get(entry.entryId) ?? { number: null, name: null }; return {
        id: `${entry.entryId}-${entry.lineKey}`,
        date: entry.date,
        documentNumber: number || entry.entryNumber,
        sourceType: entry.sourceType,
        sourceLabel: journalSourceLabel(entry.sourceType),
        href: open(entry.sourceType, entry.sourceId, entry.entryId),
        name: party ?? "",
        description: ledgerWords({ party_name: party, reference: number, description: entry.description }).words ?? "",
        debitMinor: Math.max(entry.amountMinor, 0),
        creditMinor: Math.max(-entry.amountMinor, 0),
        netMinor: entry.amountMinor,
      }; }),
    };
  }

  if (params.kind === "project" && params.projectId && (params.lineKey === "income" || params.lineKey === "expense")) {
    if (!hasActionPermission(businessId, userId, "projects", "view")) throw new Error("You do not have access to projects.");
    const project = sqlite.prepare("SELECT code, name FROM projects WHERE id = ?").get(params.projectId) as { code: string; name: string } | undefined;
    if (!project) throw new Error("Project not found.");
    const lines = getProjectLedgerLines(businessId, userId, params.projectId, params.lineKey);
    return {
      title: params.lineKey === "income" ? "Income" : "Expenses",
      subtitle: `${project.code} · ${project.name}`,
      fullReportHref: "",
      fullReportLabel: "",
      totalNetMinor: addMinor(lines.map((line) => line.amountMinor)),
      columns: AMOUNT,
      nameTitle: "Account",
      rows: lines.map((line) => ({
        id: `${line.entryId}-${line.position}`,
        date: line.date,
        documentNumber: line.number,
        sourceType: line.sourceType,
        sourceLabel: journalSourceLabel(line.sourceType),
        href: open(line.sourceType, line.sourceId, line.entryId),
        name: line.accountName,
        description: line.description,
        debitMinor: line.debitMinor,
        creditMinor: line.creditMinor,
        netMinor: line.amountMinor,
      })),
    };
  }

  throw new Error("This breakdown could not be loaded.");
}
