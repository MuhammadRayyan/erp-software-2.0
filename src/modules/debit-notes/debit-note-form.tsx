"use client";

import { NoteDocumentForm, type NoteDocumentFormConfig } from "@/components/documents/note-document-form";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { saveDebitNoteAction } from "./actions";
import { SUPPLIER_NOTE_NUMBER, debitNoteInputSchema, type DebitNoteInput } from "./debit-note-input";
import type { DebitNoteStatus } from "./debit-note-service";

type Option = { id: string; name: string; isActive?: boolean; countryCode?: string | null; trn?: string | null };
type AccountOption = { id: string; name: string };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type InvoiceOption = {
  id: string;
  invoiceNumber: string;
  theirNumber?: string | null;
  supplierId: string;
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
  supplierId: string | null;
};

const CONFIG: NoteDocumentFormConfig = {
  basePath: "/purchases/debit-notes",
  headerTitle: "Debit note details",
  party: {
    field: "supplierId",
    label: "Supplier",
    placeholder: "Choose a supplier…",
    searchPlaceholder: "Search supplier…",
  },
  invoice: {
    side: "purchases",
    field: "purchaseInvoiceId",
    label: "Apply to purchase invoice",
    required: false,
    clearLabel: "Standalone (no invoice)",
    placeholder: "Choose a posted invoice…",
    searchPlaceholder: "Search purchase invoice…",
    emptyText: "No posted open purchase invoices for supplier.",
    noPartyText: "Select a supplier first.",
    balanceWord: "debitable",
    maximumLabel: "Maximum debit",
    maximumInfo: "Any part the purchase invoice no longer owes (for example, already paid) becomes supplier credit you can apply or have refunded.",
  },
  dateLabel: "Debit note date",
  showTaxDate: true,
  reference: { placement: "header", label: SUPPLIER_NOTE_NUMBER },
  projectMatchesParty: (project, supplierId) => !project.supplierId || project.supplierId === supplierId,
  linesTitle: "Debited items",
  account: { field: "expenseAccountId", columnLabel: "Expense account", ariaLabel: "expense account" },
};

export function DebitNoteForm({
  businessId,
  noteId,
  documentStatus = "draft",
  suppliers,
  invoices,
  salesAccounts,
  expenseAccounts,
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
  documentStatus?: DebitNoteStatus;
  suppliers: Option[];
  invoices: InvoiceOption[];
  salesAccounts?: AccountOption[];
  expenseAccounts?: AccountOption[];
  taxCodes: TaxOption[];
  taxDefaults?: TaxDefaults;
  projects: ProjectOption[];
  currency: string;
  approvalLimit: number | null;
  initial: DebitNoteInput;
}) {
  return (
    <NoteDocumentForm
      config={CONFIG}
      schema={debitNoteInputSchema}
      businessId={businessId}
      noteId={noteId}
      documentStatus={documentStatus}
      parties={suppliers}
      invoices={invoices.map(({ supplierId, ...invoice }) => ({ ...invoice, partyId: supplierId }))}
      accounts={expenseAccounts ?? salesAccounts ?? []}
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
      onSave={(values, intent) => saveDebitNoteAction(businessId, noteId ?? null, values, intent)}
    />
  );
}
