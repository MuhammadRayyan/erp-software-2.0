import { assertUnchanged } from "@/modules/shared/record-version";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { getSystemDb } from "@/core/db/system";
import { businesses } from "@/core/db/system-schema";
import { businessProfile, businessTaxSettings } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { getBusinessForUser } from "@/core/businesses/business-service";
import {
  DATE_FORMAT_LABELS,
  MONTH_NAMES,
  businessProfileInputSchema,
  localizationInputSchema,
  type BusinessProfileInput,
  type LocalizationInput,
} from "./business-profile-input";
import { normalizeTrnInput, validateUaeTrn } from "@/modules/tax/trn-validation";
import { emirateLabels, type Emirate } from "@/modules/tax/uae-vat-config";
import { fillMissingSupplyEmirates } from "@/modules/tax/tax-entry-service";
import { filledEmirateText } from "@/modules/tax/tax-settings-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

const EMIRATE_TITLE_TO_SLUG: Record<string, Emirate> = Object.fromEntries(
  Object.entries(emirateLabels).map(([slug, label]) => [label.toLowerCase(), slug as Emirate]),
);

function normalizeEmirateToTitle(val?: string | null): string {
  if (!val) return "";
  const trimmed = val.trim();
  const lower = trimmed.toLowerCase();
  if (lower in emirateLabels) return emirateLabels[lower as Emirate];
  if (lower in EMIRATE_TITLE_TO_SLUG) return emirateLabels[EMIRATE_TITLE_TO_SLUG[lower]];
  return trimmed;
}

function normalizeEmirateToSlug(val?: string | null): Emirate | null {
  if (!val) return null;
  const lower = val.trim().toLowerCase();
  if (lower in emirateLabels) return lower as Emirate;
  if (lower in EMIRATE_TITLE_TO_SLUG) return EMIRATE_TITLE_TO_SLUG[lower];
  return null;
}

export type ResolvedBusinessProfile = {
  id: string;
  legalName: string;
  tradingName: string;
  companyRegistrationNumber: string;
  taxId: string;
  email: string;
  phone: string;
  website: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateOrEmirate: string;
  postalCode: string;
  country: string;
  countryCode: string;
  logoUrl: string;
  molEstablishmentId: string;
  wpsBankRoutingCode: string;
  dateFormat: "DD/MM/YYYY" | "YYYY-MM-DD" | "MM/DD/YYYY" | "DD MMM YYYY";
  financialYearStartMonth: number;
  baseCurrency: string;
  createdAt: string;
  updatedAt: string;
};

