"use client";

import { NoteDocumentForm, type NoteDocumentFormConfig } from "@/components/documents/note-document-form";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { saveDebitNoteAction } from "./actions";
import { debitNoteInputSchema, type DebitNoteInput } from "./debit-note-input";
import type { DebitNoteStatus } from "./debit-note-service";

type Option = { id: string; name: string };
type AccountOption = { id: string; name: string };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type InvoiceOption = {
  id: string;
  invoiceNumber: string;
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
    field: "purchaseInvoiceId",
    label: "Apply to purchase bill",
    required: false,
    clearLabel: "Standalone (no bill)",
    placeholder: "Choose a posted bill…",
    searchPlaceholder: "Search purchase bill…",
    emptyText: "No posted open bills for supplier.",
    noPartyText: "Select a supplier first.",
    balanceWord: "debitable",
    maximumLabel: "Maximum debit",
    maximumInfo: "Any part the bill no longer owes (for example, already paid) becomes supplier credit you can apply or have refunded.",
  },
  dateLabel: "Debit note date",
  showTaxDate: true,
  referencePlacement: "header",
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
  projects,
  currency,
  approvalLimit,
  initial,
  termsOptions = [],
  formExtras,
  lineCustomFields,
}: {
  termsOptions?: TermsSectionOption[];
  formExtras?: DocumentFormExtras;
  lineCustomFields?: CustomFieldInputDefinition[];
  businessId: string;
  noteId?: string;
  documentStatus?: DebitNoteStatus;
  suppliers: Option[];
  invoices: InvoiceOption[];
  salesAccounts?: AccountOption[];
  expenseAccounts?: AccountOption[];
  taxCodes: TaxOption[];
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
      projects={projects}
      currency={currency}
      approvalLimit={approvalLimit}
      initial={initial}
      termsOptions={termsOptions}
      formExtras={formExtras}
      lineCustomFields={lineCustomFields}
      onSave={(values, intent) => saveDebitNoteAction(businessId, noteId ?? null, values, intent)}
    />
  );
}
