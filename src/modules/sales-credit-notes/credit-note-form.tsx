"use client";

import { NoteDocumentForm, type NoteDocumentFormConfig } from "@/components/documents/note-document-form";
import { Held, holds } from "@/components/documents/held-fields";
import { SupplyEmirateField } from "@/components/documents/supply-emirate-field";
import { FormSelect } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps } from "@/lib/form-errors";
import { EInvoiceDraftHint } from "@/modules/einvoicing/ui/draft-hint";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { saveCreditNoteAction } from "./actions";
import { CREDIT_REASON_OPTIONS } from "./credit-reasons";
import { creditNoteInputSchema, type CreditNoteInput } from "./credit-note-input";
import type { CreditNoteStatus } from "./credit-note-service";

type Option = { id: string; name: string };
type AccountOption = { id: string; name: string };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type InvoiceOption = {
  id: string;
  invoiceNumber: string;
  customerId: string;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
};
type ProjectOption = {
  id: string;
  code: string;
  name: string;
  customerId: string | null;
};

const CONFIG: NoteDocumentFormConfig = {
  basePath: "/sales/credit-notes",
  headerTitle: "Credit details",
  party: {
    field: "customerId",
    label: "Customer",
    placeholder: "Choose a customer…",
    searchPlaceholder: "Search customer…",
  },
  invoice: {
    side: "sales",
    field: "sourceInvoiceId",
    label: "Apply to invoice",
    required: true,
    placeholder: "Choose a posted invoice…",
    searchPlaceholder: "Search invoice number…",
    emptyText: "No creditable posted invoices for customer.",
    noPartyText: "Select a customer first.",
    balanceWord: "creditable",
    maximumLabel: "Maximum credit",
    maximumInfo: "What the invoice no longer owes, because it was paid, stays unused: put it on another invoice or pay it back.",
  },
  dateLabel: "Credit note date",
  showTaxDate: false,
  reference: { placement: "bottom", label: "Reference" },
  customerProjectsFirst: true,
  linesTitle: "Credited items",
  account: { field: "salesAccountId", ariaLabel: "sales account" },
};

export function CreditNoteForm({
  businessId,
  noteId,
  documentStatus = "draft",
  eInvoicingActive = false,
  showSupplyEmirate = false,
  customers,
  invoices,
  salesAccounts,
  defaultSalesAccountId,
  taxCodes,
  taxDefaults,
  projects,
  currency,
  approvalLimit,
  initial,
  held,
  termsOptions = [],
  formExtras,
  lineCustomFields,
}: {
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  lineCustomFields?: CustomFieldInputDefinition[];
  held?: EditLock["held"];
  businessId: string;
  noteId?: string;
  documentStatus?: CreditNoteStatus;
  showSupplyEmirate?: boolean;
  customers: Option[];
  invoices: InvoiceOption[];
  salesAccounts: AccountOption[];
  defaultSalesAccountId: string;
  taxCodes: TaxOption[];
  taxDefaults?: TaxDefaults;
  projects: ProjectOption[];
  currency: string;
  approvalLimit: number | null;
  /** E-invoicing is on and this person may see it: the form says what the e-invoice lacks. */
  eInvoicingActive?: boolean;
  initial: CreditNoteInput;
}) {
  return (
    <NoteDocumentForm
      config={CONFIG}
      schema={creditNoteInputSchema}
      businessId={businessId}
      noteId={noteId}
      documentStatus={documentStatus}
      parties={customers}
      invoices={invoices.map(({ customerId, ...invoice }) => ({ ...invoice, partyId: customerId }))}
      accounts={salesAccounts}
      defaultSalesAccountId={defaultSalesAccountId}
      taxCodes={taxCodes}
      taxDefaults={taxDefaults}
      projects={projects}
      currency={currency}
      approvalLimit={approvalLimit}
      initial={initial}
      held={held}
      termsOptions={termsOptions}
      formExtras={formExtras}
      lineCustomFields={lineCustomFields}
      extraHeaderFields={({ register, control, errors }) => (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="einvoiceReasonCode" required>Reason</Label>
            <FormSelect control={control} name="einvoiceReasonCode" id="einvoiceReasonCode" ariaLabel="Reason" options={CREDIT_REASON_OPTIONS} {...fieldErrorProps("einvoiceReasonCode", errors.einvoiceReasonCode)} />
            <FieldError name="einvoiceReasonCode" message={errors.einvoiceReasonCode?.message as string | undefined} />
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="reason">Reason in detail</Label>
            <Input id="reason" {...register("reason")} />
          </div>
          <EInvoiceDraftHint businessId={businessId} control={control} active={eInvoicingActive} kind="credit_note" className="md:col-span-3" />
        </>
      )}
      extraBottomFields={({ control }) => showSupplyEmirate && <Held when={holds(held, "lines")}><SupplyEmirateField control={control} /></Held>}
      onSave={(values, intent) => saveCreditNoteAction(businessId, noteId ?? null, values, intent)}
    />
  );
}
