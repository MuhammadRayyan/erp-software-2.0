import { redirect } from "next/navigation";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { requireModule } from "@/core/permissions/require-module";
import { listAccountBusinessesForInvite, listBusinessUsers } from "@/core/permissions/membership-service";
import { listApprovalRules } from "@/modules/approvals/approval-policy";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { isEmailConnected } from "@/modules/email/email-settings-service";
import { UsersList } from "@/modules/permissions/users-list";
import { ApprovalRulesClient } from "../approvals/approval-rules-client";

export const metadata = { title: "Users & permissions" };

export default async function UsersPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const isAdmin = access.membership.role === "administrator";
  const tabs: SettingsTab[] = [];

  // Without the approval rules there is nothing here for anyone else.
  if (!isAdmin && !approvalsEnabled()) redirect(`/b/${businessId}/settings`);

  // Managing people is for administrators; everyone with settings access can see the approval rules.
  if (isAdmin) {
    const rows = listBusinessUsers(businessId, user.id).map(
      ({ user: member, membership, invitationStatus, isOwner, requiresApproval, standardCapabilities }) => ({
        membershipId: membership.id,
        userId: member.id,
        name: member.name,
        email: member.email,
        role: membership.role,
        requiresApproval,
        capabilities: standardCapabilities,
        current: member.id === user.id,
        status: invitationStatus,
        isOwner: Boolean(isOwner),
      }),
    );
    tabs.push({
      value: "users",
      label: "Users",
      content: (
        <UsersList
          businessId={businessId}
          rows={rows}
          allowedModules={access.allowedModules}
          accountBusinesses={listAccountBusinessesForInvite(businessId, user.id)}
          emailConnected={isEmailConnected(businessId, user.id)}
        />
      ),
    });
  }

  if (approvalsEnabled()) tabs.push({
    value: "approvals",
    label: "Approval rules",
    content: (
      <ApprovalRulesClient
        businessId={businessId}
        currency={access.business.currency}
        isAdmin={isAdmin}
        initialRules={listApprovalRules(businessId, user.id)}
      />
    ),
  });

  return (
    <SettingsShell businessId={businessId} title="Users & permissions">
      <SettingsTabs ariaLabel="Users and permissions sections" tabs={tabs} />
    </SettingsShell>
  );
}
