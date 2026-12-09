"use client";

import { useRouter } from "next/navigation";
import { requestGuardedNavigation } from "@/hooks/use-unsaved-changes";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FileText, ShoppingCart, Truck, Receipt } from "lucide-react";

export const SUPPORTED_DOCUMENT_TYPES = [
  { value: "sales-invoice", label: "Sales invoice", category: "Sales" },
  { value: "sales-quote", label: "Sales quote", category: "Sales" },
  { value: "sales-order", label: "Sales order", category: "Sales" },
  { value: "sales-credit-note", label: "Sales credit note", category: "Sales" },
  { value: "purchase-quote", label: "Purchase quote", category: "Purchases" },
  { value: "purchase-order", label: "Purchase order", category: "Purchases" },
  { value: "purchase-invoice", label: "Purchase invoice", category: "Purchases" },
  { value: "debit-note", label: "Debit note", category: "Purchases" },
  { value: "delivery-note", label: "Delivery note", category: "Inventory" },
  { value: "goods-receipt", label: "Goods receipt", category: "Inventory" },
];

const CATEGORY_GROUP_LABELS: Record<string, string> = {
  Sales: "Sales documents",
  Purchases: "Purchase documents",
  Inventory: "Inventory documents",
};

const POPULAR_TYPES = [
  { value: "sales-invoice", label: "Invoice", icon: Receipt },
  { value: "sales-quote", label: "Quote", icon: FileText },
  { value: "sales-order", label: "Order", icon: ShoppingCart },
  { value: "purchase-order", label: "PO", icon: ShoppingCart },
  { value: "delivery-note", label: "Delivery", icon: Truck },
];

export function TemplateSelector({
  currentType,
  businessId,
  customizedTypes = [],
}: {
  currentType: string;
  businessId: string;
  /** Types with a design of their own; the rest follow the Sales invoice design. */
  customizedTypes?: string[];
}) {
  const router = useRouter();
  const own = new Set(customizedTypes);

  function selectType(type: string) {
    const href = `/b/${businessId}/settings/document-templates?type=${type}`;
    // Asks first when the open design has unsaved changes.
    requestGuardedNavigation(href, () => router.push(href));
  }

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      {/* Quick Pills */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-muted-foreground mr-1">Document:</span>
        <SegmentedControl
          ariaLabel="Document"
          size="md"
          value={POPULAR_TYPES.some((pt) => pt.value === currentType) ? currentType : null}
          onValueChange={selectType}
          options={POPULAR_TYPES.map((pt) => {
            const Icon = pt.icon;
            return {
              value: pt.value,
              label: (
                <>
                  <Icon className="size-4" aria-hidden="true" />
                  {pt.label}
                  {pt.value !== "sales-invoice" && own.has(pt.value) ? (
                    <span className="size-1.5 rounded-full bg-current opacity-70" aria-label="Has its own design" title="Has its own design" />
                  ) : null}
                </>
              ),
            };
          })}
        />
      </div>

      {/* Full Dropdown */}
      <div className="flex items-center gap-2">
        <span className="whitespace-nowrap text-sm font-medium text-muted-foreground">All documents:</span>
        <div className="w-56">
          <Select
            ariaLabel="All documents"
            value={currentType}
            onValueChange={selectType}
            options={["Sales", "Purchases", "Inventory"].flatMap((category) =>
              SUPPORTED_DOCUMENT_TYPES.filter((t) => t.category === category).map((t) => ({
                value: t.value,
                label: `${t.label}${t.value !== "sales-invoice" && own.has(t.value) ? " (own design)" : ""}`,
                description: CATEGORY_GROUP_LABELS[category],
              })),
            )}
          />
        </div>
      </div>
    </div>
  );
}
