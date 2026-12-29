import { withMade } from "@/lib/way-back";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listCustomers } from "@/modules/customers/customer-service";
import { ProjectForm } from "@/modules/projects/project-form";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function NewProjectPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ made?: string; customerId?: string }> }) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user } = await requireModule(businessId, "projects");
  const customers = listCustomers(businessId, user.id);
  const customerId = customers.some((customer) => customer.id === query.customerId) ? query.customerId! : "";
  return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Projects", href: `/b/${businessId}/projects` }, { label: "New project" }]} /><PageHeader title="New project" /><ProjectForm businessId={businessId} customers={customers.map(({ id, name }) => ({ id, name }))} initial={{ code: "", name: "", customerId, status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" }} /></div>;
}