export const getBusinessProfile = cache((businessId: string, userId: string): ResolvedBusinessProfile => {
  const { db } = getBusinessDb(businessId, userId);
  const sysAccess = getBusinessForUser(businessId, userId);
  const baseCurrency = sysAccess?.business.currency ?? "AED";
  const sysName = sysAccess?.business.name ?? "";
  const sysCountry = sysAccess?.business.country ?? "United Arab Emirates";
  const sysFiscalMonth = sysAccess?.business.financialYearStartMonth ?? 1;

  const row = db.select().from(businessProfile).where(eq(businessProfile.id, "default")).get();
  let taxTrn = "";
  let taxEmirateTitle = "";
  try {
    const taxRow = db.select().from(businessTaxSettings).where(eq(businessTaxSettings.id, "default")).get();
    if (taxRow?.trn) taxTrn = taxRow.trn;
    if (taxRow?.defaultSupplyEmirate) taxEmirateTitle = normalizeEmirateToTitle(taxRow.defaultSupplyEmirate);
  } catch { /* ignore */ }

  if (!row) {
    return {
      id: "default",
      legalName: sysName,
      tradingName: sysName,
      companyRegistrationNumber: "",
      taxId: taxTrn,
      email: "",
      phone: "",
      website: "",
      addressLine1: "",
      addressLine2: "",
      city: "",
      stateOrEmirate: taxEmirateTitle,
      postalCode: "",
      country: sysCountry,
      countryCode: "AE",
      logoUrl: "",
      molEstablishmentId: "",
      wpsBankRoutingCode: "",
      dateFormat: "DD MMM YYYY",
      financialYearStartMonth: sysFiscalMonth,
      baseCurrency,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  const validDateFormats = ["DD/MM/YYYY", "YYYY-MM-DD", "MM/DD/YYYY", "DD MMM YYYY"] as const;
  const dateFormat = (validDateFormats as readonly string[]).includes(row.dateFormat)
    ? (row.dateFormat as ResolvedBusinessProfile["dateFormat"])
    : "DD MMM YYYY";

  return {
    id: row.id,
    legalName: row.legalName || sysName,
    tradingName: row.tradingName || sysName,
    companyRegistrationNumber: row.companyRegistrationNumber || "",
    // The TRN has one owner (business_tax_settings); the profile only reads it.
    taxId: taxTrn,
    email: row.email || "",
    phone: row.phone || "",
    website: row.website || "",
    addressLine1: row.addressLine1 || "",
    addressLine2: row.addressLine2 || "",
    city: row.city || "",
    stateOrEmirate: normalizeEmirateToTitle(row.stateOrEmirate) || taxEmirateTitle || "",
    postalCode: row.postalCode || "",
    country: row.country || sysCountry,
    countryCode: row.countryCode || "AE",
    logoUrl: row.logoUrl || "",
    molEstablishmentId: row.molEstablishmentId || "",
    wpsBankRoutingCode: row.wpsBankRoutingCode || "",
    dateFormat,
    financialYearStartMonth: row.financialYearStartMonth || sysFiscalMonth,
    baseCurrency,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
});

export function updateBusinessProfile(
  businessId: string,
  userId: string,
  input: BusinessProfileInput,
): ResolvedBusinessProfile {
  assertBusinessAdministrator(businessId, userId);
  const rawInput = (input ?? {}) as Record<string, unknown>;
  const hasTaxId = Object.prototype.hasOwnProperty.call(rawInput, "taxId") && rawInput.taxId !== undefined;
  const hasEmirate =
    Object.prototype.hasOwnProperty.call(rawInput, "stateOrEmirate") && rawInput.stateOrEmirate !== undefined;

  const data = businessProfileInputSchema.parse(input);
  const { db, sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  const normalizedTaxId = hasTaxId ? normalizeTrnInput(data.taxId ?? "") || null : undefined;
  // Stored as the emirate slug when it names an emirate, free text otherwise (non-UAE regions).
  const normalizedEmirate = hasEmirate
    ? normalizeEmirateToSlug(data.stateOrEmirate) || (data.stateOrEmirate.trim() || null)
    : undefined;

  let previousName: string | null = null;
  sqlite.transaction(() => {
    assertUnchanged(sqlite, "business_profile", "default", data.version, "business profile");
    const existing = db.select().from(businessProfile).where(eq(businessProfile.id, "default")).get();
    previousName = (existing?.tradingName || existing?.legalName)?.trim() || null;
    let taxRow: { vat_registered: number; trn: string | null; default_supply_emirate: string | null } | undefined;
    try {
      taxRow = sqlite
        .prepare(`SELECT vat_registered, trn, default_supply_emirate FROM business_tax_settings WHERE id = 'default'`)
        .get() as typeof taxRow;
    } catch {
      taxRow = undefined;
    }

    if (hasTaxId && taxRow?.vat_registered === 1 && !normalizedTaxId) {
      throw new Error("A 15-digit UAE TRN is required while VAT registration is enabled.");
    }
    // Same rule as Tax settings: any TRN entered must be valid, registered or not.
    if (hasTaxId && normalizedTaxId) {
      const check = validateUaeTrn(normalizedTaxId);
      if (!check.validFormat) {
        throw new Error(check.message);
      }
    }

    const effectiveTaxId = hasTaxId ? (normalizedTaxId ?? null) : (taxRow?.trn ?? null);
    const effectiveEmirate = hasEmirate ? (normalizedEmirate ?? null) : (existing?.stateOrEmirate || null);

    if (existing) {
      sqlite
        .prepare(`
          UPDATE business_profile SET
            legal_name = ?,
            trading_name = ?,
            company_registration_number = ?,
            email = ?,
            phone = ?,
            website = ?,
            address_line_1 = ?,
            address_line_2 = ?,
            city = ?,
            state_or_emirate = ?,
            postal_code = ?,
            country = ?,
            country_code = ?,
            logo_url = ?,
            mol_establishment_id = ?,
            wps_bank_routing_code = ?,
            updated_at = ?
          WHERE id = 'default'
        `)
        .run(
          data.legalName || null,
          data.tradingName || null,
          data.companyRegistrationNumber || null,
          data.email || null,
          data.phone || null,
          data.website || null,
          data.addressLine1 || null,
          data.addressLine2 || null,
          data.city || null,
          effectiveEmirate,
          data.postalCode || null,
          data.country,
          data.countryCode,
          data.logoUrl || null,
          data.molEstablishmentId || null,
          data.wpsBankRoutingCode || null,
          now,
        );
    } else {
      sqlite
        .prepare(`
          INSERT INTO business_profile (
            id, legal_name, trading_name, company_registration_number,
            email, phone, website, address_line_1, address_line_2,
            city, state_or_emirate, postal_code, country, country_code,
            logo_url, mol_establishment_id, wps_bank_routing_code,
            date_format, time_format, financial_year_start_month,
            created_at, updated_at
          ) VALUES (
            'default', ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            'DD MMM YYYY', '12h', 1,
            ?, ?
          )
        `)
        .run(
          data.legalName || null,
          data.tradingName || null,
          data.companyRegistrationNumber || null,
          data.email || null,
          data.phone || null,
          data.website || null,
          data.addressLine1 || null,
          data.addressLine2 || null,
          data.city || null,
          effectiveEmirate,
          data.postalCode || null,
          data.country,
          data.countryCode,
          data.logoUrl || null,
          data.molEstablishmentId || null,
          data.wpsBankRoutingCode || null,
          now,
          now,
        );
    }

    let filledEmirates: string[] = [];
    let filledEmirate: string | null = null;
    // 2. The TRN is written to its single owner, business_tax_settings.
    if (hasTaxId || hasEmirate) {
      const nextTrn = hasTaxId ? (normalizedTaxId ?? null) : (taxRow?.trn ?? null);
      const emirateSlug = hasEmirate ? normalizeEmirateToSlug(data.stateOrEmirate) : undefined;
      // The VAT emirate has its own field in Settings → VAT. It follows the address
      // only while it is empty or was the address's own (also when the page
      // showed it for want of one); a region that is no emirate (an address
      // abroad) leaves it as it is.
      const vatEmirate = taxRow?.default_supply_emirate ?? null;
      const followsAddress = !vatEmirate || vatEmirate === normalizeEmirateToSlug(existing?.stateOrEmirate || vatEmirate);
      const nextSupplyEmirate = followsAddress && emirateSlug ? emirateSlug : vatEmirate;
      try {
        sqlite
          .prepare(`
            INSERT INTO business_tax_settings (
              id, vat_registered, trn, default_supply_emirate, created_at, updated_at
            ) VALUES ('default', 0, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              trn = excluded.trn,
              default_supply_emirate = excluded.default_supply_emirate,
              updated_at = excluded.updated_at
          `)
          .run(nextTrn, nextSupplyEmirate, now, now);
        filledEmirate = nextSupplyEmirate;
      } catch { /* ignore if schema missing */ }
      if (filledEmirate) filledEmirates = fillMissingSupplyEmirates(sqlite);
    }

    recordActivity(businessId, {
      userId,
      action: "settings_changed",
      entityType: "business_profile",
      entityId: "default",
      summary: `Updated business details "${data.tradingName || data.legalName || "Workspace"}": ${whatChanged([
        { label: "Legal name", from: existing?.legalName, to: data.legalName },
        { label: "Trading name", from: existing?.tradingName, to: data.tradingName },
        { label: "TRN", from: taxRow?.trn, to: effectiveTaxId },
        { label: "Registration number", from: existing?.companyRegistrationNumber, to: data.companyRegistrationNumber },
        { label: "Email", from: existing?.email, to: data.email },
        { label: "Phone", from: existing?.phone, to: data.phone },
        { label: "Website", from: existing?.website, to: data.website },
        { label: "Address line 1", from: existing?.addressLine1, to: data.addressLine1 },
        { label: "Address line 2", from: existing?.addressLine2, to: data.addressLine2 },
        { label: "City", from: existing?.city, to: data.city },
        { label: "Emirate or state", from: existing?.stateOrEmirate, to: effectiveEmirate },
        { label: "Postal code", from: existing?.postalCode, to: data.postalCode },
        { label: "Country", from: existing?.country, to: data.country },
        { label: "MOHRE establishment ID", from: existing?.molEstablishmentId, to: data.molEstablishmentId },
        { label: "WPS bank routing code", from: existing?.wpsBankRoutingCode, to: data.wpsBankRoutingCode },
        // The picture itself is no text.
        { label: "Logo", from: "before", to: (existing?.logoUrl ?? "") === data.logoUrl ? "before" : data.logoUrl ? "changed" : "removed" },
      ], 8) || "nothing changed"}${filledEmirateText(filledEmirates, filledEmirate)}`,
      details: { legalName: data.legalName, tradingName: data.tradingName, trn: effectiveTaxId, country: data.country },
      sqlite,
    });
  }).immediate();

  // The list of businesses says the same name. Only when it was changed here: an imported copy keeps its "(Imported)".
  const preferredName = (data.tradingName || data.legalName)?.trim();
  if (preferredName && preferredName.length >= 2 && preferredName !== previousName) {
    try {
      getSystemDb()
        .update(businesses)
        .set({ name: preferredName, updatedAt: now })
        .where(eq(businesses.id, businessId))
        .run();
    } catch { /* ignore */ }
  }
  checkEInvoicesAgain(businessId, userId);

  return getBusinessProfile(businessId, userId);
}

export function updateLocalization(
  businessId: string,
  userId: string,
  input: LocalizationInput,
): ResolvedBusinessProfile {
  assertBusinessAdministrator(businessId, userId);
  const data = localizationInputSchema.parse(input);
  const before = getBusinessProfile(businessId, userId);
  const { db, sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  const existing = db.select().from(businessProfile).where(eq(businessProfile.id, "default")).get();
  if (existing) {
    sqlite
      .prepare(`
        UPDATE business_profile SET
          date_format = ?,
          financial_year_start_month = ?,
          updated_at = ?
        WHERE id = 'default'
      `)
      .run(data.dateFormat, data.financialYearStartMonth, now);
  } else {
    const current = getBusinessProfile(businessId, userId);
    sqlite
      .prepare(`
        INSERT INTO business_profile (
          id, legal_name, trading_name, state_or_emirate, country, country_code,
          date_format, financial_year_start_month,
          created_at, updated_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        current.legalName || null,
        current.tradingName || null,
        normalizeEmirateToSlug(current.stateOrEmirate) || current.stateOrEmirate || null,
        current.country,
        current.countryCode,
        data.dateFormat,
        data.financialYearStartMonth,
        now,
        now,
      );
  }

  const monthName = (month: number) => MONTH_NAMES[month - 1] ?? month;
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "business_profile", entityId: "default",
    summary: `Regional formats: ${whatChanged([
      { label: "Dates on documents", from: DATE_FORMAT_LABELS[before.dateFormat], to: DATE_FORMAT_LABELS[data.dateFormat] },
      { label: "Financial year starts", from: monthName(before.financialYearStartMonth), to: monthName(data.financialYearStartMonth) },
    ]) || "nothing changed"}`,
    details: { before: { dateFormat: before.dateFormat, financialYearStartMonth: before.financialYearStartMonth }, after: data },
    sqlite,
  });

  // Sync financial year start month to system DB
  try {
    getSystemDb()
      .update(businesses)
      .set({ financialYearStartMonth: data.financialYearStartMonth, updatedAt: now })
      .where(eq(businesses.id, businessId))
      .run();
  } catch { /* ignore */ }

  return getBusinessProfile(businessId, userId);
}
