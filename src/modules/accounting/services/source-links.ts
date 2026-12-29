import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { journalSourceHref } from "../journal-source";

/**
 * Links of ledger rows for one person: null where they lead to a page this
 * person has no right to open (Opening balances is in Settings, payslips are
 * in Payroll), so the row shows plain text instead of a refusal. Asks for each
 * module once, however many rows there are.
 */
export function openableLinks(businessId: string, userId: string) {
  const asked = new Map<string, boolean>();
  const open = (href: string | null) => {
    const scope = href && moduleForBusinessPath(href.split("?")[0])?.module;
    if (!scope) return href;
    if (!asked.has(scope)) asked.set(scope, hasActionPermission(businessId, userId, scope, "view"));
    return asked.get(scope) ? href : null;
  };
  return {
    /** The document an entry was posted by. */
    source: (sourceType: string, sourceId: string) => open(journalSourceHref(businessId, sourceType, sourceId)),
    /** The entry's own page. */
    entry: (entryId: string) => open(`/b/${businessId}/accounting/journal/${entryId}`),
  };
}
