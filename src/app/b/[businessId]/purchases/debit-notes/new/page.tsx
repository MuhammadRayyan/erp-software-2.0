import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import Link from "@/components/ui/link";
import { Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { getExpenseAccountOptions } from "@/modules/accounting/services/account-service";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getPurchaseInvoice, listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { getDebitableBillAmount } from "@/modules/debit-notes/debit-note-service";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { DebitNoteForm } from "@/modules/debit-notes/debit-note-form";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";

export default async function NewDebitNotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ supplierId?: string; invoiceId?: string; projectId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "debit-note");

  const sourceInvoice = query.invoiceId ? getPurchaseInvoice(businessId, user.id, query.invoiceId) : null;
  const suppliers = listActiveSuppliers(businessId, user.id);
  const expenseAccounts = getExpenseAccountOptions(businessId, user.id);
  const taxCodes = getActiveTaxCodes(businessId, user.id).filter(
    (code) => code.vatCategory && ["purchases", "both"].includes(code.direction),
  );
  const settings = getAccountingSettings(businessId, user.id);
  const projects = listProjectOptions(businessId, user.id);
  const allInvoices = listPurchaseInvoices(businessId, user.id);
  // Paid bills can be debited too: the part above the open balance becomes supplier credit.
  const eligibleInvoices = allInvoices
    .filter((inv) => inv.document_status === "posted")
    .map((inv) => ({ ...inv, balanceMinor: getDebitableBillAmount(businessId, user.id, inv.id) }))
    .filter((inv) => inv.balanceMinor > 0);
  const currencySettings = getCurrencySettings(businessId, user.id);

  const selectedSupplierId =
    sourceInvoice?.invoice.supplierId ??
    (suppliers.some((s) => s.id === query.supplierId) ? query.supplierId! : "");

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
  const today = new Date(`${getBusinessTodayIso()}T00:00:00Z`);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  const defaultTaxCode =
    (formDefaults.defaultTaxCodeId ? taxCodes.find((tc) => tc.id === formDefaults.defaultTaxCodeId) : undefined) ??
    taxCodes.find((tc) => tc.vatCategory === "standard" && tc.rateBasisPoints === 500) ??
    taxCodes[0];
  const defaultExpenseAccountId =
    (formDefaults.defaultExpenseAccountId ? expenseAccounts.find((a) => a.id === formDefaults.defaultExpenseAccountId)?.id : undefined) ??
    settings.defaultPurchaseExpenseAccountId;

  const lines = sourceInvoice?.lines.length
    ? sourceInvoice.lines.map((line) => ({
        description: line.description,
        quantity: quantityMicrosToInput(line.quantityMicros),
        unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
        discountType: "none" as const,
        discountValue: "0",
        expenseAccountId: line.expenseAccountId ?? defaultExpenseAccountId,
        taxCodeId: line.taxCodeId ?? defaultTaxCode?.id ?? "",
        projectId: line.projectId ?? "",
      }))
    : [
        {
          description: "",
          quantity: "1",
          unitPrice: "0.00",
          discountType: "none" as const,
          discountValue: "0",
          expenseAccountId: defaultExpenseAccountId,
          taxCodeId: defaultTaxCode?.id ?? "",
          projectId: "",
        },
      ];

  const ready = suppliers.length && expenseAccounts.length && taxCodes.length;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Debit Notes", href: `/b/${businessId}/purchases/debit-notes` },
          { label: "New Debit Note" },
        ]}
      />
      <div className="mb-7">
        <h1 className="page-title">New Debit Note</h1>
      </div>
      {ready ? (
        <DebitNoteForm termsOptions={termsOptions}
          businessId={businessId}
          suppliers={suppliers.map(({ id, name }) => ({ id, name }))}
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
          currency={access.business.currency}
          initial={{
            currencyCode: documentCurrency,
            exchangeRateToBase:
              sourceInvoice?.invoice.exchangeRateToBase ??
              (documentCurrency === access.business.currency ? "1" : ""),
            exchangeRateDate:
              sourceInvoice?.invoice.exchangeRateDate ??
              (documentCurrency === access.business.currency ? iso(today) : ""),
            exchangeRateSource:
              ((sourceInvoice?.invoice.exchangeRateSource as any) ??
              (documentCurrency === access.business.currency ? "Base" : "")),
            supplierId: selectedSupplierId,
            projectId: selectedProject?.id ?? "",
            purchaseInvoiceId: query.invoiceId ?? "",
            amountsIncludeTax: sourceInvoice ? Boolean(sourceInvoice.invoice.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax),
            ...documentDiscountInputOf(sourceInvoice?.invoice),
            date: iso(today),
            taxDate: iso(today),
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
          <h2 className="mt-4 text-base font-semibold">Debit Note setup needs attention</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Add a supplier and ensure at least one active expense account and tax code exist.
          </p>
          <Button permission="create" asChild className="mt-5">
            <Link href={`/b/${businessId}/suppliers/new`}>New Supplier</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
