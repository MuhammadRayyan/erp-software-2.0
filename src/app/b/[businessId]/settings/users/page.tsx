import { redirect } from "next/navigation";
import { SettingsShell } from "@/components/settings-shell";
import { requireModule } from "@/core/permissions/require-module";
import { listAccountBusinessesForInvite, listBusinessUsers } from "@/core/permissions/membership-service";
import { isEmailConnected } from "@/modules/email/email-settings-service";
import { UsersList } from "@/modules/permissions/users-list";

export const metadata = { title: "Users" };

export default async function UsersPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  // Managing people is for administrators.
  if (access.membership.role !== "administrator") redirect(`/b/${businessId}/settings`);

  const rows = listBusinessUsers(businessId, user.id).map(
    ({ user: member, membership, invitationStatus, isOwner, standardCapabilities }) => ({
      membershipId: membership.id,
      userId: member.id,
      name: member.name,
      email: member.email,
      role: membership.role,
      capabilities: standardCapabilities,
      current: member.id === user.id,
      status: invitationStatus,
      isOwner: Boolean(isOwner),
    }),
  );

  return (
    <SettingsShell businessId={businessId} title="Users">
      <UsersList
        businessId={businessId}
        rows={rows}
        allowedModules={access.allowedModules}
        accountBusinesses={listAccountBusinessesForInvite(businessId, user.id)}
        emailConnected={isEmailConnected(businessId, user.id)}
      />
    </SettingsShell>
  );
}
