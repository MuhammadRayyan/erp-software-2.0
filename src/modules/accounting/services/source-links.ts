import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { journalSourceHref } from "../journal-source";
import { PAYROLL_DAY } from "./payroll-privacy";

/**
 * Links of ledger rows for one person: null where they lead to a page this
 * person has no right to open (Opening balances is in Settings, payslips are
 * in Payroll), so the row shows plain text instead of a refusal. Asks for each
 * module once, however many rows there are.
 */
export function openableLinks(businessId: string, userId: string) {
  const asked = new Map<string, boolean>();
  const open = <Href extends string | null>(href: Href): Href | null => {
    const scope = href && moduleForBusinessPath(href.split("?")[0])?.module;
    if (!scope) return href;
    if (!asked.has(scope)) asked.set(scope, hasActionPermission(businessId, userId, scope, "view"));
    return asked.get(scope) ? href : null;
  };
  return {
    open,
    /** The document an entry was posted by. */
    source: (sourceType: string, sourceId: string) => open(journalSourceHref(businessId, sourceType, sourceId)),
    /** The entry's own page. */
    entry: (entryId: string) => (entryId.startsWith(`${PAYROLL_DAY}-`) ? null : open(`/b/${businessId}/accounting/journal/${entryId}`)),
    /** A page of the business by its address, such as `customers/<id>`. */
    page: (path: string) => open(`/b/${businessId}/${path}`),
  };
}
