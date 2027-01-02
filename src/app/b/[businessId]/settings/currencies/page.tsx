import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { requireModule } from "@/core/permissions/require-module";
import { Callout } from "@/components/ui/callout";
import { CurrencySettingsForm } from "@/modules/currency/currency-settings-form";
import { OtherCurrenciesSwitch } from "@/modules/currency/other-currencies-switch";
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
  const isAdmin = access.membership.role === "administrator";

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Currencies"
    >
      <div className="max-w-4xl space-y-5">
        {!isAdmin && <Callout tone="info">Only administrators can change currencies.</Callout>}
        <OtherCurrenciesSwitch businessId={businessId} baseCode={settings.base.code} enabled={settings.otherCurrencies} isAdmin={isAdmin} />
        {settings.otherCurrencies && <CurrencySettingsForm
          businessId={businessId}
          baseCode={settings.base.code}
          baseLocked={settings.baseLocked}
          isAdmin={isAdmin}
          currencies={settings.currencies}
          listed={settings.listed}
          rates={settings.rates}
          gainAccounts={settings.gainAccounts}
          lossAccounts={settings.lossAccounts}
          gainAccountId={settings.fxMappings.realized_fx_gain_account_id ?? ""}
          lossAccountId={settings.fxMappings.realized_fx_loss_account_id ?? ""}
        />}
      </div>
    </SettingsShell>
  );
}
