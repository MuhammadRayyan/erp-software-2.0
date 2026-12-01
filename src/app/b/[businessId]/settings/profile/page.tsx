import { notFound } from "next/navigation";
import { SettingsShell } from "@/components/settings-shell";
import { requireUser } from "@/core/auth/session";
import { getBusinessForUser } from "@/core/businesses/business-service";
import { ProfileClient } from "./profile-client";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { SignatureEditorCard } from "@/modules/email/components/signature-editor-card";
import { getEmailSignatures } from "@/modules/email/email-signature-service";

export const metadata = {
  title: "My Profile & Security",
};

export default async function ProfilePage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessForUser(businessId, user.id);

  if (!access) {
    notFound();
  }

  return (
    <SettingsShell
      businessId={businessId}
      title="My Profile & Security"
      description="View account identity, update your display name, and manage your account password."
    >
      <ProfileClient
        user={{
          id: user.id,
          name: user.name,
          email: user.email,
        }}
        role={access.membership.role}
      />
      <SignatureEditorCard
        businessId={businessId}
        kind="personal"
        title="Your email signature"
        description={`Added under the emails you send from ${access.business.name}. Leave it empty to use the business signature.`}
        initialHtml={getEmailSignatures(businessId, user.id).personal}
        logoUrl={getBusinessProfile(businessId, user.id).logoUrl}
      />
    </SettingsShell>
  );
}
