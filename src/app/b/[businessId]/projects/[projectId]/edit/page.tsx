import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { listCustomers } from "@/modules/customers/customer-service";
import { ProjectForm } from "@/modules/projects/project-form";
import { getProject, projectToInput } from "@/modules/projects/project-service";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function EditProjectPage({ params }: { params: Promise<{ businessId: string; projectId: string }> }) {
  const { businessId, projectId } = await params;
  const { user } = await requireModule(businessId, "projects");
  const project = getProject(businessId, user.id, projectId);
  if (!project) notFound();
  const customers = listCustomers(businessId, user.id);
  return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Projects", href: `/b/${businessId}/projects` }, { label: project.code, href: `/b/${businessId}/projects/${projectId}` }, { label: "Edit" }]} /><PageHeader title="Edit project" /><ProjectForm businessId={businessId} projectId={projectId} customers={customers.map(({ id, name }) => ({ id, name }))} initial={{ ...projectToInput(project), version: recordVersion(businessId, user.id, "projects", projectId) }} /></div>;
}
