import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { getPlatformEmailView } from "@/core/admin/platform-email-service";
import { getGlobalEmailConfigStatus } from "@/modules/email/email-driver";
import { PlatformEmailForm } from "./platform-email-form";

export const metadata = { title: "Settings | Platform admin" };

export default async function PlatformSettingsPage() {
  const me = await requireSuperAdmin();
  const status = getGlobalEmailConfigStatus();
  return (
    <div className="page-container max-w-4xl space-y-5">
      <PageHeader title="Settings" />
      <PlatformEmailForm
        initial={getPlatformEmailView()}
        adminEmail={me.email}
        environmentFallback={status.source === "environment" ? status.fromEmail ?? status.host : null}
      />
    </div>
  );
}
