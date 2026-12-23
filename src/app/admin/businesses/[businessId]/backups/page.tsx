import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { requireSuperAdmin } from "@/core/auth/session";
import { listRestorePoints } from "@/core/businesses/restore-point-service";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { BackUpNowButton, RestorePoints } from "@/modules/backups/restore-points";

export const metadata = { title: "Backups | Platform admin" };

/** A business's backups, also while it is suspended or closed because its data file is damaged. */
export default async function AdminBusinessBackupsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const admin = await requireSuperAdmin();
  const { businessId } = await params;
  const access = getBusinessAccess(businessId, admin.id);
  if (!access) notFound();
  const closed = access.business.maintenanceReason;
  return (
    <div className="page-container max-w-5xl space-y-5">
      <Link href="/admin/businesses" className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
        <ChevronLeft className="size-3.5" /> Businesses
      </Link>
      <PageHeader title={`${access.business.name} backups`}><BackUpNowButton businessId={businessId} disabled={Boolean(closed)} /></PageHeader>
      {closed && <Callout tone="danger">{closed}</Callout>}
      <RestorePoints businessId={businessId} businessName={access.business.name} points={listRestorePoints(businessId, admin.id)} canChange />
    </div>
  );
}
