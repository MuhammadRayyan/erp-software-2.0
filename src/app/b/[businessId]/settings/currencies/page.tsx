import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { requireModule } from "@/core/permissions/require-module";
import { CurrencySettingsForm } from "@/modules/currency/currency-settings-form";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";

export const metadata = { title: "Currencies" };

export default async function CurrencySettingsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const settings = getCurrencySettings(businessId, user.id);

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Currencies"
    >
      <CurrencySettingsForm
        businessId={businessId}
        baseCode={settings.base.code}
        baseLocked={settings.baseLocked}
        isAdmin={access.membership.role === "administrator"}
        currencies={settings.currencies}
        listed={settings.listed}
        rates={settings.rates}
        gainAccounts={settings.gainAccounts}
        lossAccounts={settings.lossAccounts}
        gainAccountId={settings.fxMappings.realized_fx_gain_account_id ?? ""}
        lossAccountId={settings.fxMappings.realized_fx_loss_account_id ?? ""}
      />
    </SettingsShell>
  );
}
