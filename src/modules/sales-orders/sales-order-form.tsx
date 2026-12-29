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
import { saveSalesOrderAction } from "./actions";
import { salesOrderInputSchema, type SalesOrderInput } from "./sales-order-input";
import type { SalesOrderStatus } from "./sales-order-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "sales-order",
  basePath: "/sales/orders",
  direction: "sales",
  headerTitle: "Order details",
  dateLabel: "Order date",
  expectedDateLabel: "Expected date",
  alsoIssuedStatuses: ["completed"],
  referenceLabel: "Customer PO no.",
  expectedDateOptional: true,
  issuedStatus: "active",
  showSubject: true,
  sourceQuoteField: "salesQuoteId",
  sourceQuoteLabel: "Sales quote",
};

export function SalesOrderForm({
  businessId,
  orderId,
  customers,
  quotes,
  ...props
}: {
  businessId: string;
  orderId?: string;
  status?: SalesOrderStatus;
  customers: TradeDocumentParty[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  quotes?: ({ id: string; quoteNumber: string; customerId: string; date?: string } & QuoteUse)[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SalesOrderInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  state?: RevisionState;
}) {
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={salesOrderInputSchema}
      businessId={businessId}
      documentId={orderId}
      parties={customers}
      sourceQuotes={quotes?.map(({ customerId, ...quote }) => ({ ...quote, partyId: customerId }))}
      onSave={(values, intent, ordersKnown) => saveSalesOrderAction(businessId, orderId ?? null, values, intent, ordersKnown)}
    />
  );
}
