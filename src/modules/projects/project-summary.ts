/**
 * The summary cards on a project's overview, in display order. Six show by
 * default; the rest start hidden and are switched on from "Customize" (one
 * choice per user for all projects). Sales cards need sales access and
 * purchase cards purchase access, like the Sales and Purchases tabs; the
 * ledger cards (Income, Expenses, Profit) need only the projects module.
 *
 * Profit-type cards are net of VAT; money owed or paid includes VAT.
 */

export type ProjectSummaryCard = {
  id: string;
  label: string;
  /** Minor units, base currency. */
  valueMinor: number;
  /** Small line under the value. */
  note: string | null;
  hidden: boolean;
  /** The ledger lines it is the sum of. */
  lines?: "income" | "expense";
};

export type ProjectSummaryFigures = {
  incomeMinor: number;
  expensesMinor: number;
  /** Profit over income (ledger), null without income. */
  marginPercent: number | null;
  quotedMinor: number;
  orderedMinor: number;
  toInvoiceMinor: number;
  outstandingMinor: number;
  collectedMinor: number;
  committedMinor: number;
  toPayMinor: number;
  paidMinor: number;
  /** Quotes and orders left out of a figure because their currency has no rate yet. */
  withoutRate?: { quoted: number; ordered: number; toInvoice: number; committed: number };
};

/** Profit in percent of income; null when there is none, or more was credited than invoiced: a loss over it would read as a gain. */
export const marginPercent = (incomeMinor: number, costMinor: number) => (incomeMinor > 0 ? ((incomeMinor - costMinor) / incomeMinor) * 100 : null);

type Area = "ledger" | "sales" | "purchases";

export function buildProjectSummaryCards(
  figures: ProjectSummaryFigures,
  access: { canViewSales: boolean; canViewPurchases: boolean },
): ProjectSummaryCard[] {
  const profitMinor = figures.incomeMinor - figures.expensesMinor;
  const without = (count = 0) => (count ? `${count} without a rate` : null);
  const cards: (ProjectSummaryCard & { area: Area })[] = [
    { id: "income", label: "Income", valueMinor: figures.incomeMinor, note: null, hidden: false, area: "ledger", lines: "income" },
    { id: "expenses", label: "Expenses", valueMinor: figures.expensesMinor, note: null, hidden: false, area: "ledger", lines: "expense" },
    { id: "profit", label: "Profit", valueMinor: profitMinor, note: figures.marginPercent === null ? null : `${figures.marginPercent.toFixed(1)}% margin`, hidden: false, area: "ledger" },
    { id: "revised-profit", label: "Revised profit", valueMinor: profitMinor - figures.committedMinor, note: without(figures.withoutRate?.committed), hidden: true, area: "purchases" },
    { id: "quoted", label: "Quoted", valueMinor: figures.quotedMinor, note: without(figures.withoutRate?.quoted), hidden: true, area: "sales" },
    { id: "ordered", label: "Ordered", valueMinor: figures.orderedMinor, note: without(figures.withoutRate?.ordered), hidden: true, area: "sales" },
    { id: "to-invoice", label: "To invoice", valueMinor: figures.toInvoiceMinor, note: without(figures.withoutRate?.toInvoice), hidden: false, area: "sales" },
    { id: "outstanding", label: "Customers owe you", valueMinor: figures.outstandingMinor, note: "incl. VAT", hidden: false, area: "sales" },
    { id: "collected", label: "Collected", valueMinor: figures.collectedMinor, note: "incl. VAT", hidden: true, area: "sales" },
    { id: "committed", label: "Committed", valueMinor: figures.committedMinor, note: without(figures.withoutRate?.committed), hidden: false, area: "purchases" },
    { id: "to-pay", label: "To pay", valueMinor: figures.toPayMinor, note: "incl. VAT", hidden: true, area: "purchases" },
    { id: "paid", label: "Paid", valueMinor: figures.paidMinor, note: "incl. VAT", hidden: true, area: "purchases" },
  ];
  const allowed = (area: Area) => area === "ledger" || (area === "sales" ? access.canViewSales : access.canViewPurchases);
  return cards.flatMap(({ area, ...card }) => (allowed(area) ? [card] : []));
}
