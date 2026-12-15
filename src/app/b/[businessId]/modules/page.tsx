import { notFound } from "next/navigation";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess } from "@/core/permissions/permissions";
import type { ModuleKey } from "@/core/permissions/module-access";
import { getDashboardCounts } from "@/modules/reports/report-service";
import { getHiddenNavPaths } from "@/modules/preferences/nav-customization-service";
import { isNavPathVisible } from "@/components/app-shell/nav-customization";
import { FileClock, FileText, ShoppingCart, ReceiptText, Truck, FileInput, Package, Banknote, Scale, ContactRound } from "lucide-react";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";

export default async function ModulesPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) notFound();

  const counts = getDashboardCounts(businessId, user.id);
  const enabledModules = new Set<ModuleKey>(access.modules);
  const hiddenNavPaths = getHiddenNavPaths(businessId, user.id);

  const rawSections: Array<{
    title: string;
    items: Array<{
      label: string;
      path: string;
      icon: typeof FileText;
      count: number;
      requiredModules: readonly ModuleKey[];
    }>;
  }> = [
    {
      title: "Sales & receivables",
      items: [
        { label: "Customers", path: "customers", icon: ContactRound, count: counts.customers, requiredModules: ["sales"] },
        { label: "Sales quotes", path: "sales/quotes", icon: FileText, count: counts.salesQuotes, requiredModules: ["sales"] },
        { label: "Sales orders", path: "sales/orders", icon: ShoppingCart, count: counts.salesOrders, requiredModules: ["sales"] },
        { label: "Pro forma invoices", path: "sales/proformas", icon: FileClock, count: counts.salesProformas, requiredModules: ["sales"] },
        { label: "Sales invoices", path: "sales/invoices", icon: ReceiptText, count: counts.salesInvoices, requiredModules: ["sales"] },
        { label: "Credit notes", path: "sales/credit-notes", icon: ReceiptText, count: counts.salesCreditNotes, requiredModules: ["sales"] },
      ],
    },
    {
      title: "Purchases & payables",
      items: [
        { label: "Suppliers", path: "suppliers", icon: Truck, count: counts.suppliers, requiredModules: ["purchases"] },
        { label: "Purchase quotes", path: "purchases/quotes", icon: FileText, count: counts.purchaseQuotes, requiredModules: ["purchases"] },
        { label: "Purchase orders", path: "purchases/orders", icon: ShoppingCart, count: counts.purchaseOrders, requiredModules: ["purchases"] },
        { label: "Supplier pro formas", path: "purchases/proformas", icon: FileClock, count: counts.purchaseProformas, requiredModules: ["purchases"] },
        { label: "Purchase invoices", path: "purchases/invoices", icon: FileInput, count: counts.purchaseInvoices, requiredModules: ["purchases"] },
      ],
    },
    {
      title: "Inventory & logistics",
      items: [
        { label: "Inventory items", path: "inventory/items", icon: Package, count: counts.inventoryItems, requiredModules: ["inventory"] },
        { label: "Goods receipts", path: "purchases/goods-receipts", icon: Package, count: counts.goodsReceipts, requiredModules: ["inventory", "purchases"] },
        { label: "Delivery notes", path: "sales/delivery-notes", icon: Truck, count: counts.deliveryNotes, requiredModules: ["inventory", "sales"] },
      ],
    },
    {
      title: "Cash & accounting",
      items: [
        { label: "Accounts", path: "banking/accounts", icon: Banknote, count: counts.bankAccounts, requiredModules: ["banking"] },
        { label: "Receipts", path: "sales/receipts", icon: ReceiptText, count: counts.receipts, requiredModules: ["banking", "sales"] },
        { label: "Supplier payments", path: "purchases/payments", icon: Banknote, count: counts.payments, requiredModules: ["banking", "purchases"] },
        { label: "Journal entries", path: "accounting/journal", icon: Scale, count: counts.journals, requiredModules: ["accounting"] },
      ],
    },
  ];

  const sections = rawSections
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          item.requiredModules.some((mod) => enabledModules.has(mod)) &&
          isNavPathVisible(`/${item.path}`, hiddenNavPaths),
      ),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="page-container">
      <PageHeader title="Modules directory" />
      <div className="mt-5 grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        {sections.map(section => (
          <section key={section.title} className="rounded-xl border border-border bg-surface shadow-sm overflow-hidden flex flex-col">
            <div className="bg-surface-muted/50 px-4 py-3 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground">{section.title}</h3>
            </div>
            <ul className="divide-y divide-border flex-1">
              {section.items.map(item => (
                <li key={item.label}>
                  <Link 
                    href={`/b/${businessId}/${item.path}`}
                    className="flex items-center justify-between px-4 py-3 hover:bg-primary/5 transition-colors group"
                  >
                    <div className="flex items-center gap-3">
                      <item.icon className="size-4 text-muted-foreground group-hover:text-primary transition-colors" />
                      <span className="text-sm font-medium text-foreground group-hover:text-primary transition-colors">{item.label}</span>
                    </div>
                    {item.count > 0 ? (
                      <span className="inline-flex items-center justify-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                        {item.count}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">-</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
