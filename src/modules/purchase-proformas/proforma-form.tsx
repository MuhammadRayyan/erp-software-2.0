"use client";

import {
  TradeDocumentForm,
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
import { ProformaLinkFields, ProformaRequestFields, ProformaRequestSummary, type ProformaLinkOption } from "@/modules/proformas/proforma-form-fields";
import { savePurchaseProformaAction } from "./actions";
import { purchaseProformaInputSchema, type PurchaseProformaInput } from "./proforma-input";
import type { PurchaseProformaStatus } from "./proforma-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "purchase-proforma",
  basePath: "/purchases/proformas",
  direction: "purchases",
  headerTitle: "Supplier pro forma details",
  dateLabel: "Date",
  expectedDateLabel: "Valid until",
  expectedDateOptional: true,
  referenceLabel: "Supplier pro forma no.",
  issuedStatus: "sent",
  showSubject: false,
};

export function PurchaseProformaForm({
  businessId,
  proformaId,
  suppliers,
  orders,
  quotes,
  ...props
}: {
  businessId: string;
  proformaId?: string;
  isPrefilled?: boolean;
  status?: PurchaseProformaStatus;
  suppliers: TradeDocumentParty[];
  orders: ProformaLinkOption[];
  quotes: ProformaLinkOption[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: PurchaseProformaInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
}) {
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={purchaseProformaInputSchema}
      businessId={businessId}
      documentId={proformaId}
      parties={suppliers}
      slots={{
        afterParty: (slot) => (
          <ProformaLinkFields slot={slot} orders={orders} quotes={quotes} orderField="purchaseOrderId" quoteField="purchaseQuoteId" orderLabel="Purchase order" quoteLabel="Purchase quote" partyField="supplierId" />
        ),
        pricing: (slot) => <ProformaRequestFields slot={slot} />,
        afterTotals: (slot) => <ProformaRequestSummary slot={slot} />,
      }}
      onSave={(values, intent) => savePurchaseProformaAction(businessId, proformaId ?? null, values, intent)}
    />
  );
}
