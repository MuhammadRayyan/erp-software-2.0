import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs } from "@/components/settings-tabs";
import { TemplateList } from "@/modules/document-templates/components/template-list";
import { TemplateDefaults } from "@/modules/document-templates/components/template-defaults";
import { getTemplateDefaults, listTemplates, TEMPLATE_DOCUMENT_TYPES } from "@/modules/document-templates/template-service";

export const metadata = { title: "PDF templates" };

export default async function DocumentTemplatesPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");

  const isAdministrator = access.membership.role === "administrator";
  const templates = listTemplates(businessId, user.id);
  const defaults = getTemplateDefaults(businessId, user.id);

  return (
    <SettingsShell businessId={businessId} title="PDF templates">
      <SettingsTabs
        ariaLabel="PDF templates"
        tabs={[
          { value: "templates", label: "Templates", content: <TemplateList businessId={businessId} templates={templates} /> },
          ...(isAdministrator ? [{
            value: "defaults",
            label: "Defaults",
            content: (
              <TemplateDefaults
                businessId={businessId}
                documentTypes={[...TEMPLATE_DOCUMENT_TYPES]}
                templates={templates.map(({ id, name, documentTypes }) => ({ id, name, documentTypes }))}
                defaults={defaults}
              />
            ),
          }] : []),
        ]}
      />
    </SettingsShell>
  );
}
