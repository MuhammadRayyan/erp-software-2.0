"use client";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SaveBar } from "@/components/ui/save-bar";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  changeBaseCurrencyAction,
  deleteExchangeRateAction,
  saveCurrencyAction,
  saveExchangeRateAction,
  saveRealizedFxAccountsAction,
} from "./actions";
import { getBusinessTodayIso } from "@/core/format";
import { Callout } from "@/components/ui/callout";
import { SettingsTabs } from "@/components/settings-tabs";


type Currency = { code: string; name: string; symbol: string | null; minor_unit: number; is_base: number; is_active: number };
type Rate = { id: string; currency_code: string; rate_date: string; rate_to_base: string; source: "Manual" | "CBUAE"; source_reference: string | null };
type Account = { id: string; name: string };

const RATE_SOURCE_OPTIONS = [
  { value: "Manual", label: "Manual" },
  { value: "CBUAE", label: "CBUAE" },
];

export function CurrencySettingsForm({
  businessId, baseCode, baseLocked, isAdmin, currencies, rates, gainAccounts, lossAccounts, gainAccountId, lossAccountId,
}: {
  businessId: string; baseCode: string; baseLocked: boolean; isAdmin: boolean; currencies: Currency[]; rates: Rate[];
  gainAccounts: Account[]; lossAccounts: Account[]; gainAccountId: string; lossAccountId: string;
}) {
  const router = useRouter();
  const today = getBusinessTodayIso();
  const foreign = currencies.filter((currency) => !currency.is_base && currency.is_active);
  const [rate, setRate] = useState({ currencyCode: foreign[0]?.code ?? "USD", rateDate: today, rateToBase: "", source: "Manual" as "Manual" | "CBUAE", sourceReference: "" });
  const [newCurrency, setNewCurrency] = useState({ code: "", name: "", symbol: "", minorUnit: 2, isActive: true });
  const [fxAccounts, setFxAccounts] = useState({ gainAccountId, lossAccountId });
  const [pending, setPending] = useState("");
  const fxDirty = fxAccounts.gainAccountId !== gainAccountId || fxAccounts.lossAccountId !== lossAccountId;
  useUnsavedChanges(fxDirty && isAdmin);
  const [error, setError] = useState("");

  async function run(key: string, action: () => Promise<{ error?: string }>, success: string) {
    setPending(key); setError("");
    const result = await action();
    setPending("");
    if (result.error) return setError(result.error);
    toast.success(success); router.refresh();
  }

  return <div className="space-y-5 max-w-4xl">
    {!isAdmin && <Callout tone="info">Currency settings are read-only for non-Administrators.</Callout>}
    {error && <FormError message={error} />}

    <SettingsTabs ariaLabel="Currency settings sections" tabs={[
      { value: "currencies", label: "Currencies", content: <div className="space-y-4">

      <p className="text-sm text-muted-foreground">The base currency is used by the general ledger. Minor units control authoritative document rounding.</p>
      <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised [contain:layout_paint]">
        <table className="data-table min-w-table-xl"><thead><tr><th>Code</th><th>Name</th><th className="text-right!">Minor units</th><th>Status</th><th className="text-right!">Base</th><th className="text-right!">Actions</th></tr></thead><tbody>
          {currencies.map((currency) => <tr key={currency.code}><td className="font-mono font-semibold">{currency.code}</td><td>{currency.name}</td><td className="money text-right">{currency.minor_unit}</td><td>{currency.is_active ? "Enabled" : "Disabled"}</td><td className="text-right">{currency.is_base ? <span className="font-medium">Current base</span> : <Button size="sm" variant="ghost" loading={pending === `base-${currency.code}`} disabled={!isAdmin || baseLocked || !currency.is_active || (Boolean(pending) && pending !== `base-${currency.code}`)} onClick={() => run(`base-${currency.code}`, () => changeBaseCurrencyAction(businessId, currency.code), `Base currency changed to ${currency.code}.`)}>Make base</Button>}</td><td><div className="flex justify-end gap-1"><Button press permission={"edit"} size="sm" variant="ghost" disabled={!isAdmin || Boolean(pending)} onClick={() => setNewCurrency({ code: currency.code, name: currency.name, symbol: currency.symbol ?? "", minorUnit: currency.minor_unit, isActive: Boolean(currency.is_active) })}>Edit</Button>{!currency.is_base && <Button size="sm" variant="ghost" loading={pending === `toggle-${currency.code}`} disabled={!isAdmin || (Boolean(pending) && pending !== `toggle-${currency.code}`)} onClick={() => run(`toggle-${currency.code}`, () => saveCurrencyAction(businessId, { code: currency.code, name: currency.name, symbol: currency.symbol ?? "", minorUnit: currency.minor_unit, isActive: !currency.is_active }), `${currency.code} ${currency.is_active ? "disabled" : "enabled"}.`)}>{currency.is_active ? "Disable" : "Enable"}</Button>}</div></td></tr>)}
        </tbody></table>
      </div>
      {baseLocked && <p className="text-xs text-muted-foreground">Base-currency changes are locked because accounting activity exists.</p>}
      {isAdmin && <div className="grid gap-3 rounded-lg border border-border bg-surface-raised p-4 sm:grid-cols-2 lg:grid-cols-[90px_1fr_90px_100px_auto]">
        <div><Label htmlFor="currency-code" required>Code</Label><Input id="currency-code" maxLength={3} value={newCurrency.code} onChange={(event) => setNewCurrency((current) => ({ ...current, code: event.target.value.toUpperCase() }))} /></div>
        <div><Label htmlFor="currency-name" required>Name</Label><Input id="currency-name" value={newCurrency.name} onChange={(event) => setNewCurrency((current) => ({ ...current, name: event.target.value }))} /></div>
        <div><Label htmlFor="currency-symbol">Symbol</Label><Input id="currency-symbol" value={newCurrency.symbol} onChange={(event) => setNewCurrency((current) => ({ ...current, symbol: event.target.value }))} /></div>
        <div><Label htmlFor="minor-unit" required>Minor unit</Label><Input id="minor-unit" type="number" min={0} max={6} value={newCurrency.minorUnit} onChange={(event) => setNewCurrency((current) => ({ ...current, minorUnit: Number(event.target.value) }))} /></div>
        <Button permission={"save"} className="self-end" loading={pending === "currency"} disabled={Boolean(pending) && pending !== "currency"} onClick={() => run("currency", () => saveCurrencyAction(businessId, newCurrency), "Currency saved.")}><Plus className="size-4" /> {currencies.some((currency) => currency.code === newCurrency.code) ? "Save currency" : "Add currency"}</Button>
      </div>}
      </div> },
      { value: "rates", label: "Exchange rates", content: <div className="space-y-4">

      <p className="text-sm text-muted-foreground">Convention: {baseCode} units per 1 foreign unit. CBUAE is a manual label in this phase; no rates are downloaded.</p>
      {isAdmin && <div className="grid gap-3 rounded-lg border border-border bg-surface-raised p-4 sm:grid-cols-2 lg:grid-cols-[100px_140px_1fr_120px_1fr_auto]">
        <div><Label htmlFor="rate-currency" required>Currency</Label><Select searchable id="rate-currency" ariaLabel="Currency" value={rate.currencyCode} onValueChange={(value) => setRate((current) => ({ ...current, currencyCode: value }))} options={foreign.map((currency) => ({ value: currency.code, label: currency.code }))} /></div>
        <div><Label htmlFor="rate-date" required>Date</Label><Input id="rate-date" type="date" value={rate.rateDate} onChange={(event) => setRate((current) => ({ ...current, rateDate: event.target.value }))} /></div>
        <div><Label htmlFor="rate-value" required>Rate to {baseCode}</Label><Input id="rate-value" inputMode="decimal" placeholder="3.672500" value={rate.rateToBase} onChange={(event) => setRate((current) => ({ ...current, rateToBase: event.target.value }))} /></div>
        <div><Label htmlFor="rate-source" required>Source</Label><Select id="rate-source" ariaLabel="Source" value={rate.source} onValueChange={(value) => setRate((current) => ({ ...current, source: value as "Manual" | "CBUAE" }))} options={RATE_SOURCE_OPTIONS} /></div>
        <div><Label htmlFor="rate-reference">Reference</Label><Input id="rate-reference" placeholder="Demo / bulletin reference" value={rate.sourceReference} onChange={(event) => setRate((current) => ({ ...current, sourceReference: event.target.value }))} /></div>
        <Button permission={"save"} className="self-end" loading={pending === "rate"} disabled={(Boolean(pending) && pending !== "rate") || foreign.length === 0} onClick={() => run("rate", () => saveExchangeRateAction(businessId, rate), "Exchange rate saved.")}>Save rate</Button>
      </div>}
      <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised [contain:layout_paint]"><table className="data-table min-w-table-lg"><thead><tr><th>Date</th><th>Currency</th><th>Rate</th><th>Source</th><th>Reference</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
        {rates.length === 0 ? <tr><td colSpan={6} className="text-center text-muted-foreground">No foreign-currency rates yet.</td></tr> : rates.map((entry) => <tr key={entry.id}><td>{entry.rate_date}</td><td className="font-mono">{entry.currency_code}</td><td className="money">1 {entry.currency_code} = {entry.rate_to_base} {baseCode}</td><td>{entry.source}</td><td>{entry.source_reference ?? "—"}</td><td className="text-right"><Button size="icon" variant="ghost" aria-label={`Delete ${entry.currency_code} rate for ${entry.rate_date}`} disabled={!isAdmin || Boolean(pending)} onClick={() => run(`delete-${entry.id}`, () => deleteExchangeRateAction(businessId, entry.id), "Exchange rate deleted.")}><Trash2 className="size-4" /></Button></td></tr>)}
      </tbody></table></div>
      </div> },
      { value: "fx-accounts", label: "FX gain & loss accounts", content: <div className="space-y-4">

      <p className="text-sm text-muted-foreground">Settlement differences post automatically to these base-currency GL accounts.</p>
      <div className="grid gap-4 rounded-lg border border-border bg-surface-raised p-4 sm:grid-cols-2">
        <div><Label htmlFor="fx-gain">Realized FX gain</Label><Select searchable id="fx-gain" ariaLabel="Realized FX gain" disabled={!isAdmin} value={fxAccounts.gainAccountId} onValueChange={(value) => setFxAccounts((current) => ({ ...current, gainAccountId: value }))} options={gainAccounts.map((account) => ({ value: account.id, label: account.name }))} /></div>
        <div><Label htmlFor="fx-loss">Realized FX loss</Label><Select searchable id="fx-loss" ariaLabel="Realized FX loss" disabled={!isAdmin} value={fxAccounts.lossAccountId} onValueChange={(value) => setFxAccounts((current) => ({ ...current, lossAccountId: value }))} options={lossAccounts.map((account) => ({ value: account.id, label: account.name }))} /></div>
      </div>
      {isAdmin && <SaveBar dirty={fxDirty} saving={pending === "accounts"} onSave={() => run("accounts", () => saveRealizedFxAccountsAction(businessId, fxAccounts), "Realized FX accounts saved.")} onDiscard={() => setFxAccounts({ gainAccountId, lossAccountId })} />}
      </div> }
    ]} />

  </div>;
}

