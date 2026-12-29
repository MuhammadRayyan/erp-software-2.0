import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { CURRENT_ENTRIES_SQL } from "@/modules/banking/bank-currency";

const SCOPES = {
  /** Every entry: trial balance, balance sheet, Overview. */
  all: "1 = 1",
  /** Bank and cash: the cash flow, and the profit and loss on the cash basis. */
  cash: "a.subtype IN ('bank', 'cash')",
  profit: "a.type IN ('income', 'expense')",
  projects: "a.type IN ('income', 'expense') AND jl.project_id IS NOT NULL",
};

/** Whether a report ends today by itself, so what is dated ahead has to be named. */
export const endsToday = (query: { dateFrom?: string; dateTo?: string }) => {
  const today = getBusinessTodayIso();
  return (validIsoDate(query.dateTo) ?? today) === today && (validIsoDate(query.dateFrom) ?? "") <= today;
};

/**
 * How many entries a report leaves out because they are dated after today; 0
 * when another end was chosen. What an edited document posted before cancels
 * out and is not counted.
 */
export function countLaterEntries(businessId: string, userId: string, scope: keyof typeof SCOPES, query: { dateFrom?: string; dateTo?: string; accountId?: string; projectId?: string } = {}): number {
  if (!endsToday(query)) return 0;
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT COUNT(DISTINCT je.id) FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    INNER JOIN accounts a ON a.id = jl.account_id
    WHERE je.status = 'posted' AND je.date > @today AND ${CURRENT_ENTRIES_SQL} AND ${SCOPES[scope]}
      AND (@accountId = '' OR jl.account_id = @accountId) AND (@projectId = '' OR jl.project_id = @projectId)
  `).pluck().get({ today: getBusinessTodayIso(), accountId: query.accountId ?? "", projectId: query.projectId ?? "" }) as number;
}
