import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { hasAccountFeature } from "@/core/permissions/permissions";
import { listPreferences, upsertPreferences } from "@/modules/preferences/preference-service";

/**
 * The "finish setting up" checklist shown on the Overview of a new business.
 * Every step is detected from the business's own data, so it ticks itself
 * off as the user works. It never blocks anything: it can be hidden for a
 * week or skipped, and brought back from Help.
 */

const SETUP_CHECKLIST_PREF = "setup.checklist";
const LATER_DAYS = 7;

interface SetupStep {
  key: string;
  title: string;
  description: string;
  /** Business-relative path, e.g. "/settings/tax". */
  path: string;
  done: boolean;
  optional?: boolean;
}

type ChecklistVisibility = "visible" | "later" | "skipped";

export interface SetupChecklist {
  steps: SetupStep[];
  doneCount: number;
  requiredCount: number;
  complete: boolean;
  visibility: ChecklistVisibility;
}

function count(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], sql: string): number {
  try {
    return (sqlite.prepare(sql).get() as { n: number } | undefined)?.n ?? 0;
  } catch {
    return 0;
  }
}

function visibilityFrom(raw: string | undefined, now: Date): ChecklistVisibility {
  if (raw === "skipped") return "skipped";
  if (raw?.startsWith("later:")) {
    const until = Date.parse(raw.slice("later:".length));
    if (Number.isFinite(until) && until > now.getTime()) return "later";
  }
  return "visible";
}

export function getSetupChecklist(businessId: string, userId: string, now = new Date()): SetupChecklist {
  const { sqlite } = getBusinessDb(businessId, userId);
  const profile = sqlite
    .prepare("SELECT address_line_1, city, logo_url FROM business_profile WHERE id = 'default'")
    .get() as { address_line_1: string | null; city: string | null; logo_url: string | null } | undefined;
  const tax = sqlite
    .prepare("SELECT trn, created_at, updated_at FROM business_tax_settings WHERE id = 'default'")
    .get() as { trn: string | null; created_at: string; updated_at: string } | undefined;

  const allSteps: SetupStep[] = [
    {
      key: "company",
      title: "Add your company details",
      description: "Legal name and address, shown on invoices and PDFs.",
      path: "/settings/business-profile?tab=contact",
      done: Boolean(profile?.address_line_1?.trim() && profile?.city?.trim()),
    },
    {
      key: "logo",
      title: "Upload your logo",
      description: "Used on PDFs and in email signatures.",
      path: "/settings/business-profile?tab=branding",
      done: Boolean(profile?.logo_url?.trim()),
    },
    {
      key: "vat",
      title: "Set your VAT registration",
      description: "Your TRN, or confirm the business isn't VAT registered.",
      path: "/settings/tax",
      // A TRN, or the VAT settings saved at least once (e.g. "not registered").
      done: Boolean(tax?.trn?.trim()) || Boolean(tax && tax.updated_at > tax.created_at),
    },
    {
      key: "email",
      title: "Connect your email",
      description: "Send invoices and quotes from your own address.",
      path: "/settings/email",
      done: count(sqlite, "SELECT COUNT(*) AS n FROM email_settings WHERE id = 'default' AND is_active = 1 AND smtp_host IS NOT NULL") > 0,
    },
    {
      key: "pdf",
      title: "Choose how your PDFs look",
      description: "Colours, logo position and wording.",
      path: "/settings/document-templates",
      done: count(sqlite, "SELECT COUNT(*) AS n FROM document_templates WHERE is_builtin = 0") > 0,
    },
    {
      key: "customer",
      title: "Add your first customer",
      description: "Then you can create quotes and invoices.",
      path: "/customers/new",
      done: count(sqlite, "SELECT COUNT(*) AS n FROM customers") > 0,
    },
    {
      key: "opening",
      title: "Enter opening balances",
      description: "Only if you're moving from another system.",
      path: "/settings/opening-balances",
      optional: true,
      done: count(sqlite, "SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'opening_balance'") > 0,
    },
  ];
  // No "Connect your email" while the platform admin has emailing documents off for the account.
  const steps = allSteps.filter((step) => step.key !== "email" || hasAccountFeature(businessId, userId, "email.send_documents"));

  const required = steps.filter((step) => !step.optional);
  const doneCount = required.filter((step) => step.done).length;
  const visibility = visibilityFrom(listPreferences(businessId, userId)[SETUP_CHECKLIST_PREF], now);
  return { steps, doneCount, requiredCount: required.length, complete: doneCount === required.length, visibility };
}

/** Hide the checklist for a week. */
export function remindSetupLater(businessId: string, userId: string, now = new Date()) {
  const until = new Date(now.getTime() + LATER_DAYS * 24 * 60 * 60 * 1000);
  upsertPreferences(businessId, userId, { [SETUP_CHECKLIST_PREF]: `later:${until.toISOString()}` });
}

/** Hide the checklist for good (it can be shown again from Help). */
export function skipSetup(businessId: string, userId: string) {
  upsertPreferences(businessId, userId, { [SETUP_CHECKLIST_PREF]: "skipped" });
}

export function showSetupChecklist(businessId: string, userId: string) {
  upsertPreferences(businessId, userId, { [SETUP_CHECKLIST_PREF]: "" });
}
