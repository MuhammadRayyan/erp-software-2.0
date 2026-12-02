import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { requireModule } from "@/core/permissions/require-module";
import { listBusinessUsers } from "@/core/permissions/membership-service";
import { listApprovalRules } from "@/modules/approvals/approval-policy";
import { UserAccessList } from "@/modules/permissions/user-access-list";
import { ApprovalRulesClient } from "../approvals/approval-rules-client";

export const metadata = { title: "Users & approvals" };

export default async function UsersPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const isAdmin = access.membership.role === "administrator";
  const tabs: SettingsTab[] = [];

  // Managing people is for administrators; everyone with settings access can see the approval rules.
  if (isAdmin) {
    const rows = listBusinessUsers(businessId, user.id).map(
      ({ user: member, membership, invitationStatus, isOwner, requiresApproval, modules, capabilities }) => ({
        membershipId: membership.id,
        userId: member.id,
        name: member.name,
        email: member.email,
        role: membership.role,
        requiresApproval,
        modules,
        capabilities,
        current: member.id === user.id,
        status: invitationStatus,
        isOwner: Boolean(isOwner),
      }),
    );
    tabs.push({ value: "users", label: "Users", content: <UserAccessList businessId={businessId} users={rows} /> });
  }

  tabs.push({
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
    <SettingsShell
      businessId={businessId}
      title="Users & approvals"
      description="Who can use this business, what they can do, and which documents need approval."
    >
      <SettingsTabs ariaLabel="Users and approvals sections" tabs={tabs} />
    </SettingsShell>
  );
}
