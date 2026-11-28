import { requireModule } from "@/core/permissions/require-module";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { SupplierForm } from "@/modules/suppliers/supplier-form";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";

import { partyIdentityFormValues } from "@/modules/shared/party-identity";

export default async function NewSupplierPage({ params }: { params: Promise<{ businessId: string }> }) { const { businessId } = await params; const { user, access } = await requireModule(businessId, "purchases"); const settings = getCurrencySettings(businessId, user.id); const customFields = listCustomFieldDefinitions(businessId, user.id, "supplier").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })); return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Suppliers", href: `/b/${businessId}/suppliers` }, { label: "New Supplier" }]} /><div className="mb-7"><h1 className="page-title">New Supplier</h1><p className="page-description">Create a business-local supplier record.</p></div><SupplierForm businessId={businessId} currencies={settings.currencies.filter((currency) => currency.is_active).map((currency) => ({ code: currency.code, name: currency.name }))} customFields={customFields} initial={{ name: "", email: "", phone: "", ...partyIdentityFormValues({ countryCode: "AE" }), notes: "", paymentTermsDays: 0, isActive: true, defaultCurrencyCode: access.business.currency }} /></div>; }
