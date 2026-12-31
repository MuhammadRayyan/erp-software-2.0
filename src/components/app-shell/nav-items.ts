import { BANK_AND_CASH } from "@/modules/banking/words";
import {
  ArrowRightLeft,
  Banknote,
  BookOpenText,
  ContactRound,
  FileClock,
  FileText,
  FolderKanban,
  LayoutDashboard,
  ListPlus,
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
  Coins,
  DoorOpen,
  ShieldCheck,
} from "lucide-react";
import { scopeModules } from "@/core/permissions/module-access";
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
  /** More words Ctrl+K finds it by. */
  keywords?: string;
  /** Paths of other pages that belong to it: it is marked there too. */
  also?: readonly string[];
};

/** Whether the page at `pagePath` (inside the business) is the item's own, or belongs to it. */
export function isNavItemActive(item: NavItem, pagePath: string): boolean {
  return [item.path, ...(item.also ?? [])].some((path) => pagePath === path || (path !== "/overview" && pagePath.startsWith(`${path}/`)));
}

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
      // Its figures come from these; for a person with none of them it would be empty, so it isn't there.
      { label: "Overview", path: "/overview", icon: LayoutDashboard, modules: ["sales", "purchases", "banking", "reports"] },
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
      { label: "Receipts", path: "/sales/receipts", icon: Receipt, modules: scopeModules("payments"), also: ["/purchases/refunds"] },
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
      { label: "Payments", path: "/purchases/payments", icon: HandCoins, modules: scopeModules("payments"), also: ["/sales/refunds"] },
      { label: "Debit notes", path: "/purchases/debit-notes", icon: ReceiptText, module: "purchases", keywords: "supplier credit note return refund" },
      { label: "Goods receipts", path: "/purchases/goods-receipts", icon: PackageCheck, modules: ["purchases", "inventory"] },
    ],
  },
  {
    label: BANK_AND_CASH,
    items: [
      { label: BANK_AND_CASH, path: "/banking/accounts", icon: Banknote, module: "banking", keywords: "accounts bank account balance reconcile import statement iban petty cash" },
      { label: "Transfers", path: "/banking/transactions", icon: ArrowRightLeft, module: "banking", keywords: "account transfers move money between accounts", also: ["/banking/transfers"] },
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
      { label: "Stock adjustments", path: "/inventory/adjustments", icon: SlidersHorizontal, module: "inventory", keywords: "stock adjustment count writeoff opening balance" },
    ],
  },
  {
    label: "Accounting",
    items: [
      { label: "Chart of accounts", path: "/accounting/chart-of-accounts", icon: BookOpenText, module: "accounting" },
      { label: "Journal", path: "/accounting/journal", icon: Scale, module: "accounting" },
      { label: "Find & recode", path: "/accounting/find-and-recode", icon: SlidersHorizontal, module: "accounting" },
      { label: "FX revaluation", path: "/accounting/fx-revaluation", icon: Coins, module: "accounting", keywords: "foreign exchange currency unrealized gain loss revalue period end closing rate" },
    ],
  },
  {
    label: "HR & payroll",
    items: [
      { label: "Employees", path: "/payroll/employees", icon: Users, module: "payroll", keywords: "staff leave raise increment", also: ["/payroll/departments"] },
      { label: "Payslips", path: "/payroll/payslips", icon: ReceiptText, module: "payroll", keywords: "pay run payroll overtime bonus salary slip", also: ["/payroll/items"] },
      { label: "Salary payments", path: "/payroll/payments", icon: Banknote, module: "payroll", keywords: "wps sif" },
      { label: "Advances", path: "/payroll/advances", icon: HandCoins, module: "payroll", keywords: "loan" },
      { label: "End of service", path: "/payroll/end-of-service", icon: DoorOpen, module: "payroll", keywords: "gratuity final settlement eosb" },
    ],
  },
  {
    label: "Reports",
    items: [
      { label: "Reports", path: "/reports", icon: FileText, modules: scopeModules("any-report") },
      { label: "UAE VAT return", path: "/tax/vat", icon: ReceiptText, modules: scopeModules("financials"), keywords: "vat tax fta form 201 accounting reports return" },
    ],
  },
];

export const settingsNav: NavItem = { label: "Settings", path: "/settings", icon: Settings, module: "settings" };
/** Under a menu that is still the short one of the first day. */
export const moreNav: NavItem = { label: "More in the menu", path: "/settings/customize", icon: ListPlus, module: "settings" };
