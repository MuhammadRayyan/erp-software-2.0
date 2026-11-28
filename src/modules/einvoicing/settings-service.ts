import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";

export type EInvoiceSettings = {
  enabled: boolean;
  aspProviderKey: string | null;
  aspEnvironment: "disabled" | "mock" | "sandbox" | "production";
  specificationVersion: string;
  endpointIdentifier: string | null;
  legalRegistrationType: string | null;
  legalRegistrationAuthority: string | null;
  defaultPaymentMeansCode: string | null;
  defaultPaymentBankAccountId: string | null;
  submissionMode: "manual" | "auto_on_post";
};

const DEFAULTS: EInvoiceSettings = {
  enabled: false,
  aspProviderKey: null,
  aspEnvironment: "disabled",
  specificationVersion: "1.0.4",
  endpointIdentifier: null,
  legalRegistrationType: null,
  legalRegistrationAuthority: null,
  defaultPaymentMeansCode: null,
  defaultPaymentBankAccountId: null,
  submissionMode: "manual",
};

/** E-invoice-only settings. Seller identity lives in the business profile and tax settings. */
export function readEInvoiceSettings(sqlite: Database.Database): EInvoiceSettings {
  const row = sqlite.prepare(`
    SELECT enabled, asp_provider_key, asp_environment, specification_version, endpoint_identifier,
      legal_registration_type, legal_registration_authority, default_payment_means_code,
      default_payment_bank_account_id, submission_mode
    FROM business_einvoice_settings WHERE id = 'default'
  `).get() as Record<string, string | number | null> | undefined;
  if (!row) return DEFAULTS;
  return {
    enabled: Boolean(row.enabled),
    aspProviderKey: (row.asp_provider_key as string | null) ?? null,
    aspEnvironment: (row.asp_environment as EInvoiceSettings["aspEnvironment"]) ?? "disabled",
    specificationVersion: (row.specification_version as string) ?? DEFAULTS.specificationVersion,
    endpointIdentifier: (row.endpoint_identifier as string | null) ?? null,
    legalRegistrationType: (row.legal_registration_type as string | null) ?? null,
    legalRegistrationAuthority: (row.legal_registration_authority as string | null) ?? null,
    defaultPaymentMeansCode: (row.default_payment_means_code as string | null) ?? null,
    defaultPaymentBankAccountId: (row.default_payment_bank_account_id as string | null) ?? null,
    submissionMode: (row.submission_mode as EInvoiceSettings["submissionMode"]) ?? "manual",
  };
}

export function getEInvoiceSettings(businessId: string, userId: string): EInvoiceSettings {
  return readEInvoiceSettings(getBusinessDb(businessId, userId).sqlite);
}
