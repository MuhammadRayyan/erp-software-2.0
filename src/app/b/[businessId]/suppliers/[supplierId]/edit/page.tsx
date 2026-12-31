import { partyCurrencies } from "@/modules/currency/currency";
import { getBusinessDb } from "@/core/db/business";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { SupplierForm } from "@/modules/suppliers/supplier-form";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { Breadcrumbs } from "@/components/breadcrumbs";

import { partyIdentityFormValues } from "@/modules/shared/party-identity";

export default async function EditSupplierPage({ params }: { params: Promise<{ businessId: string; supplierId: string }> }) { const { businessId, supplierId } = await params; const { user } = await requireModule(businessId, "purchases"); const supplier = getSupplier(businessId, user.id, supplierId); if (!supplier) notFound(); const customFields = listCustomFieldDefinitions(businessId, user.id, "supplier").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })); const customFieldValues = customFields.length ? getCustomFieldValuesForEntities(businessId, user.id, "supplier", [supplierId]).get(supplierId) ?? {} : {}; return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Suppliers", href: `/b/${businessId}/suppliers` }, { label: supplier.name, href: `/b/${businessId}/suppliers/${supplierId}` }, { label: "Edit" }]} /><PageHeader title="Edit supplier" /><SupplierForm eInvoicingActive={eInvoicingOn(businessId, user.id)} currencies={partyCurrencies(getBusinessDb(businessId, user.id).sqlite, supplier.defaultCurrencyCode)} paymentTerms={getPaymentTermRules(businessId, user.id, "purchases")} businessId={businessId} supplierId={supplierId} customFields={customFields} customFieldValues={customFieldValues} initial={{ version: recordVersion(businessId, user.id, "suppliers", supplierId), name: supplier.name, email: supplier.email ?? "", phone: supplier.phone ?? "", defaultCurrencyCode: supplier.defaultCurrencyCode, ...partyIdentityFormValues(supplier), notes: supplier.notes ?? "", paymentTermsId: supplier.paymentTermsId ?? "", paymentTermsDays: supplier.paymentTermsDays ?? 0, isActive: supplier.isActive }} /></div>; }
