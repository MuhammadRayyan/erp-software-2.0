import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { MemberDetail } from "@/modules/permissions/member-detail";
import { getMemberDetail } from "@/modules/permissions/member-detail-data";

export const metadata = { title: "User | Users & permissions" };

export default async function MemberPage({ params }: { params: Promise<{ businessId: string; membershipId: string }> }) {
  const { businessId, membershipId } = await params;
  const { user } = await requireModule(businessId, "settings");
  const detail = getMemberDetail(businessId, user.id, membershipId);
  if (!detail) notFound();
  return <MemberDetail {...detail} />;
}
