import { notFound, redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import Link from "@/components/ui/link";
import { AlertTriangle, ArrowLeft, Eye, Lock } from "lucide-react";
import { accountBannerText, accountReadOnlyMessage } from "@/core/admin/plans";
import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";
import { cn } from "@/lib/cn";
import { AppShell } from "@/components/app-shell/app-shell";
import { requireUser } from "@/core/auth/session";
import { touchBusiness } from "@/core/businesses/business-service";
import { recordSuperAdminBusinessVisit } from "@/core/admin/tenant-service";
import { clientIpFromHeaders } from "@/core/auth/client-ip";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { PermissionsProvider } from "@/components/permissions-provider";
import { PermissionDenied } from "@/components/permission-denied";
import { OptionalFieldsProvider } from "@/components/ui/reveal-field";
import { getOptionalFieldsAsTickBoxes } from "@/modules/form-defaults/optional-fields-service";
import { getUnreadNotificationCount } from "@/modules/notifications/notification-service";
import { getPendingApprovalCount } from "@/modules/approvals/approval-service";
import { getHiddenNavPaths } from "@/modules/preferences/nav-customization-service";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) notFound();

  const headersList = await headers();
  const pathname = headersList.get("x-pathname") || "";
  const isSuspendedRoute = pathname.includes(`/b/${businessId}/suspended`);
  const isSuper = Boolean(user.isSuperAdmin);
  const isSuspended = access.business.status === "suspended";

  if (isSuspended && !isSuper) {
    if (!isSuspendedRoute) {
      redirect(`/b/${businessId}/suspended`);
    }
    return (
      <div className="min-h-dvh bg-background">
        {children}
      </div>
    );
  }

  if (!isSuspended && isSuspendedRoute) {
    redirect(`/b/${businessId}/overview`);
  }

  const requirement = moduleForBusinessPath(pathname);
  
  if (requirement && !access.modules.includes(requirement.module)) {
    redirect(`/b/${businessId}/forbidden?module=${requirement.module}`);
  }

  const routeAction = pathname.split("/").includes("edit") ? "edit" : pathname.split("/").includes("new") ? "create" : null;
  const isTransferNew = /\/transfers\/new(?:\/|$)/.test(pathname);
  const isSettlementNew = /\/(receipts|payments)\/new(?:\/|$)/.test(pathname);
  const canSubmitSettlementForApproval = isSettlementNew && access.requiresApproval;
  const canOpenForm = !requirement || !routeAction || (
    hasActionPermission(businessId, user.id, requirement.module, requirement.module === "settings" ? "edit" : routeAction)
    && (!isTransferNew || hasActionPermission(businessId, user.id, requirement.module, "post"))
    && (!isSettlementNew || canSubmitSettlementForApproval || hasActionPermission(businessId, user.id, requirement.module, "post"))
  );

  // touchBusiness has its own in-memory throttle to prevent DB thrashing
  touchBusiness(businessId, user.id);
  // Platform admin opening someone else's business (not as a member): show a bar and log the visit.
  const viewingAsAdmin = isSuper && !access.isOwner && access.membership.id.startsWith("super-admin-");
  if (viewingAsAdmin) {
    // Recorded in the audit trail and in this business's activity log (once per 30 minutes).
    recordSuperAdminBusinessVisit(businessId, access.business.name, { id: user.id, email: user.email }, { ip: clientIpFromHeaders(headersList) });
  }
  const owner = viewingAsAdmin && access.business.ownerUserId
    ? getSystemDb().select({ id: users.id, name: users.name }).from(users).where(eq(users.id, access.business.ownerUserId)).get()
    : undefined;
  const adminView = viewingAsAdmin || (isSuspended && isSuper)
    ? { ownerId: owner?.id ?? access.business.ownerUserId ?? null, ownerName: owner?.name ?? null }
    : null;

  // Trial or read-only account: one slim line under the header (the platform admin sees it too).
  const accountBanner = isSuspended ? null : accountBannerText(access.account);

  const unreadNotificationsCount = getUnreadNotificationCount(businessId, user.id);
  const pendingApprovalsCount = getPendingApprovalCount(businessId, user.id);
  const hiddenNavPaths = getHiddenNavPaths(businessId, user.id);
  const cookieStore = await cookies();
  const initialSidebarCollapsed = cookieStore.get("ui-sidebar-collapsed")?.value === "1";

  return (
    <AppShell
      business={{ id: access.business.id, name: access.business.name }}
      initialSidebarCollapsed={initialSidebarCollapsed}
      modules={access.modules}
      features={access.features}
      capabilities={access.capabilities}
      hiddenNavPaths={hiddenNavPaths}
      user={{
        name: user.name,
        email: user.email,
        isSuperAdmin: isSuper,
        isAdministrator: access.membership.role === "administrator",
        requiresApproval: access.requiresApproval,
      }}
      unreadNotificationsCount={unreadNotificationsCount}
      pendingApprovalsCount={pendingApprovalsCount}
    >
      {adminView && (
        <div
          className={cn(
            "sticky top-14 z-30 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs",
            isSuspended ? "border-warning/30 bg-warning/10 text-warning" : "border-info/25 bg-info/8 text-foreground",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {isSuspended ? <AlertTriangle className="size-4 shrink-0" /> : <Eye className="size-4 shrink-0 text-info" />}
            <span className="truncate">
              {isSuspended
                ? access.ownerSuspended
                  ? "This account is suspended. Its team can't open this business."
                  : "This business is suspended. Its team can't open it."
                : (
                  <>
                    Viewing as platform admin{adminView.ownerName ? <> · Owner <strong className="font-medium">{adminView.ownerName}</strong></> : null}
                  </>
                )}
            </span>
          </div>
          <Link
            href={adminView.ownerId ? `/admin/tenants/${adminView.ownerId}?tab=businesses` : "/admin"}
            className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-medium underline-offset-2 hover:underline"
          >
            <ArrowLeft className="size-3.5" /> Back to admin
          </Link>
        </div>
      )}
      {accountBanner && (
        <div
          role="status"
          className={cn(
            "flex items-center gap-2 border-b px-4 py-1.5 text-xs",
            access.account.readOnly ? "border-warning/30 bg-warning/10 text-warning" : "border-info/25 bg-info/8 text-foreground",
          )}
        >
          {access.account.readOnly && <Lock className="size-3.5 shrink-0" />}
          <span className="truncate">{accountBanner}</span>
        </div>
      )}
      <PermissionsProvider
        capabilities={access.capabilities}
        isAdministrator={access.membership.role === "administrator"}
        isSuperAdmin={isSuper}
        requiresApproval={access.requiresApproval}
        readOnly={access.readOnly}
        features={access.features}
      >
        <OptionalFieldsProvider asTickBoxes={getOptionalFieldsAsTickBoxes(businessId, user.id)}>
        {canOpenForm ? children : (
          <PermissionDenied
            module={requirement?.module}
            action={routeAction ?? undefined}
            returnHref={`/b/${businessId}/overview`}
            returnLabel="Return to overview"
            readOnlyMessage={access.readOnly ? accountReadOnlyMessage(access.account) : undefined}
          />
        )}
        </OptionalFieldsProvider>
      </PermissionsProvider>
    </AppShell>
  );
}
