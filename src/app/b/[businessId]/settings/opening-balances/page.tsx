import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { getOpeningBalances } from "@/modules/accounting/services/opening-balances-service";
import { OpeningBalancesForm } from "@/modules/accounting/components/opening-balances-form";
import { getFinancialLockDate, listBooksOpenings } from "@/modules/accounting/services/financial-lock-service";
import { CsvImportButton } from "@/modules/csv-import/csv-import-button";
import { FinancialLockForm } from "@/modules/accounting/components/financial-lock-form";

export const metadata = { title: "Books setup" };

/** Starting balances and the date before which the books are closed. */
export default async function BooksSetupPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");

  const openingBalances = getOpeningBalances(businessId, user.id);

  const tabs: SettingsTab[] = [
    {
      value: "opening",
      label: "Opening balances",
      content: (
        <div className="space-y-4">
          <div className="flex justify-end">
            <CsvImportButton businessId={businessId} type="opening_balances" />
          </div>
          {/* The form keeps what is typed in it, so it starts again when an import changes the balances. */}
          <OpeningBalancesForm
            key={JSON.stringify([openingBalances.openingDate, openingBalances.accounts.map((account) => account.debitMinor - account.creditMinor)])}
            businessId={businessId}
            initialData={openingBalances}
            currency={access.business.currency}
          />
        </div>
      ),
    },
  ];
  // Only administrators can lock or unlock the books.
  if (access.membership.role === "administrator") {
    tabs.push({
      value: "lock-date",
      label: "Lock date",
      content: <FinancialLockForm businessId={businessId} currentLockDate={getFinancialLockDate(businessId, user.id)} openings={access.membership.role === "administrator" ? listBooksOpenings(businessId, user.id) : null} now={new Date().toISOString()} />,
    });
  }

  return (
    <SettingsShell
      businessId={businessId}
      title="Books setup"
    >
      <SettingsTabs ariaLabel="Books setup sections" tabs={tabs} />
    </SettingsShell>
  );
}
