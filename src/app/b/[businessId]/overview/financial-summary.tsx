import Link from "@/components/ui/link";
import { getTrialBalance } from "@/modules/reports/report-service";
import { formatMoney } from "@/core/format";

export function FinancialSummary({ businessId, userId, currency }: { businessId: string, userId: string, currency: string }) {
  const tb = getTrialBalance(businessId, userId);
  
  const groups: Record<string, typeof tb.accounts> = {
    asset: [],
    liability: [],
    equity: [],
    income: [],
    expense: [],
  };

  for (const acc of tb.accounts) {
    if (groups[acc.type]) {
      groups[acc.type].push(acc);
    }
  }

  const renderGroup = (title: string, type: string, isDebitNormal: boolean) => {
    const accounts = groups[type] || [];
    let total = 0;
    
    const rows = accounts.map(acc => {
      const balance = isDebitNormal ? acc.debitMinor - acc.creditMinor : acc.creditMinor - acc.debitMinor;
      total += balance;
      return { ...acc, balance };
    }).filter(acc => acc.balance !== 0);

    if (rows.length === 0) return null;

    return (
      <div className="mb-6 last:mb-0">
        <h3 className="text-sm font-semibold border-b border-border pb-1.5 mb-2 text-foreground tracking-tight">{title}</h3>
        <div className="space-y-0.5">
          {rows.map(acc => (
            <Link
              key={acc.id}
              href={`/b/${businessId}/reports/general-ledger?accountId=${acc.id}`}
              className="flex justify-between text-[13px] py-1.5 hover:bg-surface-muted/80 px-2 -mx-2 rounded transition-colors group"
              title={`View general ledger for ${acc.name}`}
            >
              <span className="text-muted-foreground group-hover:text-primary transition-colors">{acc.name}</span>
              <span className="font-medium tabular-nums group-hover:text-primary transition-colors">{formatMoney(acc.balance, currency)}</span>
            </Link>
          ))}
          <div className="flex justify-between text-[13px] py-1.5 font-semibold border-t border-border/50 mt-1">
            <span>Total {title}</span>
            <span className="tabular-nums">{formatMoney(total, currency)}</span>
          </div>
        </div>
      </div>
    );
  }

  const hasGroupActivity = (type: string) =>
    (groups[type] || []).some((acc) => acc.debitMinor !== acc.creditMinor);

  const hasBalanceSheetActivity =
    hasGroupActivity("asset") || hasGroupActivity("liability") || hasGroupActivity("equity");
  const hasProfitLossActivity =
    hasGroupActivity("income") || hasGroupActivity("expense");

  return (
    <div className="grid gap-5 lg:grid-cols-2 mt-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <div className="mb-5 flex items-baseline justify-between gap-2">
          <h2 className="font-semibold text-lg">Balance sheet</h2>
          <span className="text-xs text-muted-foreground">Cumulative as of today</span>
        </div>
        {renderGroup("Assets", "asset", true)}
        {renderGroup("Liabilities", "liability", false)}
        {renderGroup("Equity", "equity", false)}
        {!hasBalanceSheetActivity && (
          <p className="py-8 text-center text-sm text-muted-foreground">No balance sheet activity yet.</p>
        )}
      </section>
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <div className="mb-5 flex items-baseline justify-between gap-2">
          <h2 className="font-semibold text-lg">Profit & loss</h2>
          <span className="text-xs text-muted-foreground">All-time cumulative</span>
        </div>
        {renderGroup("Income", "income", false)}
        {renderGroup("Expenses", "expense", true)}
        {!hasProfitLossActivity && (
          <p className="py-8 text-center text-sm text-muted-foreground">No income or expense activity yet.</p>
        )}
      </section>
    </div>
  );
}
