/**
 * Plans and account state (SaaS groundwork, system v12). Pure and client-safe:
 * the access checks and the business shell read the account state from here.
 *
 * Every account is on Custom for now (owner decision 2026-12-18, system v15):
 * the platform admin sets each account's limits and modules by hand and there
 * is no plan to choose. The other plans, trials and the trial's document cap
 * stay here as groundwork: nothing puts an account on them today.
 *
 * An account is still the account holder's user row (`user.plan_key`,
 * `user.trial_ends_at`, `user.account_status`, next to `max_businesses`,
 * `max_users` and `allowed_modules_json`). The fields are named so they can
 * move to an `accounts` table later unchanged.
 */
import { formatDate, getBusinessDateIso } from "@/core/format";
import { moduleKeys, type ModuleKey } from "@/core/permissions/module-access";

export const PLAN_KEYS = ["trial", "solo", "business", "plus", "custom"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const ACCOUNT_STATUSES = ["active", "trialing", "read_only"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export type PlanDefinition = {
  key: PlanKey;
  label: string;
  /** null on Custom: the platform admin sets the limits by hand. */
  maxBusinesses: number | null;
  /** Team members besides the owner (the existing `max_users` limit). */
  maxUsers: number | null;
  /** null = every module (Custom: whatever the admin chose). */
  modules: readonly ModuleKey[] | null;
  /** Most documents of each capped type (see account-limits.ts); null = no cap. */
  documentCapPerType: number | null;
};

const SOLO_MODULES = ["sales", "purchases", "banking", "accounting", "reports", "settings"] as const satisfies readonly ModuleKey[];

export const PLANS: Record<PlanKey, PlanDefinition> = {
  trial: {
    key: "trial",
    label: "Trial",
    maxBusinesses: 1,
    maxUsers: 2,
    modules: moduleKeys.filter((m) => m !== "payroll"),
    documentCapPerType: 50,
  },
  solo: { key: "solo", label: "Solo", maxBusinesses: 1, maxUsers: 2, modules: SOLO_MODULES, documentCapPerType: null },
  business: {
    key: "business",
    label: "Business",
    maxBusinesses: 2,
    maxUsers: 5,
    // Approvals (maker-checker) are not a module: every plan has them.
    modules: [...SOLO_MODULES, "inventory", "projects", "einvoicing"],
    documentCapPerType: null,
  },
  plus: { key: "plus", label: "Plus", maxBusinesses: 5, maxUsers: 15, modules: null, documentCapPerType: null },
  custom: { key: "custom", label: "Custom", maxBusinesses: null, maxUsers: null, modules: null, documentCapPerType: null },
};

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === "string" && (PLAN_KEYS as readonly string[]).includes(value);
}

/** Unknown or missing keys read as Custom (today's behaviour). */
export function planOf(key: string | null | undefined): PlanDefinition {
  return isPlanKey(key) ? PLANS[key] : PLANS.custom;
}

// ------------------------------------------------------------------ trial dates

/**
 * The last day (YYYY-MM-DD, Dubai) of a trial ending at `trialEndsAt`. A trial
 * runs to the end of its last day in Dubai: `trial_ends_at` is the instant the
 * next Dubai day starts, and at that exact instant the trial has ended.
 */
export function trialLastDay(trialEndsAt: string): string {
  return getBusinessDateIso(new Date(new Date(trialEndsAt).getTime() - 1));
}

function daysBetween(fromIso: string, toIso: string) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

// ------------------------------------------------------------------ account state

export type AccountPlanFields = {
  planKey?: string | null;
  accountStatus?: string | null;
  trialEndsAt?: string | null;
};

export type AccountState = {
  planKey: PlanKey;
  status: AccountStatus;
  isTrial: boolean;
  trialEndsAt: string | null;
  /** Last day of the trial (Dubai), for display. */
  trialLastDay: string | null;
  /** Calendar days left including today (Dubai); 0 once ended. */
  trialDaysLeft: number | null;
  /** No create, edit, post, void, delete, email or import (platform admins excepted). */
  readOnly: boolean;
  readOnlyReason: "trial_ended" | "read_only" | null;
  documentCap: number | null;
};

/** Platform admins, businesses without an owner, and accounts on Custom without a trial. */
export const UNRESTRICTED_ACCOUNT: AccountState = {
  planKey: "custom",
  status: "active",
  isTrial: false,
  trialEndsAt: null,
  trialLastDay: null,
  trialDaysLeft: null,
  readOnly: false,
  readOnlyReason: null,
  documentCap: null,
};

export function resolveAccountState(fields: AccountPlanFields, now: number | Date = Date.now()): AccountState {
  const plan = planOf(fields.planKey);
  const status: AccountStatus = (ACCOUNT_STATUSES as readonly string[]).includes(fields.accountStatus ?? "")
    ? (fields.accountStatus as AccountStatus)
    : "active";
  const isTrial = plan.key === "trial";
  const endsAtMs = isTrial && fields.trialEndsAt ? Date.parse(fields.trialEndsAt) : NaN;
  const hasEnd = Number.isFinite(endsAtMs);
  const nowMs = now instanceof Date ? now.getTime() : now;
  const trialEnded = hasEnd && nowMs >= endsAtMs;
  const lastDay = hasEnd ? trialLastDay(fields.trialEndsAt!) : null;
  const readOnlyReason = status === "read_only" ? "read_only" : trialEnded ? "trial_ended" : null;
  return {
    planKey: plan.key,
    status,
    isTrial,
    trialEndsAt: hasEnd ? new Date(endsAtMs).toISOString() : null,
    trialLastDay: lastDay,
    trialDaysLeft: lastDay ? Math.max(0, daysBetween(getBusinessDateIso(new Date(nowMs)), lastDay) + 1) : null,
    readOnly: readOnlyReason !== null,
    readOnlyReason,
    documentCap: plan.documentCapPerType,
  };
}

export function accountReadOnlyMessage(state: Pick<AccountState, "readOnlyReason" | "trialLastDay">): string {
  if (state.readOnlyReason === "trial_ended" && state.trialLastDay) {
    return `This account is read-only. Your trial ended on ${formatDate(state.trialLastDay, "DD MMM YYYY")}.`;
  }
  return "This account is read-only. Contact your platform administrator.";
}

/** Text of the slim bar in the business shell, or null when there is nothing to say. */
export function accountBannerText(state: AccountState): string | null {
  if (state.readOnlyReason === "trial_ended" && state.trialLastDay) {
    return `Read-only · Trial ended ${formatDate(state.trialLastDay, "DD MMM YYYY")}`;
  }
  if (state.readOnlyReason === "read_only") return "Read-only";
  if (state.isTrial && state.trialDaysLeft !== null) {
    return `Trial · ${state.trialDaysLeft} ${state.trialDaysLeft === 1 ? "day" : "days"} left`;
  }
  if (state.isTrial) return "Trial";
  return null;
}

/** Actions a read-only account keeps: reading and downloading (PDFs, exports, backups). */
export const READ_ONLY_ACTIONS: readonly string[] = ["view", "export"];
