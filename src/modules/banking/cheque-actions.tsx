"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useDetour } from "@/hooks/use-way-back";
import { Ban, CheckCircle2, MoreHorizontal, Pencil, Send, Trash2, Undo2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import type { PdcRecord } from "./pdc-service";
import { bouncePdcAction, cancelPdcAction, clearPdcAction, deletePdcAction, depositPdcAction, reopenPdcAction } from "./pdc-actions";
import { saveAnswer } from "@/lib/action-result";

type ChequeAction = "deposit" | "paid" | "unpaid" | "reopen" | "edit" | "cancel" | "delete";

/**
 * What can be done, the next step first (null: it waits, or is done). Only what
 * would work now: the bank pays a cheque on its own date at the earliest.
 */
function chequeSteps({ status, direction, isLegacy, maturityDate }: PdcRecord, today: string): { next: ChequeAction | null; other: ChequeAction[] } {
  const received = direction === "receivable";
  // Cheques booked to the ledger when received can only be cancelled, not edited or deleted.
  const change: ChequeAction[] = isLegacy ? ["cancel"] : ["edit", "cancel", "delete"];
  const paid = maturityDate <= today ? "paid" as const : null;
  if (status === "cleared") return { next: null, other: [] };
  if (status === "cancelled" || (status === "bounced" && !received)) return { next: "reopen", other: [] };
  if (status === "bounced") return { next: "deposit", other: [] };
  if (!received) return { next: paid, other: [...(isLegacy ? [] : ["edit" as const]), "unpaid", ...change.filter((action) => action !== "edit")] };
  return status === "held" ? { next: "deposit", other: change } : { next: paid, other: ["unpaid"] };
}

type StepMeta = { label: string; icon: typeof Send; permission: "edit" | "approve" | "delete"; danger?: boolean; /** What the message says once it is done. */ done: string };

/** Received and issued cheques each in their own words. */
function stepMeta(action: ChequeAction, { status, direction }: Pick<PdcRecord, "status" | "direction">): StepMeta {
  const received = direction === "receivable";
  switch (action) {
    case "deposit": return { label: status === "bounced" ? "Deposit again" : "Deposit", icon: Send, permission: "edit", done: "deposited" };
    case "paid": return received
      ? { label: "Money arrived", icon: CheckCircle2, permission: "approve", done: "recorded as received" }
      : { label: "Paid by the bank", icon: CheckCircle2, permission: "approve", done: "recorded as paid" };
    case "unpaid": return received
      ? { label: "Bounced", icon: Undo2, permission: "approve", done: "recorded as bounced" }
      : { label: "Returned", icon: Undo2, permission: "approve", done: "recorded as returned" };
    case "reopen": return received
      ? { label: "Back to held", icon: Undo2, permission: "edit", done: "is held again" }
      : { label: "Back to issued", icon: Undo2, permission: "edit", done: "is issued again" };
    case "edit": return { label: "Edit", icon: Pencil, permission: "edit", done: "saved" };
    case "cancel": return { label: "Cancel cheque", icon: Ban, permission: "edit", danger: true, done: "cancelled" };
    case "delete": return { label: "Delete", icon: Trash2, permission: "delete", danger: true, done: "deleted" };
  }
}

export function ChequeActions({ businessId, pdc, variant }: { businessId: string; pdc: PdcRecord; variant: "menu" | "buttons" }) {
  const router = useRouter();
  const detour = useDetour();
  const today = getBusinessTodayIso();
  const { next, other } = chequeSteps(pdc, today);
  const meta = (action: ChequeAction) => stepMeta(action, pdc);
  const [open, setOpen] = useState<ChequeAction | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState("");

  function start(action: ChequeAction) {
    if (action === "edit") {
      const href = `/b/${businessId}/banking/pdcs/${pdc.id}/edit`;
      router.push(variant === "buttons" ? href : detour(href, "save"));
      return;
    }
    setError("");
    setReason("");
    // Money moves on the cheque's own date as a rule, unless it was brought to the bank later.
    const afterDeposit = !pdc.depositedAt || pdc.direction === "payable" || pdc.maturityDate >= pdc.depositedAt;
    setDate(action === "paid" && afterDeposit ? pdc.maturityDate : today);
    setOpen(action);
    // Nothing to ask: it only waits again.
    if (action === "reopen") void run(action);
  }

  async function run(action = open) {
    if (!action) return;
    setPending(true);
    setError("");
    const result =
      action === "deposit" ? await saveAnswer(depositPdcAction(businessId, pdc.id, date))
      : action === "paid" ? await saveAnswer(clearPdcAction(businessId, pdc.id, date))
      : action === "unpaid" ? await saveAnswer(bouncePdcAction(businessId, pdc.id, reason, date))
      : action === "reopen" ? await saveAnswer(reopenPdcAction(businessId, pdc.id))
      : action === "delete" ? await saveAnswer(deletePdcAction(businessId, pdc.id))
      : await saveAnswer(cancelPdcAction(businessId, pdc.id));
    setPending(false);
    if ("error" in result && result.error) {
      if (action === "reopen") {
        toast.error(result.error);
        setOpen(null);
      } else setError(result.error);
      return;
    }
    toast.success(`${pdc.pdcNumber} ${meta(action).done}`);
    setOpen(null);
    if (action === "delete" && variant === "buttons") router.push(`/b/${businessId}/banking/pdcs`);
    else router.refresh();
  }

  if (!next && !other.length) return null;

  const item = (action: ChequeAction) => {
    const { label, icon: Icon, permission, danger } = meta(action);
    return (
      <DropdownMenuItem key={action} permission={permission} className={danger ? "text-danger focus:text-danger" : undefined} onSelect={() => start(action)}>
        <Icon className={`size-4 ${danger ? "text-danger" : "text-muted-foreground"}`} /> {label}
      </DropdownMenuItem>
    );
  };
  const button = (action: ChequeAction, look: "primary" | "secondary") => {
    const { label, icon: Icon, permission } = meta(action);
    return (
      <Button key={action} press permission={permission} variant={look} loading={pending && open === action && action === "reopen"} onClick={() => start(action)}>
        <Icon className="size-4" /> {label}
      </Button>
    );
  };

  // The page shows the next step and what stands beside it; the rest is under More.
  const beside = other.filter((action) => action === "edit" || (action === "unpaid" && other.length === 1));
  const more = other.filter((action) => !beside.includes(action));
  const trigger =
    variant === "menu" ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${pdc.pdcNumber}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {[...(next ? [next] : []), ...other].map(item)}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      <div className="flex flex-wrap gap-2">
        {next && button(next, "primary")}
        {beside.map((action) => button(action, "secondary"))}
        {more.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" aria-label="More actions">More <MoreHorizontal className="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {more.filter((action) => !meta(action).danger).map(item)}
              {more.some((action) => !meta(action).danger) && <DropdownMenuSeparator />}
              {more.filter((action) => meta(action).danger).map(item)}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );

  const dateField = (label: string) => (
    <div className="space-y-1.5">
      <Label htmlFor="cheque-action-date" required>{label}</Label>
      <Input id="cheque-action-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
    </div>
  );

  const dialogAction = open === "deposit" || open === "paid" || open === "unpaid" ? open : null;

  return (
    <>
      {trigger}

      <ConfirmDialog
        open={open === "cancel"}
        onOpenChange={(next) => !next && setOpen(null)}
        title={`Cancel ${pdc.pdcNumber}?`}
        description={`Cheque ${pdc.chequeNumber} (${formatMoney(pdc.amountMinor, pdc.currencyCode)}) will be marked as cancelled.`}
        confirmLabel="Cancel cheque"
        cancelLabel="Keep cheque"
        tone="danger"
        pending={pending}
        error={error || undefined}
        onConfirm={() => run()}
      />

      <ConfirmDialog
        open={open === "delete"}
        onOpenChange={(next) => !next && setOpen(null)}
        title={`Delete ${pdc.pdcNumber}?`}
        description={`Cheque ${pdc.chequeNumber} (${formatMoney(pdc.amountMinor, pdc.currencyCode)}) will be removed.`}
        confirmLabel="Delete"
        tone="danger"
        pending={pending}
        error={error || undefined}
        onConfirm={() => run()}
      />

      <DialogRoot open={dialogAction !== null} onOpenChange={(next) => !next && !pending && setOpen(null)}>
        <DialogContent className="max-w-md">
          {dialogAction && <DialogTitle>{meta(dialogAction).label}: {pdc.pdcNumber}</DialogTitle>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
            className="mt-4 space-y-4"
          >
            {open === "unpaid" && (
              <div className="space-y-1.5">
                <Label htmlFor="bounce-reason" required>Reason</Label>
                <Input id="bounce-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
              </div>
            )}
            {dialogAction && dateField("Date")}

            {error && <FormError message={error} />}
            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button press type="button" variant="secondary" disabled={pending} onClick={() => setOpen(null)}>
                Cancel
              </Button>
              {dialogAction && (
                <Button permission={meta(dialogAction).permission} type="submit" loading={pending}>{meta(dialogAction).label}</Button>
              )}
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
    </>
  );
}
