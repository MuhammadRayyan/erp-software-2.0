import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { salesTaxCodesForEdit } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { SalesQuoteForm } from "@/modules/sales-quotes/quote-form";
import { getSalesQuote } from "@/modules/sales-quotes/quote-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { QuoteEditNotice } from "@/components/documents/quote-edit-notice";
import { lastEmailedAt } from "@/modules/email/email-service";
import { statusLabel } from "@/lib/status-label";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { formattedDescription } from "@/modules/documents/line-description";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function EditQuotePage({ params }: { params: Promise<{ businessId: string; quoteId: string }> }) {
  const { businessId, quoteId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesQuote(businessId, user.id, quoteId);
  if (!record) notFound();
  if (record.quote.documentStatus === "cancelled" || record.quote.documentStatus === "superseded" || record.quote.documentStatus === "rejected") {
    return (
      <div className="page-container">
        <PageHeader title={`${statusLabel(record.quote.documentStatus)} quote`} description={record.quote.documentStatus === "superseded" ? "This quote was replaced by a newer revision." : "Reopen this quote to change it."} />
        <Button asChild><Link href={`/b/${businessId}/sales/quotes/${quoteId}`}>Return to quote</Link></Button>
      </div>
    );
  }
  const wordsOnly = record.quote.documentStatus === "accepted";
  const customers = listCustomers(businessId, user.id, true);
  const taxCodes = salesTaxCodesForEdit(getActiveTaxCodes(businessId, user.id), record.lines.map((line) => line.taxCodeId));
  const projects = listProjectOptions(businessId, user.id, [record.quote.projectId ?? null, ...record.lines.map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_quote_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );
  const documentMinorUnit = currencySettings.currencies.find((entry) => entry.code === record.quote.currencyCode)?.minor_unit ?? 2;
  return <div className="page-container">
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Sales quotes", href: `/b/${businessId}/sales/quotes` },
        { label: record.quote.quoteNumber, href: `/b/${businessId}/sales/quotes/${quoteId}` },
        { label: "Edit" },
      ]}
    />
    <PageHeader title="Edit sales quote" />
    <QuoteEditNotice party="customer" accepted={wordsOnly} reopen={record.state.reopen !== null} emailedAt={record.quote.documentStatus === "draft" ? null : lastEmailedAt(businessId, user.id, "sales_quote", quoteId)} />
    <SalesQuoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-quote", quoteId)}
      businessId={businessId}
      quoteId={quoteId}
      wordsOnly={wordsOnly}
      status={record.quote.documentStatus as any}
      customers={customers.map(({ id, name, isActive, defaultCurrencyCode }) => ({ id, name, isActive, defaultCurrencyCode }))}
      taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
      projects={projects.map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id }))}
      items={items.map(({ id, sku, name, salesPriceMinor }) => ({ id, sku, name, salesPriceMinor }))}
      currency={access.business.currency}
      lineCustomFields={lineCustomFields}
      termsOptions={getTermsSectionOptions(businessId, user.id)}
      currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === record.quote.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
      rates={currencySettings.rates.map((entry) => ({ id: entry.id, currencyCode: entry.currency_code, rateDate: entry.rate_date, rateToBase: entry.rate_to_base, source: entry.source, sourceReference: entry.source_reference }))}
      initial={{
        version: recordVersion(businessId, user.id, "sales_quotes", quoteId),
        currencyCode: record.quote.currencyCode,
        exchangeRateToBase: record.quote.exchangeRateToBase,
        exchangeRateDate: record.quote.exchangeRateDate,
        exchangeRateSource: record.quote.exchangeRateSource as "Base" | "Manual" | "CBUAE",
        customerId: record.quote.customerId,
        projectId: record.quote.projectId ?? "",
        date: record.quote.quoteDate,
        expectedDate: record.quote.expiryDate ?? "",
        reference: record.quote.reference ?? "",
        amountsIncludeTax: record.quote.amountsIncludeTax ?? false,
        ...documentDiscountInputOf(record.quote),
        ...documentSectionsInputOf(record.quote),
        lines: record.lines.map((line: any) => ({ itemId: line.itemId ?? "", description: line.description, ...formattedDescription(line), quantity: quantityMicrosToInput(line.quantityMicros), unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit), discountType: line.discountType ?? "none", discountValue: line.discountValue ?? "0", taxCodeId: line.taxCodeId, projectId: line.projectId ?? "", customFields: line.customFields ?? {} })),
      }}
    />
  </div>;
}
