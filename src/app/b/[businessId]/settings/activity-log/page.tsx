import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { requireUser } from "@/core/auth/session";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { withoutAccess } from "@/core/permissions/require-module";
import { loadLogListParams } from "@/lib/list-query-params";
import { activityFilterOptions } from "@/modules/activity-log/activity-entities";
import { getActivityLogSettings, getActivityLogUsers, listActivityLogValues, listActivityLogs } from "@/modules/activity-log/activity-log-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { ActivityLogTable } from "./activity-log-table";
import { DeletedDocuments } from "./deleted-documents";
import { DeleteOldActivity } from "./delete-old-activity";
import { listDeletedDocuments } from "@/modules/history/delete-cancelled-service";

export default async function ActivityLogPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) withoutAccess(businessId, user.id);

  const sp = await loadLogListParams(searchParams);
  const { logs, isAdmin, ...pagination } = listActivityLogs(businessId, user.id, {
    search: sp.q,
    userId: sp.user,
    action: sp.action,
    entityType: sp.type,
    from: sp.from,
    to: sp.to,
    sort: sp.sort,
    dir: sp.dir,
    page: sp.page,
    pageSize: sp.pageSize,
  });

  const tabs: SettingsTab[] = [
    {
      value: "log",
      label: "Log",
      content: (
        <ActivityLogTable
          businessId={businessId}
          rows={logs}
          pagination={pagination}
          users={getActivityLogUsers(businessId, user.id)}
          {...activityFilterOptions(listActivityLogValues(businessId, user.id))}
          isAdmin={isAdmin}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["activity-log"]}
        />
      ),
    },
  ];
  tabs.push({
    value: "deleted",
    label: "Deleted documents",
    content: <DeletedDocuments businessId={businessId} {...listDeletedDocuments(businessId, user.id, new Set(access.modules))} />,
  });
  if (isAdmin) {
    tabs.push({
      value: "retention",
      label: "Delete old activity",
      content: <DeleteOldActivity businessId={businessId} last={getActivityLogSettings(businessId, user.id)} />,
    });
  }

  return (
    <SettingsShell businessId={businessId} title={isAdmin ? "Activity log" : "My activity log"} maxWidth="max-w-7xl">
      <SettingsTabs tabs={tabs} ariaLabel="Activity log sections" />
    </SettingsShell>
  );
}
