import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { madeOf } from "@/lib/way-back";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { getExpenseAccountOptions } from "@/modules/accounting/services/account-service";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { debitNoteLinesFromBill } from "@/modules/documents/engine/document-prefill";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { debitableSourceBill, listDebitableBillAmounts } from "@/modules/debit-notes/debit-note-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { DebitNoteForm } from "@/modules/debit-notes/debit-note-form";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";

export default async function NewDebitNotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ supplierId?: string; made?: string; invoiceId?: string; projectId?: string }>;
}) {
  const { businessId } = await params;
  const asked = await searchParams;
  const query = { ...asked, supplierId: asked.supplierId ?? madeOf(asked.made, "supplier") };
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "debit-note");

  const sourceInvoice = debitableSourceBill(businessId, user.id, query.invoiceId);
  // What the bill uses is shown by name, also when it was made inactive since.
  const usedLines = sourceInvoice?.lines ?? [];
  const suppliers = listAllSuppliers(businessId, user.id);
  const expenseAccounts = getExpenseAccountOptions(businessId, user.id, usedLines.map((line) => line.expenseAccountId));
  const taxCodes = getActiveTaxCodes(businessId, user.id, usedLines.map((line) => line.taxCodeId)).filter(
    (code) => code.vatCategory && ["purchases", "both"].includes(code.direction),
  );
  const settings = getAccountingSettings(businessId, user.id);
  const projects = listProjectOptions(businessId, user.id, [sourceInvoice?.invoice.projectId ?? null, ...usedLines.map((line) => line.projectId)]);
  const allInvoices = listPurchaseInvoices(businessId, user.id, { status: "document:posted" });
  // Paid bills can be debited too: the part above the open balance becomes supplier credit.
  const debitable = listDebitableBillAmounts(businessId, user.id);
  const eligibleInvoices = allInvoices
    .filter((inv) => inv.document_status === "posted")
    .map((inv) => ({ ...inv, balanceMinor: debitable.get(inv.id) ?? 0 }))
    .filter((inv) => inv.balanceMinor > 0);
  const currencySettings = getCurrencySettings(businessId, user.id);

  const selectedSupplierId =
    sourceInvoice?.invoice.supplierId ??
    (suppliers.some((s) => s.isActive && s.id === query.supplierId) ? query.supplierId! : "");

  const selectedProject =
    (sourceInvoice?.invoice.projectId ? projects.find((p) => p.id === sourceInvoice.invoice.projectId) : null) ??
    projects.find((p) => p.id === query.projectId);

  const documentCurrency =
    sourceInvoice?.invoice.currencyCode ??
    suppliers.find((s) => s.id === selectedSupplierId)?.defaultCurrencyCode ??
    access.business.currency;

  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  // The business's own (UAE) date, so a document started after 20:00 UTC is not dated yesterday.
  const today = getBusinessTodayIso();
  const taxDefaults = getTaxDefaults(businessId, user.id, "purchases", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today, suppliers.find((supplier) => supplier.id === selectedSupplierId));
  const defaultExpenseAccountId =
    (formDefaults.defaultExpenseAccountId ? expenseAccounts.find((a) => a.id === formDefaults.defaultExpenseAccountId)?.id : undefined) ??
    settings.defaultPurchaseExpenseAccountId;

  const lines = sourceInvoice?.lines.length
    ? debitNoteLinesFromBill(sourceInvoice.lines, sourceInvoice.invoice.currencyCode, documentMinorUnit, defaultExpenseAccountId ?? "", defaultTax)
    : [
        {
          description: "",
          quantity: "1",
          unitPrice: "0.00",
          discountType: "none" as const,
          discountValue: "0",
          expenseAccountId: defaultExpenseAccountId,
          taxCodeId: defaultTax,
          projectId: "",
        },
      ];

  const ready = suppliers.length && expenseAccounts.length && taxCodes.length;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Debit notes", href: `/b/${businessId}/purchases/debit-notes` },
          { label: "New debit note" },
        ]}
      />
      <PageHeader title="New debit note" />
      {ready ? (
        <DebitNoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "debit-note", null)} lineCustomFields={getLineCustomFieldsForForm(businessId, user.id, "debit_note_line").definitions} termsOptions={termsOptions}
          businessId={businessId}
          suppliers={suppliers.map(({ id, name, isActive, countryCode, trn }) => ({ id, name, isActive, countryCode, trn }))}
          taxDefaults={taxDefaults}
          invoices={eligibleInvoices.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.internal_number,
            supplierId: inv.supplier_id,
            balanceMinor: inv.balanceMinor,
            currencyCode: inv.currency_code,
            minorUnit: inv.currency_minor_unit ?? 2,
            exchangeRateToBase: String(inv.exchange_rate_to_base ?? "1"),
            exchangeRateDate: inv.exchange_rate_date ?? "",
            exchangeRateSource: inv.exchange_rate_source ?? "Base",
          }))}
          expenseAccounts={expenseAccounts.map(({ id, name }) => ({ id, name }))}
          taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
          projects={projects.map((p) => ({
            id: p.id,
            code: p.code,
            name: p.name,
            supplierId: null,
          }))}
          currency={access.business.currency} approvalLimit={approvalLimit(businessId, user.id, "purchase_invoice")}
          initial={{
            currencyCode: documentCurrency,
            exchangeRateToBase:
              sourceInvoice?.invoice.exchangeRateToBase ??
              (documentCurrency === access.business.currency ? "1" : ""),
            exchangeRateDate:
              sourceInvoice?.invoice.exchangeRateDate ??
              (documentCurrency === access.business.currency ? today : ""),
            exchangeRateSource:
              ((sourceInvoice?.invoice.exchangeRateSource as any) ??
              (documentCurrency === access.business.currency ? "Base" : "")),
            supplierId: selectedSupplierId,
            projectId: selectedProject?.id ?? "",
            purchaseInvoiceId: sourceInvoice?.invoice.id ?? "",
            amountsIncludeTax: sourceInvoice ? Boolean(sourceInvoice.invoice.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax),
            ...documentDiscountInputOf(sourceInvoice?.invoice),
            date: today,
            taxDate: "",
            reference:
              sourceInvoice?.invoice.supplierInvoiceNumber ||
              sourceInvoice?.invoice.internalNumber ||
              "",
            lines,
          }}
        />
      ) : (
        <div className="max-w-xl rounded-lg border border-border bg-surface-raised p-6">
          <Truck className="size-6 text-primary" />
          <h2 className="mt-4 text-base font-semibold">Debit note setup needs attention</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Add a supplier and ensure at least one active expense account and tax code exist.
          </p>
          <Button permission="create" asChild className="mt-5">
            <DetourLink back="resume" href={`/b/${businessId}/suppliers/new`}>New supplier</DetourLink>
          </Button>
        </div>
      )}
    </div>
  );
}
