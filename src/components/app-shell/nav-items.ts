import {
  ArrowRightLeft,
  Banknote,
  CalendarCheck,
  BookOpenText,
  ContactRound,
  FileClock,
  FileText,
  FolderKanban,
  LayoutDashboard,
  ReceiptText,
  Scale,
  Settings,
  ShoppingCart,
  Truck,
  FileInput,
  FileCode2,
  MapPin,
  Package,
  PackageCheck,
  Receipt,
  HandCoins,
  SlidersHorizontal,
  Users,
  Calculator,
  Coins,
  ListChecks,
  ShieldCheck,
  Landmark,
} from "lucide-react";
import type { ModuleKey } from "@/core/permissions/permissions";
import type { AccountFeatureKey, AccountFeatures } from "@/core/permissions/account-features";


export type NavItem = {
  label: string;
  path: string;
  icon: typeof LayoutDashboard;
  module?: ModuleKey;
  modules?: readonly ModuleKey[];
  /** Hidden while the platform admin has this feature off for the account (account-features.ts). */
  feature?: AccountFeatureKey;
};

/** Whether the account has what an item needs: its module (or one of its modules) and its feature. */
export function isNavItemAllowed(item: NavItem, modules: readonly string[], features?: Partial<AccountFeatures>): boolean {
  if (item.feature && features?.[item.feature] === false) return false;
  if (item.modules) return item.modules.some((m) => modules.includes(m));
  if (item.module) return modules.includes(item.module);
  return true;
}

export const primaryNav: { label?: string; items: NavItem[] }[] = [
  {
    items: [
      { label: "Overview", path: "/overview", icon: LayoutDashboard },
      { label: "Approval queue", path: "/approvals", icon: ShieldCheck },
    ],
  },
  {
    label: "Sales",
    items: [
      { label: "Customers", path: "/customers", icon: ContactRound, module: "sales" },
      { label: "Sales quotes", path: "/sales/quotes", icon: FileText, module: "sales" },
      { label: "Sales orders", path: "/sales/orders", icon: ShoppingCart, module: "sales" },
      { label: "Pro forma invoices", path: "/sales/proformas", icon: FileClock, module: "sales" },
      { label: "Sales invoices", path: "/sales/invoices", icon: ReceiptText, module: "sales" },
      { label: "Receipts", path: "/sales/receipts", icon: Receipt, module: "sales" },
      { label: "Sales credit notes", path: "/sales/credit-notes", icon: ReceiptText, module: "sales" },
      { label: "E-invoicing", path: "/einvoicing", icon: FileCode2, module: "einvoicing" },
      { label: "Delivery notes", path: "/sales/delivery-notes", icon: Truck, modules: ["sales", "inventory"] },
    ],
  },
  {
    label: "Purchases",
    items: [
      { label: "Suppliers", path: "/suppliers", icon: Truck, module: "purchases" },
      { label: "Purchase quotes", path: "/purchases/quotes", icon: FileText, module: "purchases" },
      { label: "Purchase orders", path: "/purchases/orders", icon: ShoppingCart, module: "purchases" },
      { label: "Supplier pro formas", path: "/purchases/proformas", icon: FileClock, module: "purchases" },
      { label: "Purchase invoices", path: "/purchases/invoices", icon: FileInput, module: "purchases" },
      { label: "Payments", path: "/purchases/payments", icon: HandCoins, module: "purchases" },
      { label: "Debit notes", path: "/purchases/debit-notes", icon: ReceiptText, module: "purchases" },
      { label: "Goods receipts", path: "/purchases/goods-receipts", icon: PackageCheck, modules: ["purchases", "inventory"] },
    ],
  },
  {
    label: "Accounts",
    items: [
      { label: "Accounts", path: "/banking/accounts", icon: Banknote, module: "banking" },
      { label: "Money in & out", path: "/banking/transactions", icon: ArrowRightLeft, module: "banking" },
      { label: "Cheques", path: "/banking/pdcs", icon: ReceiptText, module: "banking" },
    ],
  },
  {
    label: "Projects",
    items: [{ label: "Projects", path: "/projects", icon: FolderKanban, module: "projects" }],
  },
  {
    label: "Inventory",
    items: [
      { label: "Inventory items", path: "/inventory/items", icon: Package, module: "inventory" },
      { label: "Inventory locations", path: "/inventory/locations", icon: MapPin, module: "inventory" },
      { label: "Stock adjustments", path: "/inventory/adjustments", icon: SlidersHorizontal, module: "inventory" },
    ],
  },
  {
    label: "Accounting",
    items: [
      { label: "Chart of accounts", path: "/accounting/chart-of-accounts", icon: BookOpenText, module: "accounting" },
      { label: "Journal", path: "/accounting/journal", icon: Scale, module: "accounting" },
      { label: "Find & recode", path: "/accounting/find-and-recode", icon: SlidersHorizontal, module: "accounting" },
      { label: "FX revaluation", path: "/accounting/fx-revaluation", icon: Coins, module: "accounting" },
    ],
  },
  {
    label: "HR & payroll",
    items: [
      { label: "Employees", path: "/payroll/employees", icon: Users, module: "payroll" },
      { label: "Pay run", path: "/payroll/run", icon: CalendarCheck, module: "payroll" },
      { label: "Payslips", path: "/payroll/payslips", icon: ReceiptText, module: "payroll" },
      { label: "Salary payments", path: "/payroll/payments", icon: Banknote, module: "payroll" },
      { label: "Advances", path: "/payroll/advances", icon: HandCoins, module: "payroll" },
      { label: "Payslip items", path: "/payroll/items", icon: ListChecks, module: "payroll" },
      { label: "End of service", path: "/payroll/eosb-calculator", icon: Calculator, module: "payroll" },
      { label: "Gratuity accruals", path: "/payroll/gratuity", icon: Landmark, module: "payroll" },
    ],
  },
  {
    label: "Reports",
    items: [
      { label: "Reports", path: "/reports", icon: FileText, module: "reports" },
      { label: "UAE VAT return", path: "/tax/vat", icon: ReceiptText, module: "reports" },
    ],
  },
];

export const settingsNav: NavItem = { label: "Settings", path: "/settings", icon: Settings, module: "settings" };
