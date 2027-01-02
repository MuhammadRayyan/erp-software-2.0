import { requireUser } from "@/core/auth/session";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { withoutAccess } from "@/core/permissions/require-module";

export default async function SettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) withoutAccess(businessId, user.id);

  return <>{children}</>;
}
