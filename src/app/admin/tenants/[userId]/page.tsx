import { notFound, redirect } from "next/navigation";
import { requireSuperAdmin } from "@/core/auth/session";
import { getTenantDetails, listBusinessesWithStats } from "@/core/admin/tenant-service";
import { TenantDetailView } from "./tenant-detail-view";

export const metadata = { title: "Account | Platform admin" };

export default async function TenantDetailPage({ params }: { params: Promise<{ userId: string }> }) {
  await requireSuperAdmin();
  const { userId } = await params;
  const details = getTenantDetails(userId);
  if (!details) notFound();
  // Platform admins aren't accounts; they're managed on the admins page.
  if (details.user.isSuperAdmin) redirect("/admin/admins");

  const owned = new Map(details.businesses.map((b) => [b.id, b]));
  const businessRows = listBusinessesWithStats({ includeStorageBytes: false })
    .filter((b) => owned.has(b.id))
    .map((b) => ({ ...b, storageBytes: owned.get(b.id)!.storageBytes, storageFormatted: owned.get(b.id)!.storageFormatted }));

  return (
    <div className="page-container max-w-5xl space-y-5">
      <TenantDetailView details={details} businessRows={businessRows} />
    </div>
  );
}
