import { PermissionDenied } from "@/components/permission-denied";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess, isExcludedByPlan } from "@/core/permissions/permissions";

export default async function ForbiddenPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ module?: string }> }) {
  const { businessId } = await params;
  const { module } = await searchParams;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  return (
    <PermissionDenied
      module={module}
      planExcluded={Boolean(access && isExcludedByPlan(module, access.allowedModules))}
      returnHref={`/b/${businessId}/overview`}
      returnLabel="Return to overview"
    />
  );
}
