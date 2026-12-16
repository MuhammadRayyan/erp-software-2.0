"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Ban, CheckCircle2, Pencil, Send, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import type { PdcRecord } from "./pdc-service";
import { bouncePdcAction, cancelPdcAction, clearPdcAction, deletePdcAction, depositPdcAction } from "./pdc-actions";

type ChequeAction = "deposit" | "clear" | "bounce" | "edit" | "cancel" | "delete";

/** What can be done next, in lifecycle order: deposit → clear or bounce. */
function availableChequeActions(pdc: Pick<PdcRecord, "status" | "isLegacy">): ChequeAction[] {
  if (pdc.status === "held") {
    // Cheques booked to the ledger when received can only be cancelled, not edited or deleted.
    return pdc.isLegacy ? ["deposit", "cancel"] : ["deposit", "edit", "cancel", "delete"];
  }
  if (pdc.status === "deposited") return ["clear", "bounce"];
  return [];
}

const ACTION_META: Record<ChequeAction, { label: string; icon: typeof Send; permission: "edit" | "approve" | "delete"; danger?: boolean }> = {
  edit: { label: "Edit", icon: Pencil, permission: "edit" },
  delete: { label: "Delete", icon: Trash2, permission: "delete", danger: true },
  deposit: { label: "Deposit", icon: Send, permission: "edit" },
  clear: { label: "Clear", icon: CheckCircle2, permission: "approve" },
  bounce: { label: "Bounce", icon: AlertTriangle, permission: "approve", danger: true },
  cancel: { label: "Cancel cheque", icon: Ban, permission: "edit", danger: true },
};

function actionLabel(action: ChequeAction) {
  return ACTION_META[action].label;
}

