import { partyCurrencies } from "@/modules/currency/currency";
import { getBusinessDb } from "@/core/db/business";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { SupplierForm } from "@/modules/suppliers/supplier-form";
import { Breadcrumbs } from "@/components/breadcrumbs";

import { partyIdentityFormValues } from "@/modules/shared/party-identity";

export default async function NewSupplierPage({ params }: { params: Promise<{ businessId: string }> }) { const { businessId } = await params; const { user } = await requireModule(businessId, "purchases"); const customFields = listCustomFieldDefinitions(businessId, user.id, "supplier").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })); return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Suppliers", href: `/b/${businessId}/suppliers` }, { label: "New supplier" }]} /><PageHeader title="New supplier" /><SupplierForm eInvoicingActive={eInvoicingOn(businessId, user.id)} currencies={partyCurrencies(getBusinessDb(businessId, user.id).sqlite)} paymentTerms={getPaymentTermRules(businessId, user.id, "purchases")} businessId={businessId} customFields={customFields} initial={{ name: "", email: "", phone: "", ...partyIdentityFormValues({ countryCode: "AE" }), notes: "", paymentTermsDays: 0, isActive: true }} /></div>; }
