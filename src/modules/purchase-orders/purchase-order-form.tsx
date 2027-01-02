"use client";

import {
  TradeDocumentForm,
  type QuoteUse,
  type RevisionState,
  type TradeDocumentFormConfig,
  type TradeDocumentItem,
  type TradeDocumentParty,
  type TradeDocumentProject,
  type TradeDocumentTaxCode,
} from "@/components/documents/trade-document-form";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { savePurchaseOrderAction } from "./actions";
import { purchaseOrderInputSchema, type PurchaseOrderInput } from "./purchase-order-input";
import type { PurchaseOrderStatus } from "./purchase-order-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "purchase-order",
  basePath: "/purchases/orders",
  direction: "purchases",
  headerTitle: "Order details",
  dateLabel: "Order date",
  expectedDateLabel: "Expected date",
  expectedDateOptional: true,
  showSubject: true,
  issuedStatus: "issued",
  // A closed order is edited as an issued one ("Save changes"); the save decides again whether its bills cover it.
  alsoIssuedStatuses: ["closed"],
  sourceQuoteField: "purchaseQuoteId",
  sourceQuoteLabel: "Purchase quote",
  // Our order number is the PO number; this is the supplier's own number (their quotation or sales order).
  referenceLabel: "Supplier reference",
};

export function PurchaseOrderForm({
  businessId,
  orderId,
  suppliers,
  quotes,
  ...props
}: {
  businessId: string;
  orderId?: string;
  status?: PurchaseOrderStatus;
  suppliers: TradeDocumentParty[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  quotes?: ({ id: string; quoteNumber: string; supplierId: string; date?: string } & QuoteUse)[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: PurchaseOrderInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  state?: RevisionState;
}) {
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={purchaseOrderInputSchema}
      businessId={businessId}
      documentId={orderId}
      parties={suppliers}
      sourceQuotes={quotes?.map(({ supplierId, ...quote }) => ({ ...quote, partyId: supplierId }))}
      onSave={(values, intent, ordersKnown) => savePurchaseOrderAction(businessId, orderId ?? null, values, intent, ordersKnown)}
    />
  );
}
