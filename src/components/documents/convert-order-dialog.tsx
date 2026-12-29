"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useDetour } from "@/hooks/use-way-back";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormError } from "@/components/form-error";
import { DialogRoot, DialogTrigger, DialogContent, DialogTitle, DialogClose } from "@/components/ui/dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useOpenedBy } from "@/hooks/use-opened-by";
import { CONVERT } from "@/lib/open-window";
import { toast } from "@/lib/toast";
import { parsePositiveNumber, type AmountBreakdown, type OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import { InvoicingOverview } from "./invoicing-overview";

type Choice = { mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean };

/**
 * "Convert to invoice" on a sales or purchase order, and on a quote without an
 * order: an invoice for what is left (all of it the first time), a percentage, or an
 * amount (excluding or including VAT). Several invoices can be made from one
 * order; their lines can be changed freely, the order counts their totals.
 *  - Sales: `create` makes a draft invoice and the dialog opens it.
 *  - Purchases: `create` gives the bill form's address, filled in with this
 *    part; the supplier's invoice number is entered there before saving.
 */
export function ConvertOrderDialog({
  currencyCode,
  minorUnit,
  amountsIncludeTax,
  amounts,
  preview: previewChoice,
  create,
  submitLabel = "Create draft invoice",
  successMessage,
  initial,
  triggerLabel = "Convert to invoice",
  noun = "order",
  notice,
  open: openFromOutside,
  onOpenChange,
}: {
  currencyCode: string;
  minorUnit: number;
  amountsIncludeTax: boolean;
  amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
  /** What the choice comes to (net, VAT, total), worked out on the server exactly as it will be made. */
  preview: (choice: Choice) => Promise<{ preview?: AmountBreakdown; error?: string }>;
  /** Makes (or prepares) the invoice and gives the page to open. */
  create: (choice: Choice) => Promise<{ href?: string; error?: string }>;
  submitLabel?: string;
  /** Toast once a draft is made (sales); none when only a form opens. */
  successMessage?: string;
  /** The choice the dialog opens with (a pro forma: what it asked for). */
  initial?: Choice;
  triggerLabel?: string;
  /** What the amounts are a part of: "order", "quote" or "pro forma". */
  noun?: string;
  /** Said before anything is chosen, e.g. that the quote has several orders, or an invoice already. */
  notice?: ReactNode;
  /** Opened from a menu: then there is no button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const detour = useDetour();
  const [openHere, setOpen] = useState(false);
  const open = openFromOutside ?? openHere;
  // Once nothing is left (a completed order), a further invoice is an amount above the order.
  const nothingLeft = amounts.remaining.net <= 0;
  // Where the dialog starts each time it opens: the caller's choice, else what is left.
  const start = {
    mode: (nothingLeft && (initial?.mode ?? "remaining") === "remaining" ? "amount" : initial?.mode ?? "remaining") as OrderInvoiceMode,
    percentage: initial?.mode === "percentage" ? initial.value : "",
    amount: initial?.mode === "amount" ? initial.value : "",
    includesVat: initial?.mode === "amount" ? initial.amountIncludesVat : amountsIncludeTax,
  };
  const [mode, setMode] = useState<OrderInvoiceMode>(start.mode);
  const [percentage, setPercentage] = useState(start.percentage);
  const [amount, setAmount] = useState(start.amount);
  const [includesVat, setIncludesVat] = useState(start.includesVat);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ key: string; amounts: AmountBreakdown | null; error?: string } | null>(null);
  const started = amounts.invoiced.total !== 0 || amounts.inDraft.total !== 0;

  useOpenedBy(CONVERT, () => handleOpenChange(true));

  const value = mode === "percentage" ? percentage : mode === "amount" ? amount : "";
  const amountIncludesVat = mode === "amount" && includesVat;
  const valid = mode === "remaining" ? amounts.remaining.net > 0 : parsePositiveNumber(value) !== null;
  const previewKey = `${mode}|${value}|${amountIncludesVat}`;

  // Exactly what the invoice will come to, worked out on the server as it will be created.
  useEffect(() => {
    if (!open || !valid) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void previewChoice({ mode, value, amountIncludesVat }).then((result) => {
        if (!cancelled) setPreview({ key: previewKey, amounts: result.preview ?? null, error: result.error });
      });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, valid, previewChoice, mode, value, amountIncludesVat, previewKey]);
  const shown = valid && preview?.key === previewKey ? preview : null;
  const thisInvoice = shown?.amounts ?? null;
  const aboveRemaining = thisInvoice !== null && mode !== "remaining" && thisInvoice.net > amounts.remaining.net;

  function handleOpenChange(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
    if (next) {
      setMode(start.mode);
      setPercentage(start.percentage);
      setAmount(start.amount);
      setIncludesVat(start.includesVat);
      setError("");
      setPreview(null);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (mode === "remaining" && amounts.remaining.net <= 0) return setError(`Nothing is left to invoice on this ${noun}.`);
    const parsed = parsePositiveNumber(value);
    if (mode === "percentage" && (parsed === null || parsed > 100)) return setError("Enter a percentage between 0 and 100.");
    if (mode === "amount" && parsed === null) return setError("Enter an amount above zero.");
    setPending(true);
    const result = await create({ mode, value, amountIncludesVat });
    if (result.error || !result.href) {
      setPending(false);
      setError(result.error ?? "The invoice could not be created.");
      return;
    }
    if (successMessage) {
      broadcastLiveRefresh();
      toast.success(successMessage);
    }
    // A form to fill in comes back here on Cancel; a finished draft just opens.
    router.push(result.href.includes("/new") ? detour(result.href, "cancel") : result.href);
  }

  return (
    <DialogRoot open={open} onOpenChange={handleOpenChange}>
      {openFromOutside === undefined && (
        <DialogTrigger asChild>
          <Button press permission="create" variant="secondary">
            <RefreshCw className="size-4" /> {triggerLabel}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-w-xl">
        <DialogTitle>{triggerLabel}</DialogTitle>
        <form onSubmit={submit} className="mt-4 space-y-4">
          {/* The live check below already says what is wrong with the input: shown once. */}
          {error && error !== shown?.error && <FormError message={error} />}
          {typeof notice === "string" ? notice && <p className="text-sm text-warning">{notice}</p> : notice}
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
              <Label htmlFor="convert-percentage" required>Percentage of the {noun}</Label>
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
          <InvoicingOverview
            currencyCode={currencyCode}
            minorUnit={minorUnit}
            amounts={amounts}
            thisInvoice={valid ? thisInvoice ?? "pending" : null}
            noun={noun}
          />
          {shown?.error && <p className="text-sm text-danger">{shown.error}</p>}
          {aboveRemaining && <p className="text-sm text-warning">{nothingLeft ? `The ${noun} is fully invoiced: this invoice is above the ${noun}.` : `This is more than what is left on the ${noun}.`}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="secondary">Cancel</Button></DialogClose>
            <Button type="submit" loading={pending}>{submitLabel}</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
