"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormError } from "@/components/form-error";
import { DialogRoot, DialogTrigger, DialogContent, DialogTitle, DialogClose } from "@/components/ui/dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { formatMoney } from "@/core/format";
import { toast } from "@/lib/toast";
import { convertSalesOrderToInvoiceAction } from "./actions";
import { parsePositiveNumber, type OrderInvoiceMode } from "./order-invoicing-math";

/**
 * "Convert to invoice" on a sales order: a draft invoice for what is left of
 * the order (all of it the first time), a percentage of it, or an amount
 * (excluding or including VAT). Several invoices can be made from one order;
 * their lines can be changed freely, the order counts their totals.
 */
export function ConvertOrderDialog({
  businessId,
  orderId,
  currencyCode,
  minorUnit,
  orderedMinor,
  orderTotalMinor,
  amountsIncludeTax,
  invoicedMinor,
  inDraftMinor,
  remainingMinor,
}: {
  businessId: string;
  orderId: string;
  currencyCode: string;
  minorUnit: number;
  /** Net of VAT. */
  orderedMinor: number;
  /** With VAT. */
  orderTotalMinor: number;
  amountsIncludeTax: boolean;
  invoicedMinor: number;
  inDraftMinor: number;
  remainingMinor: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<OrderInvoiceMode>("remaining");
  const [percentage, setPercentage] = useState("");
  const [amount, setAmount] = useState("");
  const [includesVat, setIncludesVat] = useState(amountsIncludeTax);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const started = invoicedMinor > 0 || inDraftMinor > 0;

  const value = mode === "percentage" ? percentage : mode === "amount" ? amount : "";
  const parsed = mode === "remaining" ? null : parsePositiveNumber(value);
  // Preview net of VAT (an amount with VAT is shown net at the order's own VAT share).
  const thisInvoiceMinor = mode === "remaining"
    ? remainingMinor
    : parsed === null ? null
    : mode === "percentage" ? Math.round((orderedMinor * parsed) / 100)
    : includesVat && orderTotalMinor > 0 ? Math.round((parsed * 10 ** minorUnit * orderedMinor) / orderTotalMinor)
    : Math.round(parsed * 10 ** minorUnit);
  const aboveRemaining = thisInvoiceMinor !== null && mode !== "remaining" && thisInvoiceMinor > remainingMinor;
  const money = (minor: number) => formatMoney(minor, currencyCode, minorUnit);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setMode("remaining");
      setPercentage("");
      setAmount("");
      setIncludesVat(amountsIncludeTax);
      setError("");
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (mode === "remaining" && remainingMinor <= 0) return setError("Nothing is left to invoice on this order.");
    if (mode === "percentage" && (parsed === null || parsed > 100)) return setError("Enter a percentage between 0 and 100.");
    if (mode === "amount" && parsed === null) return setError("Enter an amount above zero.");
    setPending(true);
    const result = await convertSalesOrderToInvoiceAction(businessId, orderId, { mode, value, amountIncludesVat: mode === "amount" && includesVat });
    if (result.error || !result.invoiceId) {
      setPending(false);
      setError(result.error ?? "The invoice could not be created.");
      return;
    }
    broadcastLiveRefresh();
    toast.success("Sales invoice created");
    router.push(`/b/${businessId}/sales/invoices/${result.invoiceId}`);
  }

  return (
    <DialogRoot open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button press permission="create" variant="secondary">
          <RefreshCw className="size-4" /> Convert to invoice
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogTitle>Convert to invoice</DialogTitle>
        <form onSubmit={submit} className="mt-4 space-y-4">
          {error && <FormError message={error} />}
          <SegmentedControl
            ariaLabel="How much to invoice"
            size="md"
            value={mode}
            onValueChange={(next) => { setMode(next); setError(""); }}
            options={[
              { value: "remaining", label: started ? "Remaining" : "Full" },
              { value: "percentage", label: "Percentage" },
              { value: "amount", label: "Amount" },
            ]}
          />
          {mode === "percentage" && (
            <div className="space-y-1.5">
              <Label htmlFor="convert-percentage" required>Percentage of the order</Label>
              <div className="flex items-center gap-2">
                <Input id="convert-percentage" inputMode="decimal" autoFocus className="w-32" value={percentage} onChange={(event) => setPercentage(event.target.value)} />
                <span className="text-sm text-muted-foreground">%</span>
              </div>
            </div>
          )}
          {mode === "amount" && (
            <div className="space-y-2">
              <div className="space-y-1.5">
                <Label htmlFor="convert-amount" required>Amount</Label>
                <Input id="convert-amount" inputMode="decimal" autoFocus className="w-48" value={amount} onChange={(event) => setAmount(event.target.value)} />
              </div>
              <CheckboxField label="Amount includes VAT" checked={includesVat} onCheckedChange={(checked) => setIncludesVat(checked === true)} />
            </div>
          )}
          <dl className="space-y-1.5 rounded-md border border-border bg-surface-muted/50 p-3 text-sm">
            <div className="flex justify-between"><dt className="text-muted-foreground">Order excl. VAT</dt><dd className="money">{money(orderedMinor)}</dd></div>
            {invoicedMinor > 0 && <div className="flex justify-between"><dt className="text-muted-foreground">Invoiced</dt><dd className="money">{money(invoicedMinor)}</dd></div>}
            {inDraftMinor > 0 && <div className="flex justify-between"><dt className="text-muted-foreground">In draft</dt><dd className="money">{money(inDraftMinor)}</dd></div>}
            {started && <div className="flex justify-between"><dt className="text-muted-foreground">Remaining</dt><dd className="money">{money(remainingMinor)}</dd></div>}
            <div className="flex justify-between border-t border-border pt-1.5 font-semibold"><dt>This invoice excl. VAT</dt><dd className="money">{thisInvoiceMinor === null ? "—" : money(thisInvoiceMinor)}</dd></div>
          </dl>
          {aboveRemaining && <p className="text-sm text-warning">This is more than the {money(remainingMinor)} left on the order.</p>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="secondary">Cancel</Button></DialogClose>
            <Button type="submit" loading={pending}>Create draft invoice</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
