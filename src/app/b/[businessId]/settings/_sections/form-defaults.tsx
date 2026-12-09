import Link from "@/components/ui/link";
import { ChevronRight, FileText, ShoppingCart, ReceiptText, Truck, FileInput } from "lucide-react";

const FORM_GROUPS = [
  {
    category: "Sales documents",
    forms: [
      {
        id: "sales-quote",
        label: "Sales quote",
        icon: FileText,
      },
      {
        id: "sales-order",
        label: "Sales order",
        icon: ShoppingCart,
      },
      {
        id: "sales-invoice",
        label: "Sales invoice",
        icon: ReceiptText,
      },
      {
        id: "sales-credit-note",
        label: "Sales credit note",
        icon: ReceiptText,
      },
      {
        id: "delivery-note",
        label: "Delivery note",
        icon: Truck,
      },
    ],
  },
  {
    category: "Purchase documents",
    forms: [
      {
        id: "purchase-quote",
        label: "Purchase quote / RFQ",
        icon: FileText,
      },
      {
        id: "purchase-order",
        label: "Purchase order",
        icon: ShoppingCart,
      },
      {
        id: "purchase-invoice",
        label: "Purchase invoice",
        icon: FileInput,
      },
      {
        id: "debit-note",
        label: "Debit note",
        icon: ReceiptText,
      },
      {
        id: "goods-receipt",
        label: "Goods receipt",
        icon: Truck,
      },
    ],
  },
  {
    category: "Inventory & stock",
    forms: [
      {
        id: "stock-adjustment",
        label: "Stock adjustment",
        icon: FileText,
      },
    ],
  },
];

/** Links to the per-document form defaults (line toggles, terms, notes). */
export function FormDefaultsSection({ businessId }: { businessId: string }) {
  return (
    <div className="space-y-6">
      {FORM_GROUPS.map((group) => (
        <section
          key={group.category}
          className="rounded-xl border border-border bg-surface-raised p-4 sm:p-5 shadow-xs space-y-3"
        >
          <div className="border-b border-border/60 pb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.category}</h2>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {group.forms.map((form) => (
              <Link
                key={form.id}
                href={`/b/${businessId}/settings/form-defaults/${form.id}`}
                className="group relative flex h-11 items-center justify-between rounded-lg border border-border/70 bg-surface px-3 transition-all duration-150 hover:border-primary/50 hover:bg-surface-muted/50 hover:shadow-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0 pr-1">
                  <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                    <form.icon className="size-3.5" />
                  </div>
                  <span className="text-xs sm:text-sm font-medium text-foreground group-hover:text-primary transition-colors truncate">
                    {form.label}
                  </span>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:text-primary group-hover:translate-x-0.5" />
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
