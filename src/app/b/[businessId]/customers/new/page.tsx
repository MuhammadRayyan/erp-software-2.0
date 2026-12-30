import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { PageHeader } from "@/components/page-header";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { requireModule } from "@/core/permissions/require-module";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { CustomerForm } from "@/modules/customers/customer-form";
import { Breadcrumbs } from "@/components/breadcrumbs";
export default async function NewCustomerPage({ params }: { params: Promise<{ businessId: string }> }) { const { businessId } = await params; const { user } = await requireModule(businessId, "sales"); const customFields = listCustomFieldDefinitions(businessId, user.id, "customer").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })); return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Customers", href: `/b/${businessId}/customers` }, { label: "New customer" }]} /><PageHeader title="New customer" /><CustomerForm paymentTerms={getPaymentTermRules(businessId, user.id, "sales")} eInvoicingActive={eInvoicingOn(businessId, user.id)} businessId={businessId} customFields={customFields} /></div>; }
