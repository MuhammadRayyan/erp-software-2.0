import { requireModule } from "@/core/permissions/require-module";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { TemplateEditor } from "@/modules/document-templates/template-editor";
import {
  getTemplateSettings,
  getTemplateSource,
  listCustomizedTemplateTypes,
} from "@/modules/document-templates/template-service";
import { TemplateSelector } from "./template-selector";

export const metadata = { title: "PDF templates" };

export default async function DocumentTemplatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");

  if (access.membership.role !== "administrator") {
    return (
      <SettingsShell businessId={businessId} title="PDF templates" description="How your PDFs look." maxWidth="max-w-7xl">
        <Callout tone="info">Only administrators can change PDF designs.</Callout>
      </SettingsShell>
    );
  }

  const search = await searchParams;
  const documentType = typeof search.type === "string" ? search.type : "sales-invoice";
  const settings = getTemplateSettings(businessId, user.id, documentType);

  return (
    <SettingsShell
      businessId={businessId}
      title="PDF templates"
      description="Layout, colours, logo and wording of your PDFs. The Sales invoice design is shared by documents without their own."
      maxWidth="max-w-7xl"
    >
      <TemplateSelector
        businessId={businessId}
        currentType={documentType}
        customizedTypes={listCustomizedTemplateTypes(businessId, user.id)}
      />
      <TemplateEditor
        key={documentType}
        businessId={businessId}
        documentType={documentType}
        initialSettings={settings}
        source={getTemplateSource(businessId, user.id, documentType)}
        profileLogoUrl={getBusinessProfile(businessId, user.id).logoUrl}
      />
    </SettingsShell>
  );
}
