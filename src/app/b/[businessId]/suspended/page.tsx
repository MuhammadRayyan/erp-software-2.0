import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { AlertTriangle, ArrowLeft, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess } from "@/core/permissions/permissions";

export const metadata = { title: "Business not available" };

export default async function SuspendedBusinessPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);

  const closed = access?.business.maintenanceReason;
  if (!access || (!closed && access.business.status !== "suspended")) {
    redirect(`/b/${businessId}/overview`);
  }

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-background p-4 sm:p-8">
      <div className="w-full max-w-lg rounded-xl border border-border bg-surface-raised p-8 text-center shadow-xl dark:shadow-none">
        <div className="mx-auto grid size-14 place-items-center rounded-full bg-warning/10 text-warning">
          <AlertTriangle className="size-7" />
        </div>

        <h1 className="page-title mt-5">{closed ? access.business.name : "Business suspended"}</h1>

        <p className="mt-3 text-sm text-muted-foreground">
          {closed ?? (
            <>
              Access to <span className="font-medium text-foreground">{access.business.name}</span> is paused by the platform
              administrator. Your data is kept safe. Contact your administrator to restore access.
            </>
          )}
        </p>

        <div className="mt-8 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
          <Button asChild variant="secondary" className="gap-2">
            <Link href="/businesses">
              <ArrowLeft className="size-4" /> My businesses
            </Link>
          </Button>

          {user.isSuperAdmin ? (
            <Button asChild variant="primary" className="gap-2">
              <Link href={closed ? `/admin/businesses/${businessId}/backups` : "/admin"}>
                <ShieldAlert className="size-4" /> {closed ? "Backups" : "Platform admin"}
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
