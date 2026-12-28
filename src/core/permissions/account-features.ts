/**
 * Account features (system v13). Pure and client-safe.
 *
 * A feature is a part of the product the platform admin can switch off for a
 * whole account (every business it owns, everyone in them, administrators and
 * the visiting platform admin included), on top of the account's modules.
 * Roles never see features: a feature that is on is used with the rights of
 * its module (see `module` below).
 *
 * The list lives here in code; an account stores only what differs from the
 * defaults, in `user.account_features_json` on the account holder's row (for
 * example `{"email.send_documents": false}`). So a new feature, including a
 * vertical one only some accounts get, needs no migration: add it here with
 * `defaultOn: false` and switch it on for those accounts.
 *
 * Switching a feature off hides it and refuses it on the server; data it made
 * (stored print fields, advanced layouts, sent emails) is kept and is used
 * again when it is switched back on.
 */
import type { ModuleKey } from "./module-access";

export type AccountFeatureDefinition = {
  key: string;
  label: string;
  /** The module it belongs to: shown under that module in the platform admin, and off while that module is off. */
  module?: ModuleKey;
  /** Where it is listed when it has no module. */
  group?: string;
  /** Existing features default to on so no account changes when one is added; new vertical features default to off. */
  defaultOn: boolean;
};

export const ACCOUNT_FEATURES = [
  { key: "pdf.print_fields", label: "Print fields on each document", group: "PDFs", defaultOn: true },
  // The server refuses custom HTML templates; the Advanced editor itself is
  // hidden only, since its layouts save in the same shape as Simple ones (and
  // stay editable in Simple).
  { key: "pdf.advanced_editor", label: "Advanced PDF editor and HTML templates", group: "PDFs", defaultOn: true },
  { key: "email.send_documents", label: "Email documents", group: "Email", defaultOn: true },
  { key: "purchases.bill_scanning", label: "Scan bills with AI", module: "purchases", defaultOn: true },
  // Off hides the Attachments tab and refuses attaching and removing; the files are kept.
  { key: "sales.attachments", label: "Attachments", module: "sales", defaultOn: true },
  { key: "purchases.attachments", label: "Attachments", module: "purchases", defaultOn: true },
  { key: "inventory.attachments", label: "Attachments", module: "inventory", defaultOn: true },
  { key: "accounting.attachments", label: "Attachments", module: "accounting", defaultOn: true },
  { key: "payroll.attachments", label: "Attachments", module: "payroll", defaultOn: true },
] as const satisfies readonly AccountFeatureDefinition[];

export type AccountFeatureKey = (typeof ACCOUNT_FEATURES)[number]["key"];
export type AccountFeatures = Record<AccountFeatureKey, boolean>;
export type AccountFeatureOverrides = Partial<Record<AccountFeatureKey, boolean>>;

export const accountFeatureKeys: readonly AccountFeatureKey[] = ACCOUNT_FEATURES.map((feature) => feature.key);

export function isAccountFeatureKey(value: unknown): value is AccountFeatureKey {
  return typeof value === "string" && (accountFeatureKeys as readonly string[]).includes(value);
}

export function getAccountFeatureDefinition(key: AccountFeatureKey): AccountFeatureDefinition {
  return ACCOUNT_FEATURES.find((feature) => feature.key === key)!;
}

/** Every feature at its default. */
export function defaultAccountFeatures(): AccountFeatures {
  return Object.fromEntries(ACCOUNT_FEATURES.map((feature) => [feature.key, feature.defaultOn])) as AccountFeatures;
}

/** Every feature on: platform admins' own businesses and businesses without an owner. */
export function allAccountFeatures(): AccountFeatures {
  return Object.fromEntries(ACCOUNT_FEATURES.map((feature) => [feature.key, true])) as AccountFeatures;
}

/** The stored overrides; unknown keys and anything that is not true/false are ignored. */
export function parseAccountFeatureOverrides(value: string | null | undefined): AccountFeatureOverrides {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: AccountFeatureOverrides = {};
    for (const [key, enabled] of Object.entries(parsed as Record<string, unknown>)) {
      if (isAccountFeatureKey(key) && typeof enabled === "boolean") result[key] = enabled;
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * The account's features: defaults, then its overrides. A feature of a module
 * the account does not have is off.
 */
export function resolveAccountFeatures(
  value: string | null | undefined,
  allowedModules?: readonly ModuleKey[],
): AccountFeatures {
  const features = { ...defaultAccountFeatures(), ...parseAccountFeatureOverrides(value) };
  if (allowedModules) {
    for (const feature of ACCOUNT_FEATURES as readonly AccountFeatureDefinition[]) {
      if (feature.module && !allowedModules.includes(feature.module)) features[feature.key as AccountFeatureKey] = false;
    }
  }
  return features;
}

/**
 * What to store for `features`: only what differs from the defaults, or null
 * when nothing does (every account before v13 is null).
 */
export function accountFeatureOverridesJson(features: Partial<Record<string, boolean>>): string | null {
  const defaults = defaultAccountFeatures();
  const overrides: AccountFeatureOverrides = {};
  for (const key of accountFeatureKeys) {
    const enabled = features[key];
    if (typeof enabled === "boolean" && enabled !== defaults[key]) overrides[key] = enabled;
  }
  return Object.keys(overrides).length ? JSON.stringify(overrides) : null;
}

/** Message of the error a server check throws when a feature is off. */
export const ACCOUNT_FEATURE_OFF_MESSAGE = "This isn't turned on for your account. Contact your platform administrator.";
