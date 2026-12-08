import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { listPlatformAdmins } from "@/core/admin/platform-admin-service";
import { AdminsClient } from "./admins-client";

export const metadata = { title: "Platform admins | Platform admin" };

export default async function PlatformAdminsPage() {
  const me = await requireSuperAdmin();
  return (
    <div className="page-container max-w-5xl space-y-5">
      <PageHeader title="Platform admins" description="People who can open this area and manage every account." />
      <AdminsClient admins={listPlatformAdmins()} currentUserId={me.id} />
    </div>
  );
}
