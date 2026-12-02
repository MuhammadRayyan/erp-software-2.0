import Link from "@/components/ui/link";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { EmailStylePicker } from "@/modules/email/components/email-style-picker";
import { SignatureEditorCard } from "@/modules/email/components/signature-editor-card";
import { getEmailSignatures, getEmailStyle } from "@/modules/email/email-signature-service";
import { getGlobalEmailConfigStatus } from "@/modules/email/email-driver";
import { getEmailSettings, sanitizeEmailSettingsForClient } from "@/modules/email/email-settings-service";
import { listEmailTemplates } from "@/modules/email/email-template-service";
import { EmailTemplateManager } from "@/modules/email/components/email-template-manager";
import { EmailSettingsClient, type EmailFallback } from "./email-settings-client";

export const metadata = {
  title: "Email",
};

export default async function EmailSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const isAdmin = access.membership.role === "administrator";

  const tabs: SettingsTab[] = [];

  if (isAdmin) {
    const settings = sanitizeEmailSettingsForClient(getEmailSettings(businessId, user.id));
    const platform = getGlobalEmailConfigStatus();
    const fallback: EmailFallback =
      platform.driverName === "smtp"
        ? { kind: "platform", fromEmail: platform.fromEmail }
        : platform.driverName === "log"
          ? { kind: "simulated" }
          : { kind: "none" };
    tabs.push({
      value: "connection",
      label: "Connection",
      content: (
        <EmailSettingsClient
          businessId={businessId}
          businessName={access.business.name}
          userEmail={user.email}
          initialSettings={settings}
          fallback={fallback}
        />
      ),
    });
  }

  const signatures = getEmailSignatures(businessId, user.id);
  const canEditSettings = hasActionPermission(businessId, user.id, "settings", "edit");
  tabs.push({
    value: "signature",
    label: "Style & signature",
    content: (
      <div className="space-y-5">
        <EmailStylePicker
          businessId={businessId}
          initialStyle={getEmailStyle(businessId, user.id)}
          readOnly={!canEditSettings}
        />
        <SignatureEditorCard
          businessId={businessId}
          kind="business"
          title="Business signature"
          description="Added under every new email. Team members can set their own signature in My Profile, which is used instead."
          initialHtml={signatures.business}
          logoUrl={getBusinessProfile(businessId, user.id).logoUrl}
          readOnly={!canEditSettings}
          footer={
            <>
              {signatures.personal ? "You use your own signature. " : null}
              <Link href={`/b/${businessId}/settings/profile`} className="font-medium text-primary hover:underline">
                {signatures.personal ? "Edit your signature" : "Set your own signature"}
              </Link>
            </>
          }
        />
      </div>
    ),
  });

  tabs.push({
    value: "templates",
    label: "Templates",
    content: (
      <div className="space-y-4">
        {!isAdmin ? (
          <Callout tone="info">
            Only administrators can change the email connection. You can edit the message templates.
          </Callout>
        ) : null}
        <EmailTemplateManager
          businessId={businessId}
          initialTemplates={listEmailTemplates(businessId)}
          currency={access.business.currency}
          businessName={access.business.name}
        />
      </div>
    ),
  });

  return (
    <SettingsShell
      businessId={businessId}
      title="Email"
      description="Connect your business mailbox and choose what customers receive."
    >
      <SettingsTabs tabs={tabs} ariaLabel="Email settings" />
    </SettingsShell>
  );
}
