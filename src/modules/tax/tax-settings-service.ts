import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { getBusinessTodayIso } from "@/core/format";
import { vatRegisteredOn } from "./vat-registration";
import { emirateLabels } from "./uae-vat-config";
import { fillMissingSupplyEmirates } from "./tax-entry-service";
import { taxSettingsInputSchema, type TaxSettingsInput } from "./tax-settings-input";
import { markVatAnswered } from "./vat-answer";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

export function getTaxSettings(businessId: string, userId: string) {
  const row = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT * FROM business_tax_settings WHERE id = 'default'
  `).get() as {
    vat_registered: number;
    trn: string | null;
    vat_registration_effective_date: string | null;
    vat_deregistration_date: string | null;
    default_supply_emirate: string | null;
    tax_lock_date: string | null;
    updated_at: string;
  } | undefined;
  if (!row) {
    return {
      vatRegistered: false,
      trn: null,
      vatRegistrationEffectiveDate: null,
      vatDeregistrationDate: null,
      defaultSupplyEmirate: null,
      taxLockDate: null,
      updatedAt: "",
    };
  }
  return {
    vatRegistered: Boolean(row.vat_registered),
    trn: row.trn,
    vatRegistrationEffectiveDate: row.vat_registration_effective_date,
    vatDeregistrationDate: row.vat_deregistration_date,
    defaultSupplyEmirate: row.default_supply_emirate,
    taxLockDate: row.tax_lock_date,
    updatedAt: row.updated_at,
  };
}

/** For the log: which sales got the emirate they had none of. */
export function filledEmirateText(numbers: readonly string[], emirate: string | null) {
  if (!numbers.length || !emirate) return "";
  const shown = numbers.length > 5 ? `${numbers.slice(0, 5).join(", ")} and ${numbers.length - 5} more` : numbers.join(", ");
  return `; ${emirateLabels[emirate as keyof typeof emirateLabels] ?? emirate} filled in on ${shown}`;
}

export function updateTaxSettings(
  businessId: string,
  userId: string,
  input: TaxSettingsInput,
) {
  assertBusinessAdministrator(businessId, userId);
  const data = taxSettingsInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const normalizedTrn = data.trn?.trim() || null;
  const normalizedSupplyEmirate = data.defaultSupplyEmirate || null;

  const before = getTaxSettings(businessId, userId);
  const emirate = (slug: string | null) => (slug ? (emirateLabels[slug as keyof typeof emirateLabels] ?? slug) : null);

  sqlite.transaction(() => {
    sqlite.prepare(`
      INSERT INTO business_tax_settings (
        id, vat_registered, trn, vat_registration_effective_date,
        vat_deregistration_date, default_supply_emirate, created_at, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        vat_registered = excluded.vat_registered,
        trn = excluded.trn,
        vat_registration_effective_date = excluded.vat_registration_effective_date,
        vat_deregistration_date = excluded.vat_deregistration_date,
        default_supply_emirate = excluded.default_supply_emirate,
        updated_at = excluded.updated_at
    `).run(
      data.vatRegistered ? 1 : 0,
      normalizedTrn,
      data.vatRegistrationEffectiveDate || null,
      data.vatDeregistrationDate || null,
      normalizedSupplyEmirate,
      now,
      now,
    );

    markVatAnswered(sqlite, now);
    const filled = fillMissingSupplyEmirates(sqlite);

    recordActivity(businessId, {
      userId,
      action: "settings_changed",
      entityType: "tax_settings",
      entityId: "default",
      summary: `Updated VAT settings: ${whatChanged([
        { label: "Registered for VAT", from: before.vatRegistered, to: data.vatRegistered },
        { label: "TRN", from: before.trn, to: normalizedTrn },
        { label: "Registered from", from: before.vatRegistrationEffectiveDate, to: data.vatRegistrationEffectiveDate },
        { label: "Deregistered from", from: before.vatDeregistrationDate, to: data.vatDeregistrationDate },
        { label: "VAT emirate", from: emirate(before.defaultSupplyEmirate), to: emirate(normalizedSupplyEmirate) },
      ]) || "nothing changed"}${filledEmirateText(filled, normalizedSupplyEmirate)}`,
      details: { vatRegistered: data.vatRegistered, trn: normalizedTrn, defaultSupplyEmirate: normalizedSupplyEmirate, ...(filled.length ? { emirateFilledIn: filled } : {}) },
      sqlite,
    });
  }).immediate();
  checkEInvoicesAgain(businessId, userId);
}


/** "No" to "Is your business registered for VAT?": the rest of the settings stays. */
export function answerNotVatRegistered(businessId: string, userId: string) {
  const current = getTaxSettings(businessId, userId);
  updateTaxSettings(businessId, userId, {
    vatRegistered: false,
    trn: current.trn ?? "",
    vatRegistrationEffectiveDate: current.vatRegistrationEffectiveDate ?? "",
    vatDeregistrationDate: current.vatDeregistrationDate ?? "",
    defaultSupplyEmirate: (current.defaultSupplyEmirate ?? "") as TaxSettingsInput["defaultSupplyEmirate"],
  });
}

/** Whether the business is registered for VAT today. */
export function vatRegisteredToday(businessId: string, userId: string) {
  const { vatRegistered, vatRegistrationEffectiveDate: effectiveDate, vatDeregistrationDate: deregistrationDate } = getTaxSettings(businessId, userId);
  return vatRegisteredOn({ vatRegistered, effectiveDate, deregistrationDate }, getBusinessTodayIso());
}

/** Whether a new document that is made from nothing starts with prices including VAT: as Settings say, and never while the business isn't registered. */
export function pricesIncludeVatByDefault(businessId: string, userId: string, defaults: { amountsIncludeTax?: boolean }) {
  return Boolean(defaults.amountsIncludeTax) && vatRegisteredToday(businessId, userId);
}
