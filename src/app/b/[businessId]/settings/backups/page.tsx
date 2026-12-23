import { redirect } from "next/navigation";
import { SettingsShell } from "@/components/settings-shell";
import { listRestorePoints } from "@/core/businesses/restore-point-service";
import { canBackUp } from "@/core/permissions/mutation-permissions";
import { requireModule } from "@/core/permissions/require-module";
import { BackUpNowButton, RestorePoints } from "@/modules/backups/restore-points";

export const metadata = { title: "Backups" };

export default async function BackupsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  if (!canBackUp(access)) redirect(`/b/${businessId}/forbidden?module=settings`);
  return (
    <SettingsShell businessId={businessId} title="Backups" actions={<BackUpNowButton businessId={businessId} disabled={access.readOnly} />}>
      <RestorePoints businessId={businessId} businessName={access.business.name} points={listRestorePoints(businessId, user.id)} canChange={!access.readOnly} />
    </SettingsShell>
  );
}
