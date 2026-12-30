import type Database from "better-sqlite3";
import { z } from "zod";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { PAYMENT_MEANS_CODE_VALUES } from "@/modules/einvoicing/domain/codelists";
import { SELLER_REGISTRATION_TYPE_CODES } from "@/modules/einvoicing/domain/codelists/registration-types";
import { queueRefresh } from "@/modules/einvoicing/outbox/queue-refresh";
import { CURRENT_PINT_AE_VERSION } from "@/modules/einvoicing/pint-ae/versions";

export type EInvoiceEnvironment = "disabled" | "mock" | "sandbox" | "production";

export type EInvoiceSettings = {
  enabled: boolean;
  aspProviderKey: string | null;
  aspEnvironment: EInvoiceEnvironment;
  /**
   * The PINT AE version new e-invoices are built with. It is a property of the
   * build (CURRENT_PINT_AE_VERSION), not a per-business choice: the stored
   * `specification_version` column only records it (v70 set it to 1.0.5).
   */
  specificationVersion: string;
  /** VAT group address override of a VAT-registered business; never the TIN of an unregistered one. */
  endpointIdentifier: string | null;
  /** The TIN of a business that is not VAT registered (seller_tin, v88). */
  sellerTin: string | null;
  legalRegistrationType: string | null;
  legalRegistrationAuthority: string | null;
  defaultPaymentMeansCode: string | null;
  defaultPaymentBankAccountId: string | null;
  submissionMode: "manual" | "auto_on_post";
  /** Documents dated before it need no e-invoice (YYYY-MM-DD). */
  startDate: string | null;
  /** Non-secret provider options (asp_config_json). */
  aspConfig: Record<string, unknown>;
};

const DEFAULTS: EInvoiceSettings = {
  enabled: false,
  aspProviderKey: null,
  aspEnvironment: "disabled",
  specificationVersion: CURRENT_PINT_AE_VERSION,
  endpointIdentifier: null,
  sellerTin: null,
  legalRegistrationType: null,
  legalRegistrationAuthority: null,
  defaultPaymentMeansCode: null,
  defaultPaymentBankAccountId: null,
  submissionMode: "manual",
  startDate: null,
  aspConfig: {},
};

