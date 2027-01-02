import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessTodayIso } from "@/core/format";
import { balanceUpToToday } from "@/modules/accounting/balance-today";
import { BANK_AMOUNT_SQL } from "./bank-currency";

/**
 * What is in each cash box today, in its own currency, by either of its ids:
 * for the line under "Paid from" when more is paid out (`CashShort`). Nothing
 * for people who may not see the accounts. Banks may be overdrawn, so they are
 * left out.
 */
export function cashInHand(businessId: string, userId: string): Record<string, number> {
  if (!hasActionPermission(businessId, userId, "banking", "view")) return {};
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT ba.id, ba.ledger_account_id AS ledgerId, COALESCE((
      SELECT ${balanceUpToToday(BANK_AMOUNT_SQL)} FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' WHERE jl.account_id = ba.ledger_account_id
    ), 0) AS minor
    FROM bank_accounts ba WHERE ba.is_cash_account = 1 AND ba.is_owner = 0
  `).all({ today: getBusinessTodayIso() }) as { id: string; ledgerId: string; minor: number }[];
  return Object.fromEntries(rows.flatMap(({ id, ledgerId, minor }) => [[id, minor], [ledgerId, minor]]));
}
