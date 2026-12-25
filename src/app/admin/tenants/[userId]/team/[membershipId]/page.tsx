import { notFound } from "next/navigation";
import { requireSuperAdmin } from "@/core/auth/session";
import { getTenantDetails } from "@/core/admin/tenant-service";
import { MemberDetail } from "@/modules/permissions/member-detail";
import { getMemberDetail } from "@/modules/permissions/member-detail-data";

export const metadata = { title: "Team member | Platform admin" };

/** A team member's permissions in one of the account's businesses, as its administrators edit them. */
export default async function AccountTeamMemberPage({ params }: { params: Promise<{ userId: string; membershipId: string }> }) {
  const admin = await requireSuperAdmin();
  const { userId, membershipId } = await params;
  const details = getTenantDetails(userId);
  const row = details?.subUsers.find((entry) => entry.membershipId === membershipId);
  if (!details || !row) notFound();
  const detail = getMemberDetail(row.businessId, admin.id, membershipId);
  if (!detail) notFound();
  return <MemberDetail {...detail} from={{ href: `/admin/tenants/${userId}?tab=team`, label: details.user.name, note: row.businessName }} />;
}
