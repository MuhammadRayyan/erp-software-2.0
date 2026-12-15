import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { listPlatformAdmins } from "@/core/admin/platform-admin-service";
import { AddAdminDialog, AdminsClient } from "./admins-client";

export const metadata = { title: "Platform admins | Platform admin" };

export default async function PlatformAdminsPage() {
  const me = await requireSuperAdmin();
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Platform admins">
        <AddAdminDialog />
      </PageHeader>
      <AdminsClient admins={listPlatformAdmins()} currentUserId={me.id} />
    </div>
  );
}
