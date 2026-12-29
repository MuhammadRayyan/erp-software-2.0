/**
 * What an account holds: a balance counts up to today, and what is dated ahead
 * is said beside it ("AED 260.00 with later entries", `LaterBalance`). The two
 * sums over ledger lines `jl` with their entry `je`; the query binds `@today`
 * (`getBusinessTodayIso()`).
 */
export const balanceUpToToday = (amountSql: string) => `COALESCE(SUM(CASE WHEN je.date <= @today THEN ${amountSql} END), 0)`;
export const balanceDatedAhead = (amountSql: string) => `COALESCE(SUM(CASE WHEN je.date > @today THEN ${amountSql} END), 0)`;
