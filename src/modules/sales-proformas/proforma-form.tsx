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
import { saveSalesProformaAction } from "./actions";
import { salesProformaInputSchema, type SalesProformaInput } from "./proforma-input";
import type { SalesProformaStatus } from "./proforma-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "sales-proforma",
  basePath: "/sales/proformas",
  direction: "sales",
  headerTitle: "Pro forma details",
  dateLabel: "Date",
  expectedDateLabel: "Valid until",
  expectedDateOptional: true,
  referenceLabel: "Customer PO no.",
  issuedStatus: "sent",
  showSubject: true,
};

export function SalesProformaForm({
  businessId,
  proformaId,
  customers,
  orders,
  quotes,
  ...props
}: {
  businessId: string;
  proformaId?: string;
  isPrefilled?: boolean;
  status?: SalesProformaStatus;
  customers: TradeDocumentParty[];
  orders: ProformaLinkOption[];
  quotes: ProformaLinkOption[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SalesProformaInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
}) {
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={salesProformaInputSchema}
      businessId={businessId}
      documentId={proformaId}
      parties={customers}
      slots={{
        afterParty: (slot) => (
          <ProformaLinkFields slot={slot} orders={orders} quotes={quotes} orderField="salesOrderId" quoteField="salesQuoteId" orderLabel="Sales order" quoteLabel="Sales quote" partyField="customerId" />
        ),
        pricing: (slot) => <ProformaRequestFields slot={slot} />,
        afterTotals: (slot) => <ProformaRequestSummary slot={slot} />,
      }}
      onSave={(values, intent) => saveSalesProformaAction(businessId, proformaId ?? null, values, intent)}
    />
  );
}