export function ChequeActions({ businessId, pdc, variant }: { businessId: string; pdc: PdcRecord; variant: "menu" | "buttons" }) {
  const router = useRouter();
  const today = getBusinessTodayIso();
  const actions = availableChequeActions(pdc);
  const [open, setOpen] = useState<ChequeAction | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [date, setDate] = useState(today);
  const [onChequeDate, setOnChequeDate] = useState(true);
  const [reason, setReason] = useState("");

  // The cheque date is offered as the clearing date only when it is a date the
  // cheque could actually have cleared on (not before deposit, not in future).
  const chequeDateClearable = pdc.maturityDate <= today && (!pdc.depositedAt || pdc.maturityDate >= pdc.depositedAt);

  function start(action: ChequeAction) {
    if (action === "edit") {
      router.push(`/b/${businessId}/banking/pdcs/${pdc.id}/edit`);
      return;
    }
    setError("");
    setReason("");
    setOnChequeDate(chequeDateClearable);
    setDate(today);
    setOpen(action);
  }

  async function run() {
    if (!open) return;
    setPending(true);
    setError("");
    const result =
      open === "deposit" ? await depositPdcAction(businessId, pdc.id, date)
      : open === "clear" ? await clearPdcAction(businessId, pdc.id, onChequeDate ? pdc.maturityDate : date)
      : open === "bounce" ? await bouncePdcAction(businessId, pdc.id, reason, date)
      : open === "delete" ? await deletePdcAction(businessId, pdc.id)
      : await cancelPdcAction(businessId, pdc.id);
    setPending(false);
    if ("error" in result && result.error) {
      setError(result.error);
      return;
    }
    const done: Record<ChequeAction, string> = {
      deposit: "deposited",
      clear: "cleared",
      bounce: "recorded as bounced",
      cancel: "cancelled",
      delete: "deleted",
      edit: "saved",
    };
    toast.success(`${pdc.pdcNumber} ${done[open]}`);
    setOpen(null);
    if (open === "delete" && variant === "buttons") router.push(`/b/${businessId}/banking/pdcs`);
    else router.refresh();
  }

  if (actions.length === 0) return null;

  // In a list row, Edit is the row's pencil and the other actions sit in its "⋯" menu.
  const menuActions = actions.filter((action) => action !== "edit");
  const trigger =
    variant === "menu" ? (
      <ListRowActions
        placement="start"
        name={pdc.pdcNumber}
        editHref={`/b/${businessId}/banking/pdcs/${pdc.id}/edit`}
        canEdit={actions.includes("edit")}
        menuWidth="w-44"
        menu={
          menuActions.length > 0
            ? menuActions.map((action) => {
                const meta = ACTION_META[action];
                const Icon = meta.icon;
                return (
                  <DropdownMenuItem
                    key={action}
                    permission={meta.permission}
                    className={meta.danger ? "text-danger focus:text-danger" : undefined}
                    onSelect={() => start(action)}
                  >
                    <Icon className={`size-4 ${meta.danger ? "text-danger" : "text-muted-foreground"}`} /> {actionLabel(action)}
                  </DropdownMenuItem>
                );
              })
            : undefined
        }
      />
    ) : (
      <div className="flex flex-wrap gap-2">
        {actions.map((action, index) => {
          const meta = ACTION_META[action];
          const Icon = meta.icon;
          return (
            <Button
              key={action}
              press
              permission={meta.permission}
              variant={meta.danger ? "danger" : index === 0 ? "primary" : "secondary"}
              onClick={() => start(action)}
            >
              <Icon className="size-4" /> {actionLabel(action)}
            </Button>
          );
        })}
      </div>
    );

  const dateField = (label: string) => (
    <div className="space-y-1.5">
      <Label htmlFor="cheque-action-date" required>{label}</Label>
      <Input id="cheque-action-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
    </div>
  );

  const titles: Record<ChequeAction, string> = {
    deposit: `Deposit ${pdc.pdcNumber}`,
    clear: `Clear ${pdc.pdcNumber}`,
    bounce: `Bounce ${pdc.pdcNumber}`,
    cancel: `Cancel ${pdc.pdcNumber}`,
    delete: `Delete ${pdc.pdcNumber}?`,
    edit: "",
  };
  const dialogAction = open === "cancel" || open === "delete" ? null : open;

  return (
    <>
      {trigger}

      <ConfirmDialog
        open={open === "cancel"}
        onOpenChange={(next) => !next && setOpen(null)}
        title={titles.cancel}
        description={`Cheque ${pdc.chequeNumber} (${formatMoney(pdc.amountMinor, pdc.currencyCode)}) will be marked as cancelled.`}
        confirmLabel="Cancel cheque"
        cancelLabel="Keep cheque"
        tone="danger"
        pending={pending}
        error={error || undefined}
        onConfirm={run}
      />

      <ConfirmDialog
        open={open === "delete"}
        onOpenChange={(next) => !next && setOpen(null)}
        title={titles.delete}
        description={`Cheque ${pdc.chequeNumber} (${formatMoney(pdc.amountMinor, pdc.currencyCode)}) will be removed.`}
        confirmLabel="Delete"
        tone="danger"
        pending={pending}
        error={error || undefined}
        onConfirm={run}
      />

      <DialogRoot open={dialogAction !== null} onOpenChange={(next) => !next && !pending && setOpen(null)}>
        <DialogContent className="max-w-md">
          {dialogAction && <DialogTitle>{titles[dialogAction]}</DialogTitle>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
            className="mt-4 space-y-4"
          >
            {open === "deposit" && dateField("Deposit date")}

            {open === "clear" && (
              <fieldset className="space-y-2.5">
                <legend className="mb-2 text-sm font-medium">Cleared on</legend>
                {chequeDateClearable && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="clear-date" checked={onChequeDate} onChange={() => setOnChequeDate(true)} />
                    Cheque date ({formatDate(pdc.maturityDate)})
                  </label>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="clear-date" checked={!onChequeDate} onChange={() => setOnChequeDate(false)} />
                  Another date
                </label>
                {!onChequeDate && (
                  <Input
                    aria-label="Clearing date"
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                )}
              </fieldset>
            )}

            {open === "bounce" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="bounce-reason" required>Reason</Label>
                  <Input id="bounce-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
                </div>
                {dateField("Bounce date")}
              </>
            )}


            {error && <FormError message={error} />}
            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button press type="button" variant="secondary" disabled={pending} onClick={() => setOpen(null)}>
                Cancel
              </Button>
              {dialogAction && (
                <Button
                  permission={ACTION_META[dialogAction].permission}
                  type="submit"
                  variant={ACTION_META[dialogAction].danger ? "danger" : "primary"}
                  loading={pending}
                >
                  {dialogAction === "clear" ? "Confirm clearing" : dialogAction === "bounce" ? "Confirm bounce" : actionLabel(dialogAction)}
                </Button>
              )}
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
    </>
  );
}
