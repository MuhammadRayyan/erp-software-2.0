"use client";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import type { ListedCurrency } from "./currency-list";

import { useState } from "react";
import { CircleCheck, CircleSlash, Plus } from "lucide-react";
import { useSavedHere } from "@/hooks/use-way-back";
import { saveAnswer } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { SaveBar } from "@/components/ui/save-bar";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  changeBaseCurrencyAction,
  deleteCurrencyAction,
  deleteExchangeRateAction,
  saveCurrencyAction,
  saveExchangeRateAction,
  saveRealizedFxAccountsAction,
} from "./actions";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { fixedRateOf } from "./rates";
import { SettingsTabs } from "@/components/settings-tabs";


type Currency = { code: string; name: string; symbol: string | null; minor_unit: number; is_base: number; is_active: number };
type Rate = { id: string; currency_code: string; rate_date: string; rate_to_base: string; source: "Manual" | "CBUAE"; source_reference: string | null };
type Account = { id: string; name: string };

export function CurrencySettingsForm({
  businessId, baseCode, baseLocked, isAdmin, currencies, listed, rates, gainAccounts, lossAccounts, gainAccountId, lossAccountId,
}: {
  businessId: string; baseCode: string; baseLocked: boolean; isAdmin: boolean; currencies: Currency[]; listed: ListedCurrency[]; rates: Rate[];
  gainAccounts: Account[]; lossAccounts: Account[]; gainAccountId: string; lossAccountId: string;
}) {
  const savedHere = useSavedHere();
  const today = getBusinessTodayIso();
  const foreign = currencies.filter((currency) => !currency.is_base && currency.is_active);
  const [rate, setRate] = useState({ currencyCode: foreign[0]?.code ?? "USD", rateDate: today, rateToBase: fixedRateOf(foreign[0]?.code ?? "USD", baseCode) ?? "", source: "CBUAE" as const, sourceReference: "" });
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState<{ code: string; name: string; symbol: string; minorUnit: string; isActive: boolean } | null>(null);
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [fxAccounts, setFxAccounts] = useState({ gainAccountId, lossAccountId });
  const [pending, setPending] = useState("");
  const fxDirty = fxAccounts.gainAccountId !== gainAccountId || fxAccounts.lossAccountId !== lossAccountId;
  useUnsavedChanges(fxDirty && isAdmin);
  const [error, setError] = useState("");

  async function run(key: string, action: () => Promise<{ error?: string }>, success: string) {
    setPending(key); setError("");
    const result = await saveAnswer(action());
    setPending("");
    if (result.error) return setError(result.error);
    savedHere(success);
    return true;
  }

  async function add() {
    const currency = listed.find(({ code }) => code === adding);
    if (currency && await run("add", () => saveCurrencyAction(businessId, { ...currency, isActive: true }), `${currency.code} added`)) setAdding("");
  }

  function remove(currency: Currency) {
    ask({
      title: `Delete ${currency.code}?`,
      confirmLabel: "Delete currency",
      tone: "danger",
      onConfirm: async () => { await run(`remove-${currency.code}`, () => deleteCurrencyAction(businessId, currency.code), `${currency.code} deleted`); },
    });
  }

  function removeRate(rate: (typeof rates)[number]) {
    ask({
      title: `Delete the ${rate.currency_code} rate of ${formatDate(rate.rate_date)}?`,
      confirmLabel: "Delete rate",
      tone: "danger",
      onConfirm: async () => { await run(`delete-${rate.id}`, () => deleteExchangeRateAction(businessId, rate.id), "Exchange rate deleted"); },
    });
  }

  return <div className="space-y-5">
    {error && !editing && <FormError message={error} />}

    <SettingsTabs ariaLabel="Currency settings sections" tabs={[
      { value: "currencies", label: "Currencies", content: <div className="space-y-4">

      <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised [contain:layout_paint]">
        <table className="data-table min-w-table-lg"><thead><tr><th>Code</th><th>Name</th><th className="text-right!">Decimals</th><th>Status</th><th className="text-right!">Base</th><th className="text-right!">Actions</th></tr></thead><tbody>
          {currencies.map((currency) => <tr key={currency.code}><td className="font-medium">{currency.code}</td><td>{currency.name}</td><td className="money text-right">{currency.minor_unit}</td><td>{currency.is_active ? "Enabled" : "Disabled"}</td><td className="text-right">{currency.is_base ? <span className="font-medium">Base currency</span> : <Button size="sm" variant="ghost" loading={pending === `base-${currency.code}`} disabled={!isAdmin || baseLocked || !currency.is_active || (Boolean(pending) && pending !== `base-${currency.code}`)} onClick={() => run(`base-${currency.code}`, () => changeBaseCurrencyAction(businessId, currency.code), `Base currency changed to ${currency.code}`)}>Make base</Button>}</td><td><ListRowActions name={currency.code} canEdit={isAdmin} reserveMenuSpace={isAdmin} canDelete={isAdmin && !currency.is_base} onDelete={() => remove(currency)} disabled={Boolean(pending)} onEdit={() => { setError(""); setEditing({ code: currency.code, name: currency.name, symbol: currency.symbol ?? "", minorUnit: String(currency.minor_unit), isActive: Boolean(currency.is_active) }); }} menu={isAdmin && !currency.is_base ? <DropdownMenuItem permission="edit" onSelect={() => run(`toggle-${currency.code}`, () => saveCurrencyAction(businessId, { code: currency.code, name: currency.name, symbol: currency.symbol ?? "", minorUnit: currency.minor_unit, isActive: !currency.is_active }), `${currency.code} ${currency.is_active ? "disabled" : "enabled"}`)}>{currency.is_active ? <><CircleSlash className="size-4 text-muted-foreground" /> Disable</> : <><CircleCheck className="size-4 text-muted-foreground" /> Enable</>}</DropdownMenuItem> : null} /></td></tr>)}
        </tbody></table>
      </div>
      {baseLocked && <p className="text-xs text-muted-foreground">The base currency can’t be changed once you have transactions.</p>}
      {isAdmin && <div className="flex max-w-lg items-end gap-3">
        <div className="min-w-0 flex-1"><Label htmlFor="currency-code">Currency</Label><Select searchable id="currency-code" ariaLabel="Currency" value={adding} onValueChange={setAdding} options={[...(adding ? [] : [{ value: "", label: "Choose…" }]), ...listed.filter(({ code }) => !currencies.some((currency) => currency.code === code)).map(({ code, name }) => ({ value: code, label: name === code ? code : `${code} — ${name}` }))]} /></div>
        <Button permission="save" loading={pending === "add"} disabled={!adding || Boolean(pending)} onClick={add}><Plus className="size-4" /> Add currency</Button>
      </div>}
      </div> },
      { value: "rates", label: "Exchange rates", content: <div className="space-y-4">

      {isAdmin && <div className="grid gap-3 rounded-lg border border-border bg-surface-raised p-4 sm:grid-cols-2 lg:grid-cols-[100px_140px_1fr_1fr_auto]">
        <div><Label htmlFor="rate-currency" required>Currency</Label><Select searchable id="rate-currency" ariaLabel="Currency" value={rate.currencyCode} onValueChange={(value) => setRate((current) => ({ ...current, currencyCode: value, rateToBase: fixedRateOf(value, baseCode) ?? "" }))} options={foreign.map((currency) => ({ value: currency.code, label: currency.code }))} /></div>
        <div><Label htmlFor="rate-date" required>Date</Label><Input id="rate-date" type="date" value={rate.rateDate} onChange={(event) => setRate((current) => ({ ...current, rateDate: event.target.value }))} /></div>
        <div><div className="flex items-center gap-1.5"><Label htmlFor="rate-value" required>Rate to {baseCode}</Label><InfoTip label="About rate">How many {baseCode} one unit of the currency is worth, e.g. 3.6725 {baseCode} for 1 USD. Use the Central Bank rate of that day; a document takes the newest one up to its own date.</InfoTip></div><Input id="rate-value" inputMode="decimal" value={rate.rateToBase} onChange={(event) => setRate((current) => ({ ...current, rateToBase: event.target.value }))} /></div>
        <div><Label htmlFor="rate-reference">Reference</Label><Input id="rate-reference" value={rate.sourceReference} onChange={(event) => setRate((current) => ({ ...current, sourceReference: event.target.value }))} /></div>
        <Button permission={"save"} className="self-end" loading={pending === "rate"} disabled={(Boolean(pending) && pending !== "rate") || foreign.length === 0} onClick={() => run("rate", () => saveExchangeRateAction(businessId, rate), "Exchange rate saved")}>Save rate</Button>
      </div>}
      <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised [contain:layout_paint]"><table className="data-table min-w-table-lg"><thead><tr><th>Date</th><th>Currency</th><th>Rate</th><th>Source</th><th>Reference</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
        {rates.length === 0 ? <tr><td colSpan={6} className="text-center text-muted-foreground">No foreign-currency rates yet.</td></tr> : rates.map((entry) => <tr key={entry.id}><td>{formatDate(entry.rate_date)}</td><td>{entry.currency_code}</td><td className="money">1 {entry.currency_code} = {entry.rate_to_base} {baseCode}</td><td>{entry.source === "CBUAE" ? "Central Bank" : "By hand"}</td><td>{entry.source_reference ?? "—"}</td><td><ListRowActions name={`${entry.currency_code} rate for ${entry.rate_date}`} canDelete={isAdmin} disabled={Boolean(pending)} onDelete={() => removeRate(entry)} /></td></tr>)}
      </tbody></table></div>
      </div> },
      { value: "fx-accounts", label: "Exchange gain & loss", content: <div className="space-y-4">

      <div className="grid gap-4 rounded-lg border border-border bg-surface-raised p-4 sm:grid-cols-2">
        <div><div className="flex items-center gap-1.5"><Label htmlFor="fx-gain">Exchange gain account</Label><InfoTip label="About exchange gain and loss">When a foreign-currency payment is worth more or less than its invoice because the rate moved, the difference goes to these accounts.</InfoTip></div><Select searchable id="fx-gain" ariaLabel="Exchange gain account" disabled={!isAdmin} value={fxAccounts.gainAccountId} onValueChange={(value) => setFxAccounts((current) => ({ ...current, gainAccountId: value }))} options={gainAccounts.map((account) => ({ value: account.id, label: account.name }))} /></div>
        <div><Label htmlFor="fx-loss">Exchange loss account</Label><Select searchable id="fx-loss" ariaLabel="Exchange loss account" disabled={!isAdmin} value={fxAccounts.lossAccountId} onValueChange={(value) => setFxAccounts((current) => ({ ...current, lossAccountId: value }))} options={lossAccounts.map((account) => ({ value: account.id, label: account.name }))} /></div>
      </div>
      {isAdmin && <SaveBar dirty={fxDirty} saving={pending === "accounts"} onSave={() => run("accounts", () => saveRealizedFxAccountsAction(businessId, fxAccounts), "Exchange gain and loss accounts saved")} onDiscard={() => setFxAccounts({ gainAccountId, lossAccountId })} />}
      </div> }
    ]} />

    <DialogRoot open={editing !== null} onOpenChange={(isOpen) => !isOpen && setEditing(null)}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Edit {editing?.code}</DialogTitle>
        {editing && <div className="mt-5 space-y-4">
          <div className="space-y-1.5"><Label htmlFor="currency-name" required>Name</Label><Input id="currency-name" value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} /></div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5"><Label htmlFor="currency-symbol">Symbol</Label><Input id="currency-symbol" value={editing.symbol} onChange={(event) => setEditing({ ...editing, symbol: event.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="minor-unit" required>Decimals</Label><Input id="minor-unit" type="number" inputMode="numeric" value={editing.minorUnit} onChange={(event) => setEditing({ ...editing, minorUnit: event.target.value })} /></div>
          </div>
          {error && <FormError message={error} />}
          <div className="flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button permission="save" loading={pending === "currency"} onClick={async () => { if (await run("currency", () => saveCurrencyAction(businessId, editing), "Currency saved")) setEditing(null); }}>Save changes</Button></div>
        </div>}
      </DialogContent>
    </DialogRoot>
    {confirmDialog}
  </div>;
}

