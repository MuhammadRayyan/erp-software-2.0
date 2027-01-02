/** Every report under the words people look for it by: the Reports page and Ctrl+K read them here. */
export type ReportEntry = {
  title: string;
  path: string;
  /** More words it is found by; the names accountants know are among them. */
  keywords: string;
  /** It counts a period and opens on the one chosen last. */
  period?: true;
};

export const REPORT_GROUPS: readonly { title: string; /** Only shown to a business that keeps stock. */ stock?: true; reports: readonly ReportEntry[] }[] = [
  {
    title: "Your business",
    reports: [
      { title: "Profit & loss", path: "/reports/profit-loss", keywords: "p&l pnl income expenses profit loss earnings", period: true },
      { title: "Customers who owe you", path: "/reports/accounts-receivable", keywords: "accounts receivable ageing aging debtors who owes me unpaid overdue" },
      { title: "Suppliers to pay", path: "/reports/accounts-payable", keywords: "accounts payable ageing aging creditors you owe bills unpaid" },
      { title: "Sales by customer", path: "/reports/sales-by-customer", keywords: "best customers revenue turnover", period: true },
      { title: "Sales by item", path: "/reports/sales-by-item", keywords: "best products services sold revenue", period: true },
      { title: "Purchases by supplier", path: "/reports/purchases-by-supplier", keywords: "spending vendors costs", period: true },
      { title: "Project profitability", path: "/reports/project-profitability", keywords: "job profit margin cost", period: true },
    ],
  },
  {
    title: "Money",
    reports: [
      { title: "Bank transactions", path: "/reports/bank-transactions", keywords: "bank cash book money in out entries", period: true },
      { title: "Cash flow statement", path: "/reports/cash-flow-statement", keywords: "cashflow money in out", period: true },
      { title: "Cash flow forecast", path: "/reports/cash-flow-forecast", keywords: "cashflow next days expected planning" },
      { title: "Customer statement", path: "/reports/customer-statement", keywords: "statement of account soa" },
      { title: "Supplier statement", path: "/reports/supplier-statement", keywords: "statement of account soa vendor" },
    ],
  },
  {
    title: "For the accountant",
    reports: [
      { title: "Balance sheet", path: "/reports/balance-sheet", keywords: "assets liabilities equity financial position" },
      { title: "Trial balance", path: "/reports/trial-balance", keywords: "debit credit balances tb" },
      { title: "General ledger", path: "/reports/general-ledger", keywords: "gl account entries", period: true },
      { title: "VAT transactions", path: "/reports/vat-transactions", keywords: "tax vat detail return audit", period: true },
    ],
  },
  {
    title: "Stock",
    stock: true,
    reports: [
      { title: "Stock on hand", path: "/reports/stock-on-hand", keywords: "inventory quantity value" },
      { title: "Stock movement", path: "/reports/inventory-movement", keywords: "inventory movement in out history", period: true },
      { title: "Items to receive", path: "/reports/items-to-receive", keywords: "purchase orders open incoming" },
      { title: "Items to deliver", path: "/reports/items-to-deliver", keywords: "sales orders open backlog" },
    ],
  },
];
