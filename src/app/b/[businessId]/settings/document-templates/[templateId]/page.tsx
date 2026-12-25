import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { TemplateEditor } from "@/modules/document-templates/template-editor";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { getSampleData } from "@/modules/document-templates/sample-data";
import { sampleBankDetails } from "@/modules/document-templates/bank-details";
import { TemplateUsage } from "@/modules/document-templates/components/template-usage";
import { TemplateTitle } from "@/modules/document-templates/components/template-title";
import { getDocumentTemplate, TEMPLATE_DOCUMENT_TYPES } from "@/modules/document-templates/template-service";

export const metadata = { title: "Edit PDF template" };

export default async function EditDocumentTemplatePage({ params }: { params: Promise<{ businessId: string; templateId: string }> }) {
  const { businessId, templateId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const listHref = `/b/${businessId}/settings/document-templates`;

  const template = getDocumentTemplate(businessId, user.id, templateId);
  if (!template) notFound();
  // The built-in template, and other people's templates, are cloned, not edited.
  if (template.isBuiltin || !template.canChange) redirect(listHref);
  // Custom HTML is part of the advanced editor: while the platform admin has it off, an HTML template prints but is not edited.
  if (template.settings.templateType === "custom-html" && !access.features["pdf.advanced_editor"]) redirect(listHref);

  const allTypes = [...TEMPLATE_DOCUMENT_TYPES];
  const previewTypes = template.documentTypes.length ? template.documentTypes : allTypes;
  const profile = getBusinessProfile(businessId, user.id);
  const sampleData = Object.fromEntries(previewTypes.map((type) => [type, getSampleData(type, access.business.name, profile, access.business.currency, sampleBankDetails(businessId, user.id, type, profile.legalName || access.business.name), usesInventoryLocations(businessId, user.id))]));

  return (
    <SettingsShell businessId={businessId} title={template.name} titleSlot={<TemplateTitle businessId={businessId} templateId={template.id} name={template.name} />} maxWidth="max-w-7xl" backHref={listHref} backLabel="PDF templates">
      <TemplateEditor
        key={template.id}
        businessId={businessId}
        templateId={template.id}
        templateName={template.name}
        initialSettings={template.settings}
        storedVersion={template.storedVersion}
        allDocuments={template.documentTypes.length === 0}
        previewTypes={previewTypes}
        profileLogoUrl={profile.logoUrl}
        sampleData={sampleData}
        toolbarStart={<TemplateUsage businessId={businessId} templateId={template.id} documentTypes={allTypes} selected={template.documentTypes} />}
      />
    </SettingsShell>
  );
}