function parseConfig(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** E-invoice-only settings. Seller identity lives in the business profile and tax settings. */
export function readEInvoiceSettings(sqlite: Database.Database): EInvoiceSettings {
  const row = sqlite.prepare(`
    SELECT enabled, asp_provider_key, asp_environment, specification_version, endpoint_identifier,
      legal_registration_type, legal_registration_authority, default_payment_means_code,
      default_payment_bank_account_id, submission_mode, asp_config_json, start_date, seller_tin
    FROM business_einvoice_settings WHERE id = 'default'
  `).get() as Record<string, string | number | null> | undefined;
  if (!row) return DEFAULTS;
  return {
    enabled: Boolean(row.enabled),
    aspProviderKey: (row.asp_provider_key as string | null) ?? null,
    aspEnvironment: (row.asp_environment as EInvoiceEnvironment) ?? "disabled",
    specificationVersion: CURRENT_PINT_AE_VERSION,
    endpointIdentifier: (row.endpoint_identifier as string | null) ?? null,
    sellerTin: (row.seller_tin as string | null) ?? null,
    legalRegistrationType: (row.legal_registration_type as string | null) ?? null,
    legalRegistrationAuthority: (row.legal_registration_authority as string | null) ?? null,
    defaultPaymentMeansCode: (row.default_payment_means_code as string | null) ?? null,
    defaultPaymentBankAccountId: (row.default_payment_bank_account_id as string | null) ?? null,
    submissionMode: (row.submission_mode as EInvoiceSettings["submissionMode"]) ?? "manual",
    startDate: (row.start_date as string | null) ?? null,
    aspConfig: parseConfig(row.asp_config_json as string | null),
  };
}

/** The one answer to "is e-invoicing on?": posting makes e-invoices, and the app shows them and asks for their details. */
export function eInvoicingActive(settings: EInvoiceSettings) {
  return settings.enabled && settings.aspEnvironment !== "disabled";
}

/** The same for a page: while it is off, here or for the whole account, no form, list or setting outside of E-invoicing mentions it. */
export function eInvoicingOn(businessId: string, userId: string): boolean {
  return eInvoicingActive(getEInvoiceSettings(businessId, userId)) && eInvoicingAllowedForAccount(businessId);
}

export function getEInvoiceSettings(businessId: string, userId: string): EInvoiceSettings {
  return readEInvoiceSettings(getBusinessDb(businessId, userId).sqlite);
}

const optionalText = (max: number) => z.string().trim().max(max).optional().transform((value) => value || null);

export const eInvoiceSettingsInputSchema = z.object({
  enabled: z.boolean(),
  // Phase 1 has only the mock provider; sandbox and production arrive with a real adapter.
  aspEnvironment: z.enum(["disabled", "mock"]),
  submissionMode: z.enum(["manual", "auto_on_post"]),
  startDate: z.string().trim().optional().transform((value) => value || null).refine((value) => value === null || Boolean(validIsoDate(value)), "Enter a valid date."),
  mockScenario: z.string().trim().max(40).optional(),
  legalRegistrationType: z.union([z.enum(SELLER_REGISTRATION_TYPE_CODES), z.literal("")]).optional().transform((value) => value || null),
  legalRegistrationAuthority: optionalText(120),
  defaultPaymentMeansCode: z.union([z.enum(PAYMENT_MEANS_CODE_VALUES), z.literal("")]).optional().transform((value) => value || null),
  defaultPaymentBankAccountId: optionalText(64),
  endpointIdentifier: z.string().trim().max(20).optional()
    .transform((value) => value?.replace(/\s+/g, "") || null)
    .refine((value) => value === null || /^1\d{9}$/.test(value), "Enter 10 digits starting with 1 (a TIN)."),
  sellerTin: z.string().trim().max(20).optional()
    .transform((value) => value?.replace(/[\s-]+/g, "") || null)
    .refine((value) => value === null || /^1\d{9}$/.test(value), "A TIN is 10 digits starting with 1."),
}).superRefine((value, context) => {
  if (value.enabled && value.aspEnvironment === "disabled") {
    context.addIssue({ code: "custom", path: ["aspEnvironment"], message: "Choose an environment to enable e-invoicing." });
  }
});
export type EInvoiceSettingsInput = z.input<typeof eInvoiceSettingsInputSchema>;

/**
 * Leaving a test environment (mock/sandbox) resets that environment's
 * documents to Ready under the new one, keeping their attempt log
 * (plan 6.2 step 10). Production statuses are never reset (DB trigger too).
 */
function resetDocumentsForEnvironmentChange(sqlite: Database.Database, from: EInvoiceEnvironment, to: EInvoiceEnvironment, now = new Date()) {
  if (from === to) return { reset: 0, moved: 0 };
  const nowIso = now.toISOString();
  let reset = 0;
  if (from === "mock" || from === "sandbox") {
    reset = sqlite.prepare(`
      UPDATE einvoice_documents
      SET status = 'Ready', environment = ?, attempt_count = 0, next_attempt_at = NULL, lease_until = NULL,
        provider_key = NULL, provider_environment = NULL, provider_document_id = NULL, exchange_status = NULL, reporting_status = NULL,
        rejection_stage = NULL, submitted_at = NULL, accepted_at = NULL, rejected_at = NULL,
        last_error = NULL, updated_at = ?
      WHERE environment = ? AND status IN ('Queued', 'Submitting', 'Submitted', 'Accepted', 'Rejected', 'Failed', 'Held')
    `).run(to, nowIso, from).changes;
    sqlite.prepare(`
      UPDATE background_jobs SET status = 'dead', last_error = 'Cancelled: e-invoicing environment changed', updated_at = ?, finished_at = ?
      WHERE kind LIKE 'einvoice.%' AND status IN ('pending', 'running', 'failed')
    `).run(nowIso, nowIso);
  }
  const moved = sqlite.prepare(`
    UPDATE einvoice_documents SET environment = ?, updated_at = ?
    WHERE environment = ? AND status IN ('NotApplicable', 'NeedsData', 'Ready')
  `).run(to, nowIso, from).changes;
  return { reset, moved };
}

export function saveEInvoiceSettings(businessId: string, userId: string, input: EInvoiceSettingsInput) {
  assertMutationPermission(businessId, userId, "einvoicing", "configure");
  const data = eInvoiceSettingsInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const previous = readEInvoiceSettings(sqlite);
  if (data.defaultPaymentBankAccountId) {
    const bank = sqlite.prepare("SELECT id FROM bank_accounts WHERE id = ? AND is_active = 1").get(data.defaultPaymentBankAccountId);
    if (!bank) throw new Error("Choose an active bank account.");
  }
  const environment: EInvoiceEnvironment = data.enabled ? data.aspEnvironment : "disabled";
  const config = { ...previous.aspConfig, mockScenario: data.mockScenario || previous.aspConfig.mockScenario || "accepted" };
  const now = new Date();
  let resetResult = { reset: 0, moved: 0 };
  sqlite.transaction(() => {
    sqlite.prepare(`
      UPDATE business_einvoice_settings
      SET enabled = ?, asp_environment = ?, asp_provider_key = ?, submission_mode = ?, legal_registration_type = ?,
        legal_registration_authority = ?, default_payment_means_code = ?, default_payment_bank_account_id = ?,
        endpoint_identifier = ?, seller_tin = ?, asp_config_json = ?, start_date = ?, specification_version = ?, updated_at = ?
      WHERE id = 'default'
    `).run(
      data.enabled ? 1 : 0, environment, environment === "mock" ? "mock" : previous.aspProviderKey, data.submissionMode,
      data.legalRegistrationType, data.legalRegistrationAuthority, data.defaultPaymentMeansCode, data.defaultPaymentBankAccountId,
      data.endpointIdentifier, data.sellerTin, JSON.stringify(config), data.startDate, CURRENT_PINT_AE_VERSION, now.toISOString(),
    );
    resetResult = resetDocumentsForEnvironmentChange(sqlite, previous.aspEnvironment, environment, now);
    // After the reset, which cancels e-invoice jobs: check again with the new settings, and list earlier documents from the start date.
    if (data.enabled) queueRefresh(sqlite, now);
  }).immediate();
  if (data.enabled) kickBackgroundRunner(businessId);
  const changes: string[] = [];
  if (previous.enabled !== data.enabled) changes.push(data.enabled ? "enabled" : "disabled");
  if (previous.aspEnvironment !== environment) changes.push(`environment ${previous.aspEnvironment} → ${environment}`);
  if (previous.submissionMode !== data.submissionMode) changes.push(`sending ${data.submissionMode === "manual" ? "by hand" : "when posting"}`);
  if ((previous.endpointIdentifier ?? null) !== data.endpointIdentifier) changes.push(data.endpointIdentifier ? `electronic address ${data.endpointIdentifier}` : "electronic address cleared");
  if ((previous.sellerTin ?? null) !== data.sellerTin) changes.push(data.sellerTin ? `TIN ${data.sellerTin}` : "TIN cleared");
  if (previous.startDate !== data.startDate) changes.push(`starts ${data.startDate ?? "with new documents"}`);
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "einvoice_settings",
    entityId: "default",
    summary: `Updated e-invoicing settings${changes.length ? ` (${changes.join(", ")})` : ""}${resetResult.reset ? `; ${resetResult.reset} practice document(s) ready to send again` : ""}`,
    details: { ...data, environment, reset: resetResult.reset },
    sqlite,
  });
  return resetResult;
}
