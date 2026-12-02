"use client";

import { useRouter } from "next/navigation";
import { requestGuardedNavigation } from "@/hooks/use-unsaved-changes";
import { SelectNative } from "@/components/ui/select-native";
import { FileText, ShoppingCart, Truck, Receipt } from "lucide-react";

export const SUPPORTED_DOCUMENT_TYPES = [
  { value: "sales-invoice", label: "Sales Invoice", category: "Sales" },
  { value: "sales-quote", label: "Sales Quote", category: "Sales" },
  { value: "sales-order", label: "Sales Order", category: "Sales" },
  { value: "sales-credit-note", label: "Sales Credit Note", category: "Sales" },
  { value: "purchase-quote", label: "Purchase Quote", category: "Purchases" },
  { value: "purchase-order", label: "Purchase Order", category: "Purchases" },
  { value: "purchase-invoice", label: "Purchase Invoice", category: "Purchases" },
  { value: "debit-note", label: "Debit Note", category: "Purchases" },
  { value: "delivery-note", label: "Delivery Note", category: "Inventory" },
  { value: "goods-receipt", label: "Goods Receipt", category: "Inventory" },
];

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
        {POPULAR_TYPES.map((pt) => {
          const Icon = pt.icon;
          const isActive = currentType === pt.value;
          return (
            <button
              key={pt.value}
              type="button"
              onClick={() => selectType(pt.value)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-1.5 text-sm font-medium transition-all ${
                isActive
                  ? "border-primary bg-primary text-primary-foreground shadow-xs font-semibold"
                  : "border-border bg-surface text-muted-foreground hover:bg-surface-muted hover:text-foreground"
              }`}
            >
              <Icon className="size-4" />
              {pt.label}
              {pt.value !== "sales-invoice" && own.has(pt.value) ? (
                <span className="size-1.5 rounded-full bg-current opacity-70" aria-label="Has its own design" title="Has its own design" />
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Full Dropdown */}
      <div className="flex items-center gap-2">
        <span className="whitespace-nowrap text-sm font-medium text-muted-foreground">All documents:</span>
        <SelectNative
          value={currentType}
          onChange={(e) => selectType(e.target.value)}
          className="h-9 text-sm min-w-50"
        >
          <optgroup label="Sales Documents">
            {SUPPORTED_DOCUMENT_TYPES.filter((t) => t.category === "Sales").map((t) => (
              <option key={t.value} value={t.value}>{t.label}{t.value !== "sales-invoice" && own.has(t.value) ? " (own design)" : ""}</option>
            ))}
          </optgroup>
          <optgroup label="Purchase Documents">
            {SUPPORTED_DOCUMENT_TYPES.filter((t) => t.category === "Purchases").map((t) => (
              <option key={t.value} value={t.value}>{t.label}{t.value !== "sales-invoice" && own.has(t.value) ? " (own design)" : ""}</option>
            ))}
          </optgroup>
          <optgroup label="Inventory Documents">
            {SUPPORTED_DOCUMENT_TYPES.filter((t) => t.category === "Inventory").map((t) => (
              <option key={t.value} value={t.value}>{t.label}{t.value !== "sales-invoice" && own.has(t.value) ? " (own design)" : ""}</option>
            ))}
          </optgroup>
        </SelectNative>
      </div>
    </div>
  );
}
