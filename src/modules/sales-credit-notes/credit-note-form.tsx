"use client";

import { NoteDocumentForm, type NoteDocumentFormConfig } from "@/components/documents/note-document-form";
import { Held, holds } from "@/components/documents/held-fields";
import { SupplyEmirateField } from "@/components/documents/supply-emirate-field";
import { FormSelect } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { CREDIT_NOTE_REASON_CODES } from "@/modules/einvoicing/domain/codelists";
import { saveCreditNoteAction } from "./actions";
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

const EINVOICE_REASON_OPTIONS = [
  { value: "", label: "Not specified" },
  ...CREDIT_NOTE_REASON_CODES.map((reason) => ({ value: reason.code, label: `${reason.code} — ${reason.name}` })),
];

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
    maximumInfo: "Any part the invoice no longer owes (for example, already paid) becomes customer credit you can apply or refund.",
  },
  dateLabel: "Credit note date",
  showTaxDate: false,
  reference: { placement: "bottom", label: "Reference" },
  projectMatchesParty: (project, customerId) => {
    if (!customerId) return true;
    const cids = project.customerIds;
    if (cids && cids.length > 0) return cids.includes(customerId);
    return !project.customerId || project.customerId === customerId;
  },
  linesTitle: "Credited items",
  account: { field: "salesAccountId", ariaLabel: "sales account" },
};

export function CreditNoteForm({
  businessId,
  noteId,
  documentStatus = "draft",
  showSupplyEmirate = false,
  customers,
  invoices,
  salesAccounts,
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
  taxCodes: TaxOption[];
  taxDefaults?: TaxDefaults;
  projects: ProjectOption[];
  currency: string;
  approvalLimit: number | null;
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
      extraBottomFields={({ register, control, setValue }) => (
        <>
          {showSupplyEmirate && <Held when={holds(held, "lines")}><SupplyEmirateField control={control} /></Held>}
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reason"]} label="Reason" contentClassName={FIELD_WIDTH.lg}>
            <Input id="reason" aria-label="Reason" {...register("reason")} />
          </FormRevealField>
          <div className="space-y-1.5">
            <Label htmlFor="einvoiceReasonCode">
              Credit reason code <span className="font-normal text-muted-foreground">(for e-invoices)</span>
            </Label>
            <FormSelect control={control} name="einvoiceReasonCode" id="einvoiceReasonCode" ariaLabel="Credit reason code (for e-invoices)" options={EINVOICE_REASON_OPTIONS} />
          </div>
        </>
      )}
      onSave={(values, intent) => saveCreditNoteAction(businessId, noteId ?? null, values, intent)}
    />
  );
}
