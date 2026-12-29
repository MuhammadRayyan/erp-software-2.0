"use client";

import {
  TradeDocumentForm,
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
import { saveSalesQuoteAction } from "./actions";
import { salesQuoteInputSchema, type SalesQuoteInput } from "./quote-input";
import type { SalesQuoteStatus } from "./quote-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "sales-quote",
  basePath: "/sales/quotes",
  direction: "sales",
  headerTitle: "Quote details",
  dateLabel: "Quote date",
  expectedDateLabel: "Valid until",
  referenceLabel: "Customer reference",
  issuedStatus: "sent",
  showSubject: true,
};

export function SalesQuoteForm({
  businessId,
  quoteId,
  customers,
  ...props
}: {
  businessId: string;
  quoteId?: string;
  status?: SalesQuoteStatus;
  customers: TradeDocumentParty[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SalesQuoteInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  state?: RevisionState;
  /** Accepted: only its reference, validity and wording. */
  wordsOnly?: boolean;
}) {
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={salesQuoteInputSchema}
      businessId={businessId}
      documentId={quoteId}
      parties={customers}
      onSave={(values, intent) => saveSalesQuoteAction(businessId, quoteId ?? null, values, intent)}
    />
  );
}
