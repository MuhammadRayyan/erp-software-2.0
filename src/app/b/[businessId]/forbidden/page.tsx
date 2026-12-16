import { PermissionDenied } from "@/components/permission-denied";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess, isExcludedByPlan } from "@/core/permissions/permissions";
import { getAccountFeatureDefinition, isAccountFeatureKey } from "@/core/permissions/account-features";

export default async function ForbiddenPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ module?: string; feature?: string }> }) {
  const { businessId } = await params;
  const { module, feature } = await searchParams;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  // A feature the platform admin switched off for the account (account-features.ts).
  const featureOff = isAccountFeatureKey(feature) && Boolean(access) && !access!.features[feature];
  return (
    <PermissionDenied
      module={module}
      planExcluded={featureOff || Boolean(access && isExcludedByPlan(module, access.allowedModules))}
      planFeature={featureOff ? getAccountFeatureDefinition(feature).label : undefined}
      returnHref={`/b/${businessId}/overview`}
      returnLabel="Return to overview"
    />
  );
}
