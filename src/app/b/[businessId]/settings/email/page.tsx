import Link from "@/components/ui/link";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { redirect } from "next/navigation";
import { pageSearch } from "@/lib/open-saved";
import { wayBackOf } from "@/lib/way-back";
import { wayBackLabel } from "@/modules/shared/page-title";
import { Mail } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { requireAnyModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { EmailStylePicker } from "@/modules/email/components/email-style-picker";
import { SignatureEditorCard } from "@/modules/email/components/signature-editor-card";
import { getEmailSignatures, getEmailStyle } from "@/modules/email/email-signature-service";
import { getGlobalEmailConfigStatus } from "@/modules/email/email-driver";
import { getEmailSettings, sanitizeEmailSettingsForClient } from "@/modules/email/email-settings-service";
import { listEmailTemplates } from "@/modules/email/email-template-service";
import { EmailTemplateManager } from "@/modules/email/components/email-template-manager";
import { listSentEmails } from "@/modules/email/email-service";
import { SentEmailTable, type SentEmailRow } from "@/modules/email/sent-email-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { EmailSettingsClient, type EmailFallback } from "./email-settings-client";

export const metadata = {
  title: "Email",
};

export default async function EmailSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  // Settings users manage the connection, style and templates (while emailing is on for the
  // account); anyone in sales or purchases reads Sent emails, which stays even when it is off.
  const { user, access } = await requireAnyModule(businessId, ["settings", "sales", "purchases"]);
  const isAdmin = access.membership.role === "administrator";
  const emailOn = access.features["email.send_documents"];
  const managesEmail = emailOn && hasActionPermission(businessId, user.id, "settings", "view");
  const seesSentEmails = hasActionPermission(businessId, user.id, "sales", "view") || hasActionPermission(businessId, user.id, "purchases", "view");
  if (!managesEmail && !seesSentEmails) {
    redirect(emailOn ? `/b/${businessId}/forbidden?module=settings` : `/b/${businessId}/forbidden?feature=email.send_documents`);
  }

  const tabs: SettingsTab[] = [];

  if (managesEmail && isAdmin) {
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
          businessEmail={getBusinessProfile(businessId, user.id).email ?? ""}
          userEmail={user.email}
          initialSettings={settings}
          fallback={fallback}
        />
      ),
    });
  }

  if (managesEmail) {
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
            description="Added under every new email. A team member’s own signature, if set, is used instead."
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
            initialTemplates={listEmailTemplates(businessId, user.id)}
            currency={access.business.currency}
            businessName={access.business.name}
          />
        </div>
      ),
    });
  }

  if (seesSentEmails) {
    const emails = listSentEmails(businessId, user.id) as unknown as SentEmailRow[];
    tabs.push({
      value: "sent-emails",
      label: "Sent emails",
      content: emails.length ? (
        <SentEmailTable
          businessId={businessId}
          emails={emails}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["sent-emails"]}
        />
      ) : (
        <EmptyState
          icon={<Mail className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No sent emails yet"
        />
      ),
    });
  }

  // Opened from a document whose email wanted a connection: the way back there.
  const back = wayBackOf(await pageSearch(), businessId);
  return (
    <SettingsShell
      businessId={businessId}
      title="Email"
      backHref={back?.href}
      backLabel={back ? await wayBackLabel(businessId, back.href) : undefined}
    >
      <SettingsTabs tabs={tabs} ariaLabel="Email settings" />
    </SettingsShell>
  );
}
