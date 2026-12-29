import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { eInvoicingActive, getEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { notFound } from "next/navigation";
import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { requireModule } from "@/core/permissions/require-module";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { CustomerForm } from "@/modules/customers/customer-form";
import { getCustomer } from "@/modules/customers/customer-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { partyIdentityFormValues } from "@/modules/shared/party-identity";

export default async function EditCustomerPage({ params, searchParams }: { params: Promise<{ businessId: string; customerId: string }>; searchParams: Promise<{ section?: string }> }) { const { businessId, customerId } = await params; const { section } = await searchParams; const { user } = await requireModule(businessId, "sales"); const customer = getCustomer(businessId, user.id, customerId); if (!customer) notFound(); const baseMinorUnit = getBaseCurrency(getBusinessDb(businessId, user.id).sqlite).minor_unit; const customFields = listCustomFieldDefinitions(businessId, user.id, "customer").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })); const customFieldValues = customFields.length ? getCustomFieldValuesForEntities(businessId, user.id, "customer", [customerId]).get(customerId) ?? {} : {}; return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Customers", href: `/b/${businessId}/customers` }, { label: customer.name, href: `/b/${businessId}/customers/${customerId}` }, { label: "Edit" }]} /><PageHeader title="Edit customer" /><CustomerForm paymentTerms={getPaymentTermRules(businessId, user.id, "sales")} openEInvoicing={section === "einvoicing"} eInvoicingActive={eInvoicingActive(getEInvoiceSettings(businessId, user.id))} businessId={businessId} customerId={customerId} customFields={customFields} customFieldValues={customFieldValues} initial={{ version: recordVersion(businessId, user.id, "customers", customerId), name: customer.name, email: customer.email ?? "", phone: customer.phone ?? "", ...partyIdentityFormValues(customer), tin: customer.tin ?? "", einvoiceDelivery: customer.einvoiceDelivery, buyerReference: customer.buyerReference ?? "", einvoicePartyKind: customer.einvoicePartyKind, einvoiceSameTaxGroup: customer.einvoiceSameTaxGroup, deliveryAddress: customer.deliveryAddress ?? "", paymentTermsId: customer.paymentTermsId ?? "", paymentTermsDays: customer.paymentTermsDays ?? 0, creditLimit: customer.creditLimitMinor != null ? minorToCurrencyInput(customer.creditLimitMinor, baseMinorUnit) : "", isActive: customer.isActive }} /></div>; }
