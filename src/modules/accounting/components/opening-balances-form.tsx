"use client";

import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { useMemo, useState } from "react";
import { Scale, CheckCircle2, AlertCircle, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/status-badge";
import { FormError } from "@/components/form-error";
import { formatMoney, getBusinessTodayIso, getCurrencyMinorUnit, minorToDecimalString } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { saveOpeningBalancesAction } from "../actions";
import type { OpeningBalancesData } from "../services/opening-balances-service";
import { InfoTip } from "@/components/ui/info-tip";
import { saveAnswer } from "@/lib/action-result";

export function OpeningBalancesForm({
  businessId,
  initialData,
  currency = "AED",
}: {
  businessId: string;
  initialData: OpeningBalancesData;
  currency?: string;
}) {
  const router = useRouter();
  const minorUnit = getCurrencyMinorUnit(currency);
  const [openingDate, setOpeningDate] = useState<string>(
    initialData.openingDate || getBusinessTodayIso(),
  );
  const [entries, setEntries] = useState<Record<string, { debit: string; credit: string }>>(() => {
    const map: Record<string, { debit: string; credit: string }> = {};
    for (const a of initialData.accounts) {
      map[a.accountId] = {
        debit: a.debitMinor > 0 ? minorToDecimalString(a.debitMinor, currency) : "",
        credit: a.creditMinor > 0 ? minorToDecimalString(a.creditMinor, currency) : "",
      };
    }
    return map;
  });

  const [saved, setSaved] = useState({ openingDate, entries });
  const unfinished = useUnfinished({
    dirty: JSON.stringify({ openingDate, entries }) !== JSON.stringify(saved),
    values: { openingDate, entries },
    restore: (typed) => {
      setOpeningDate(typed.openingDate);
      setEntries(typed.entries);
    },
  });

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>("");

  function updateRow(accountId: string, field: "debit" | "credit", val: string) {
    setEntries((prev) => ({
      ...prev,
      [accountId]: {
        ...prev[accountId],
        [field]: val,
        // If entering debit, clear credit and vice versa
        ...(field === "debit" && val ? { credit: "" } : {}),
        ...(field === "credit" && val ? { debit: "" } : {}),
      },
    }));
  }

  const { totalDebitsMinor, totalCreditsMinor, diffMinor } = useMemo(() => {
    let debits = 0;
    let credits = 0;
    const parseSafe = (val: string) => {
      const trimmed = val.trim();
      if (!trimmed) return 0;
      try {
        return parseCurrencyAmountToMinor(trimmed, minorUnit);
      } catch {
        return 0;
      }
    };
    for (const item of Object.values(entries)) {
      debits += parseSafe(item.debit);
      credits += parseSafe(item.credit);
    }
    return {
      totalDebitsMinor: debits,
      totalCreditsMinor: credits,
      diffMinor: debits - credits,
    };
  }, [entries, minorUnit]);

  const isBalanced = diffMinor === 0;

  async function handleSave() {
    if (!openingDate) {
      setError("Choose the opening balances date.");
      return;
    }

    let payload: Array<{ accountId: string; debitMinor: number; creditMinor: number }>;
    try {
      payload = initialData.accounts.map((a) => {
        const row = entries[a.accountId] || { debit: "", credit: "" };
        const dTrim = row.debit.trim();
        const cTrim = row.credit.trim();
        return {
          accountId: a.accountId,
          debitMinor: dTrim ? parseCurrencyAmountToMinor(dTrim, minorUnit, `${a.name} debit`) : 0,
          creditMinor: cTrim ? parseCurrencyAmountToMinor(cTrim, minorUnit, `${a.name} credit`) : 0,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check the amounts.");
      return;
    }

    setPending(true);
    setError("");

    const res = await saveAnswer(saveOpeningBalancesAction(businessId, openingDate, payload));
    setPending(false);
    if (res.error) {
      setError(res.error);
      return;
    }

    setSaved({ openingDate, entries });
    toast.success(CHANGES_SAVED);
    router.refresh();
  }

  // Group accounts by type
  const grouped = useMemo(() => {
    const map: Record<string, typeof initialData.accounts> = {
      asset: [],
      liability: [],
      equity: [],
      income: [],
      expense: [],
    };
    for (const a of initialData.accounts) {
      if (map[a.type]) map[a.type].push(a);
      else map.asset.push(a);
    }
    return map;
  }, [initialData]);

  const typeLabels: Record<string, string> = {
    asset: "Assets (bank, cash, receivables, inventory, fixed assets)",
    liability: "Liabilities (payables, loans, taxes)",
    equity: "Equity (share capital, retained earnings)",
    income: "Historical income",
    expense: "Historical expenses",
  };

  return (
    <div className="space-y-6">
      <UnfinishedBanner unfinished={unfinished} />
      <div className="data-panel p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-md space-y-1">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="opening-date" required>Opening balances date</Label>
              <InfoTip label="About the opening date">All the balances below are recorded in your books on this date, usually the day before you start using this app.</InfoTip>
            </div>
            <Input
              id="opening-date"
              type="date"
              value={openingDate}
              onChange={(e) => setOpeningDate(e.target.value)}
              className="w-56"
            />
          </div>

          <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-muted/30 p-3 sm:px-4">
            <div className={`flex size-9 items-center justify-center rounded-md ${isBalanced ? "bg-success/10 text-success" : "bg-warning/10 text-warning"}`}>
              <Scale className="size-4" />
            </div>
            <div className="text-xs">
              <div className="flex items-center gap-2 font-medium">
                <span>Debits: {formatMoney(totalDebitsMinor, currency)}</span>
                <span className="text-muted-foreground">•</span>
                <span>Credits: {formatMoney(totalCreditsMinor, currency)}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5">
                {isBalanced ? (
                  <span className="text-success font-medium flex items-center gap-1">
                    <CheckCircle2 className="size-3" /> Balanced
                  </span>
                ) : (
                  <span className="text-warning font-medium flex items-center gap-1">
                    <AlertCircle className="size-3" /> Difference: {formatMoney(Math.abs(diffMinor), currency)} ({diffMinor > 0 ? "more debits" : "more credits"})
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {error && <FormError message={error} />}
      </div>

      <div className="space-y-6">
        {(["asset", "liability", "equity"] as const).map((type) => {
          const list = grouped[type];
          if (!list || list.length === 0) return null;
          return (
            <section key={type} className="data-panel">
              <div className="border-b border-border bg-surface px-4 py-2.5">
                <h2 className="text-sm font-semibold">{typeLabels[type]}</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table min-w-table-md">
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Group</th>
                      <th className="w-40 text-right!">Debit</th>
                      <th className="w-40 text-right!">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((acct) => {
                      const row = entries[acct.accountId] || { debit: "", credit: "" };
                      // Control accounts: customer and supplier balances are entered as invoices
                      // and bills (an old balance here can still be cleared).
                      const control = acct.subtype === "accounts_receivable" || acct.subtype === "accounts_payable";
                      const locked = Boolean(acct.foreignCurrency) || (control && !row.debit.trim() && !row.credit.trim());
                      return (
                        <tr key={acct.accountId}>
                          <td className="font-medium">
                            <span className="inline-flex items-center gap-1.5">
                              {acct.name}
                              {!acct.isActive && <StatusBadge status="inactive" />}
                              {acct.foreignCurrency && <InfoTip label={`About ${acct.name}`}>Typed on the account itself, in {acct.foreignCurrency}.</InfoTip>}
                              {control && (
                                <InfoTip label={`About ${acct.name}`}>
                                  Enter each unpaid invoice with tax No VAT and the full amount; its VAT is already in the balances above.
                                </InfoTip>
                              )}
                              {acct.accountId === "acct-payroll-payable-2200" && (
                                <InfoTip label={`About ${acct.name}`}>Salaries you still owe can only be paid from payslips. Leave this empty, and make their payslips for that month, dated on the opening date.</InfoTip>
                              )}
                            </span>
                          </td>
                          <td className="text-xs text-muted-foreground">{acct.groupName}</td>
                          <td>
                            <Input
                              type="number"
                              aria-label={`${acct.name} debit`}
                              value={row.debit}
                              disabled={locked}
                              onChange={(e) => updateRow(acct.accountId, "debit", e.target.value)}
                              className="text-right tabular-nums text-xs h-8"
                            />
                          </td>
                          <td>
                            <Input
                              type="number"
                              aria-label={`${acct.name} credit`}
                              value={row.credit}
                              disabled={locked}
                              onChange={(e) => updateRow(acct.accountId, "credit", e.target.value)}
                              className="text-right tabular-nums text-xs h-8"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>

      <div data-toast-clear="" className="sticky bottom-0 z-20 flex items-center justify-between border-t border-border bg-surface/95 p-4 backdrop-blur-sm">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {!isBalanced && (
            <span>
              Any difference goes to <strong>Opening Balance Equity</strong> when you save.
            </span>
          )}
        </div>
        <Button permission="edit" onClick={handleSave} disabled={pending}>
          <Save className="size-4" /> Save opening balances
        </Button>
      </div>
    </div>
  );
}
