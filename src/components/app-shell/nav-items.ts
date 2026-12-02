import {
  Banknote,
  BookOpenText,
  ContactRound,
  FileText,
  FolderKanban,
  LayoutDashboard,
  Mail,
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


export type NavItem = {
  label: string;
  path: string;
  icon: typeof LayoutDashboard;
  module?: ModuleKey;
  modules?: readonly ModuleKey[];
};

export const primaryNav: { label?: string; items: NavItem[] }[] = [
  {
    items: [
      { label: "Overview", path: "/overview", icon: LayoutDashboard },
      { label: "Approval Queue", path: "/approvals", icon: ShieldCheck },
    ],
  },
  {
    label: "Sales",
    items: [
      { label: "Customers", path: "/customers", icon: ContactRound, module: "sales" },
      { label: "Sales Quotes", path: "/sales/quotes", icon: FileText, module: "sales" },
      { label: "Sales Orders", path: "/sales/orders", icon: ShoppingCart, module: "sales" },
      { label: "Sales Invoices", path: "/sales/invoices", icon: ReceiptText, module: "sales" },
      { label: "Receipts", path: "/sales/receipts", icon: Receipt, module: "sales" },
      { label: "Sales Credit Notes", path: "/sales/credit-notes", icon: ReceiptText, module: "sales" },
      { label: "E-Invoicing", path: "/einvoicing", icon: FileCode2, module: "einvoicing" },
      { label: "Delivery Notes", path: "/sales/delivery-notes", icon: Truck, module: "inventory" },
      { label: "Sent Emails", path: "/emails", icon: Mail, modules: ["sales", "purchases"] as const },
    ],
  },
  {
    label: "Purchases",
    items: [
      { label: "Suppliers", path: "/suppliers", icon: Truck, module: "purchases" },
      { label: "Purchase Quotes", path: "/purchases/quotes", icon: FileText, module: "purchases" },
      { label: "Purchase Orders", path: "/purchases/orders", icon: ShoppingCart, module: "purchases" },
      { label: "Purchase Invoices", path: "/purchases/invoices", icon: FileInput, module: "purchases" },
      { label: "Supplier Payments", path: "/purchases/payments", icon: HandCoins, module: "purchases" },
      { label: "Debit Notes", path: "/purchases/debit-notes", icon: ReceiptText, module: "purchases" },
      { label: "Goods Receipts", path: "/purchases/goods-receipts", icon: PackageCheck, module: "inventory" },
    ],
  },
  {
    label: "Banking",
    items: [
      { label: "Bank Accounts", path: "/banking/accounts", icon: Banknote, module: "banking" },
      { label: "Post-Dated Cheques", path: "/banking/pdcs", icon: ReceiptText, module: "banking" },
    ],
  },
  {
    label: "Projects",
    items: [{ label: "Projects", path: "/projects", icon: FolderKanban, module: "projects" }],
  },
  {
    label: "Inventory",
    items: [
      { label: "Inventory Items", path: "/inventory/items", icon: Package, module: "inventory" },
      { label: "Inventory Locations", path: "/inventory/locations", icon: MapPin, module: "inventory" },
      { label: "Stock Adjustments", path: "/inventory/adjustments", icon: SlidersHorizontal, module: "inventory" },
    ],
  },
  {
    label: "Accounting",
    items: [
      { label: "Chart of Accounts", path: "/accounting/chart-of-accounts", icon: BookOpenText, module: "accounting" },
      { label: "Journal", path: "/accounting/journal", icon: Scale, module: "accounting" },
      { label: "Find & Recode", path: "/accounting/find-and-recode", icon: SlidersHorizontal, module: "accounting" },
      { label: "FX Revaluation", path: "/accounting/fx-revaluation", icon: Coins, module: "accounting" },
    ],
  },
  {
    label: "HR & Payroll",
    items: [
      { label: "Employees", path: "/payroll/employees", icon: Users, module: "payroll" },
      { label: "Payslips", path: "/payroll/payslips", icon: ReceiptText, module: "payroll" },
      { label: "Payslip Items", path: "/payroll/items", icon: ListChecks, module: "payroll" },
      { label: "EOSB Calculator", path: "/payroll/eosb-calculator", icon: Calculator, module: "payroll" },
      { label: "Gratuity Accruals", path: "/payroll/gratuity", icon: Landmark, module: "payroll" },
    ],
  },
  {
    label: "Reports",
    items: [
      { label: "Reports", path: "/reports", icon: FileText, module: "reports" },
      { label: "UAE VAT Return", path: "/tax/vat", icon: ReceiptText, module: "reports" },
    ],
  },
];

export const settingsNav: NavItem = { label: "Settings", path: "/settings", icon: Settings, module: "settings" };
