import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { listBusinessUsers } from "@/core/permissions/membership-service";
import { formatMoney } from "@/core/format";
import { APPROVAL_ENTITY_CONFIG, listApprovalRules, type ApprovalEntityType } from "@/modules/approvals/approval-policy";
import { MemberDetail } from "@/modules/permissions/member-detail";

export const metadata = { title: "User | Users & permissions" };

export default async function MemberPage({ params }: { params: Promise<{ businessId: string; membershipId: string }> }) {
  const { businessId, membershipId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  if (access.membership.role !== "administrator") notFound();

  const all = listBusinessUsers(businessId, user.id);
  const row = all.find((r) => r.membership.id === membershipId);
  if (!row) notFound();

  const currency = access.business.currency;
  const rules = listApprovalRules(businessId, user.id);
  const approvalTypes = (Object.keys(APPROVAL_ENTITY_CONFIG) as ApprovalEntityType[]).map((type) => {
    const cfg = APPROVAL_ENTITY_CONFIG[type];
    const rule = rules.find((r) => r.entityType === type);
    return {
      type,
      label: cfg.label,
      module: cfg.module,
      action: cfg.defaultAction,
      rule: rule?.isEnabled
        ? rule.thresholdMinor > 0
          ? `From ${formatMoney(rule.thresholdMinor, currency)}`
          : "Every amount"
        : "Off",
    };
  });

  return (
    <MemberDetail
      businessId={businessId}
      member={{
        membershipId: row.membership.id,
        userId: row.user.id,
        name: row.user.name,
        email: row.user.email,
        role: row.membership.role,
        status: row.invitationStatus,
        isOwner: Boolean(row.isOwner),
        current: row.user.id === user.id,
        capabilities: row.standardCapabilities,
        requiresApproval: row.standardRequiresApproval,
      }}
      allowedModules={access.allowedModules}
      copySources={all
        .filter((r) => r.membership.id !== membershipId && r.membership.role === "standard")
        .map((r) => ({ id: r.user.id, name: r.user.name, capabilities: r.standardCapabilities }))}
      approvalTypes={approvalTypes}
    />
  );
}
