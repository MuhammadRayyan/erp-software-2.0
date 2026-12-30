import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { READY_MADE_BANK_ID } from "@/core/db/business-migrations";
import { getBusinessAccess, hasAccountFeature, hasActionPermission, type ModuleKey } from "@/core/permissions/permissions";
import { vatAnswered } from "@/modules/tax/vat-answer";
import { listPreferences, upsertPreferences } from "@/modules/preferences/preference-service";

/**
 * "Get started" on the Overview of a new business. Every step is detected from
 * the business's own data, so it ticks itself off as the user works. It never
 * blocks anything, goes away by itself when all is done, and can be hidden
 * (and brought back from Help).
 */
const SETUP_CHECKLIST_PREF = "setup.checklist";

export interface SetupStep {
  key: "company" | "bank" | "customer" | "invoice" | "email" | "logo";
  title: string;
  /** Business-relative path. */
  path: string;
  done: boolean;
}

export interface SetupChecklist {
  steps: SetupStep[];
  doneCount: number;
  complete: boolean;
}

export function getSetupChecklist(businessId: string, userId: string): SetupChecklist {
  const { sqlite } = getBusinessDb(businessId, userId);
  const has = (sql: string, ...params: unknown[]) => Boolean(sqlite.prepare(`${sql} LIMIT 1`).get(...params));
  const may = (module: ModuleKey) => hasActionPermission(businessId, userId, module, "view");

  const steps: SetupStep[] = [
    {
      key: "company",
      title: "Business details and VAT",
      path: "/settings/get-started",
      done: vatAnswered(sqlite) && has("SELECT 1 FROM business_profile WHERE id = 'default' AND COALESCE(TRIM(address_line_1), '') <> ''"),
    },
    ...(may("banking") ? [{
      key: "bank" as const,
      title: "Bank account and its balance",
      path: "/banking/accounts/new?type=bank",
      // Not the "Bank" every business starts with, as long as nobody touched it.
      done: has(`SELECT 1 FROM bank_accounts ba WHERE ba.is_cash_account = 0 AND (
        ba.id <> ? OR ba.name <> 'Bank' OR COALESCE(ba.iban, '') <> '' OR EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.account_id = ba.ledger_account_id))`, READY_MADE_BANK_ID),
    }] : []),
    ...(may("sales") ? [
      { key: "customer" as const, title: "First customer", path: "/customers/new", done: has("SELECT 1 FROM customers") },
      { key: "invoice" as const, title: "First invoice", path: "/sales/invoices/new", done: has("SELECT 1 FROM sales_invoices WHERE document_status = 'posted'") },
    ] : []),
    // Left out while the platform admin has emailing documents off for the account.
    ...(hasAccountFeature(businessId, userId, "email.send_documents") ? [{
      key: "email" as const,
      title: "Your email, to send invoices",
      path: "/settings/email",
      done: has("SELECT 1 FROM email_settings WHERE id = 'default' AND is_active = 1 AND smtp_host IS NOT NULL"),
    }] : []),
    {
      key: "logo",
      title: "Logo",
      path: "/settings/business-profile?tab=branding",
      done: has("SELECT 1 FROM business_profile WHERE id = 'default' AND COALESCE(TRIM(logo_url), '') <> ''"),
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  return { steps, doneCount, complete: doneCount === steps.length };
}

/** The list for the Overview, or null: it is for administrators, until everything is done or they hide it. */
export function getStartedFor(businessId: string, userId: string): SetupChecklist | null {
  if (getBusinessAccess(businessId, userId)?.membership.role !== "administrator") return null;
  if (listPreferences(businessId, userId)[SETUP_CHECKLIST_PREF] === "skipped") return null;
  const checklist = getSetupChecklist(businessId, userId);
  return checklist.complete ? null : checklist;
}

const anyEntry = (businessId: string, userId: string, where: string) =>
  Boolean(getBusinessDb(businessId, userId).sqlite.prepare(`SELECT 1 FROM journal_entries WHERE ${where} LIMIT 1`).get());
/** Anything posted besides the opening balances. */
export const hasPostedAnything = (businessId: string, userId: string) => anyEntry(businessId, userId, "source_type <> 'opening_balance'");
export const hasOpeningBalances = (businessId: string, userId: string) => anyEntry(businessId, userId, "source_type = 'opening_balance'");

/** Hides the list for this person; Help shows it again. */
export function hideGetStarted(businessId: string, userId: string) {
  upsertPreferences(businessId, userId, { [SETUP_CHECKLIST_PREF]: "skipped" });
}

export function showGetStarted(businessId: string, userId: string) {
  upsertPreferences(businessId, userId, { [SETUP_CHECKLIST_PREF]: "" });
}
