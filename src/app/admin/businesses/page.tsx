import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { formatBytes, listBusinessesWithStats } from "@/core/admin/tenant-service";
import { BusinessesTable } from "../businesses-table";
import { SummaryStrip } from "../admin-ui";

export const metadata = { title: "Businesses | Platform admin" };

/** Every business on the platform, with its owner; suspend, unarchive, delete, restore or back up from the row menu. */
export default async function AdminBusinessesPage() {
  await requireSuperAdmin();
  // Deleted businesses are listed too (restore, backup, delete permanently) but not counted as businesses.
  const rows = listBusinessesWithStats();
  const live = rows.filter((b) => b.status !== "trash");
  const deleted = rows.length - live.length;
  const suspended = live.filter((b) => !b.archived && b.status === "suspended").length;
  const archived = live.filter((b) => b.archived).length;
  const storage = rows.reduce((sum, b) => sum + b.storageBytes, 0);

  return (
    <div className="page-container space-y-5">
      <PageHeader
        title="Businesses"
        meta={<div className="mt-2">
          <SummaryStrip
            items={[
              { label: live.length === 1 ? "business" : "businesses", value: live.length },
              ...(suspended ? [{ label: "suspended", value: suspended }] : []),
              ...(archived ? [{ label: "archived", value: archived }] : []),
              ...(deleted ? [{ label: "deleted", value: deleted }] : []),
              { label: "storage", value: formatBytes(storage) },
            ]}
          />
        </div>}
      />
      <BusinessesTable rows={rows} />
    </div>
  );
}
