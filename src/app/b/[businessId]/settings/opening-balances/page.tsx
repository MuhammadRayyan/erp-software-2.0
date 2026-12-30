import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { getOpeningBalances } from "@/modules/accounting/services/opening-balances-service";
import { OpeningBalancesForm } from "@/modules/accounting/components/opening-balances-form";
import { CsvImportButton } from "@/modules/csv-import/csv-import-button";
import { redirectMovedTab } from "../_lib/redirect-to-tab";

export const metadata = { title: "Opening balances" };

export default async function OpeningBalancesPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await redirectMovedTab(params, searchParams, { "lock-date": "lock-date" });
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const openingBalances = getOpeningBalances(businessId, user.id);

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Opening balances"
      actions={<CsvImportButton businessId={businessId} type="opening_balances" />}
    >
      {/* The form keeps what is typed in it, so it starts again when an import changes the balances. */}
      <OpeningBalancesForm
        key={JSON.stringify([openingBalances.openingDate, openingBalances.accounts.map((account) => account.debitMinor - account.creditMinor)])}
        businessId={businessId}
        initialData={openingBalances}
        currency={access.business.currency}
      />
    </SettingsShell>
  );
}
