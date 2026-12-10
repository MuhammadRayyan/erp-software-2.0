import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { TemplateEditor } from "@/modules/document-templates/template-editor";
import { TemplateUsage } from "@/modules/document-templates/components/template-usage";
import { getDocumentTemplate, TEMPLATE_DOCUMENT_TYPES } from "@/modules/document-templates/template-service";

export const metadata = { title: "Edit PDF template" };

export default async function EditDocumentTemplatePage({ params }: { params: Promise<{ businessId: string; templateId: string }> }) {
  const { businessId, templateId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const listHref = `/b/${businessId}/settings/document-templates`;
  if (access.membership.role !== "administrator") redirect(listHref);

  const template = getDocumentTemplate(businessId, user.id, templateId);
  if (!template) notFound();
  // The built-in template is cloned, never edited.
  if (template.isBuiltin) redirect(listHref);

  const allTypes = [...TEMPLATE_DOCUMENT_TYPES];
  const previewTypes = template.documentTypes.length ? template.documentTypes : allTypes;

  return (
    <SettingsShell businessId={businessId} title={template.name} maxWidth="max-w-7xl" backHref={listHref} backLabel="PDF templates">
      <TemplateEditor
        key={template.id}
        businessId={businessId}
        templateId={template.id}
        templateName={template.name}
        initialSettings={template.settings}
        previewTypes={previewTypes}
        profileLogoUrl={getBusinessProfile(businessId, user.id).logoUrl}
        toolbarStart={<TemplateUsage businessId={businessId} templateId={template.id} documentTypes={allTypes} selected={template.documentTypes} />}
      />
    </SettingsShell>
  );
}
