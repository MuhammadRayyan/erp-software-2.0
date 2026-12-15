import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { formatBytes, listBusinessesWithStats } from "@/core/admin/tenant-service";
import { BusinessesTable } from "../businesses-table";
import { SummaryStrip } from "../admin-ui";

export const metadata = { title: "Businesses | Platform admin" };

/** Every business on the platform, with its owner; suspend, unarchive or delete from the row menu. */
export default async function AdminBusinessesPage() {
  await requireSuperAdmin();
  const rows = listBusinessesWithStats().filter((b) => b.status !== "trash");
  const suspended = rows.filter((b) => !b.archived && b.status === "suspended").length;
  const archived = rows.filter((b) => b.archived).length;
  const storage = rows.reduce((sum, b) => sum + b.storageBytes, 0);

  return (
    <div className="page-container space-y-5">
      <PageHeader
        title="Businesses"
        meta={<div className="mt-2">
          <SummaryStrip
            items={[
              { label: rows.length === 1 ? "business" : "businesses", value: rows.length },
              ...(suspended ? [{ label: "suspended", value: suspended }] : []),
              ...(archived ? [{ label: "archived", value: archived }] : []),
              { label: "storage", value: formatBytes(storage) },
            ]}
          />
        </div>}
      />
      <BusinessesTable rows={rows} />
    </div>
  );
}
