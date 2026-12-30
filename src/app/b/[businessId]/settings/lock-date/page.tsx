import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { getFinancialLockDate, listBooksOpenings } from "@/modules/accounting/services/financial-lock-service";
import { FinancialLockForm } from "@/modules/accounting/components/financial-lock-form";

export const metadata = { title: "Close the books" };

/** Only administrators can close or open the books. */
export default async function CloseTheBooksPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  if (access.membership.role !== "administrator") redirect(`/b/${businessId}/settings`);

  return (
    <SettingsShell businessId={businessId} title="Close the books">
      <FinancialLockForm businessId={businessId} currentLockDate={getFinancialLockDate(businessId, user.id)} openings={listBooksOpenings(businessId, user.id)} now={new Date().toISOString()} />
    </SettingsShell>
  );
}
