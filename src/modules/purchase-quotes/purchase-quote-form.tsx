"use client";

import { useState } from "react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { withoutPrices } from "@/modules/purchase-quotes/price-request";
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
import { savePurchaseQuoteAction } from "./actions";
import { purchaseQuoteInputSchema, type PurchaseQuoteInput } from "./purchase-quote-input";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";

const CONFIG: TradeDocumentFormConfig = {
  kind: "purchase-quote",
  basePath: "/purchases/quotes",
  direction: "purchases",
  headerTitle: "Quote details",
  dateLabel: "Quote date",
  expectedDateLabel: "Valid until",
  expectedDateField: "expiryDate",
  showSubject: true,
  issuedStatus: "sent",
  // The supplier's own quotation number; ours is the quote number.
  referenceLabel: "Supplier quote no.",
};

export function PurchaseQuoteForm({
  businessId,
  quoteId,
  suppliers,
  ...props
}: {
  businessId: string;
  quoteId?: string;
  status?: PurchaseQuoteStatus;
  suppliers: TradeDocumentParty[];
  taxCodes: TradeDocumentTaxCode[];
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: PurchaseQuoteInput;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  state?: RevisionState;
  /** Accepted: only its reference, validity and wording. */
  wordsOnly?: boolean;
}) {
  // A saved quote without prices is a request; the tick makes a new one.
  const [request, setRequest] = useState(Boolean(quoteId) && props.initial.lines.every((line) => !Number(line.unitPrice)));
  return (
    <TradeDocumentForm
      {...props}
      config={CONFIG}
      schema={purchaseQuoteInputSchema}
      businessId={businessId}
      documentId={quoteId}
      parties={suppliers}
      withoutPrices={request}
      slots={{ afterParty: () => (props.wordsOnly ? null : <CheckboxField className="self-end pb-2" label="Request for prices" checked={request} onCheckedChange={(checked) => setRequest(checked === true)} />) }}
      onSave={(values, intent) => savePurchaseQuoteAction(businessId, quoteId ?? null, request ? withoutPrices({ ...values, reference: "" }) : values, intent)}
    />
  );
}
