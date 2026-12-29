import { PermissionDenied } from "@/components/permission-denied";
import { NoLongerAccess } from "@/components/no-longer-access";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess, isExcludedByPlan } from "@/core/permissions/permissions";
import { getAccountFeatureDefinition, isAccountFeatureKey } from "@/core/permissions/account-features";

export default async function ForbiddenPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ module?: string; feature?: string }> }) {
  const { businessId } = await params;
  const { module, feature } = await searchParams;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  // Suspended while the business was open (`requireModule`); on a new load the layout says it.
  if (!access) return <NoLongerAccess />;
  // A feature the platform admin switched off for the account (account-features.ts).
  const featureOff = isAccountFeatureKey(feature) && !access.features[feature];
  return (
    <PermissionDenied
      module={module}
      planExcluded={featureOff || isExcludedByPlan(module, access.allowedModules)}
      planFeature={featureOff ? getAccountFeatureDefinition(feature).label : undefined}
      returnHref={`/b/${businessId}`}
    />
  );
}
