"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Plus } from "lucide-react";
import { DetailsTable } from "@/components/documents/document-details";
import { FormError } from "@/components/form-error";
import { SearchInput } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { formatDate } from "@/core/format";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import type { DeliveryLinkKind, LinkableDelivery } from "@/modules/documents/engine/delivery-links";
import { addDeliveriesToInvoiceAction, listLinkableDeliveriesAction, removeDeliveryFromInvoiceAction } from "./delivery-link-actions";

const COPY = {
  "delivery-note": { one: "delivery note", many: "delivery notes", add: "Add delivery notes", invoice: "invoice", none: "This customer has no posted delivery notes left to add." },
  "goods-receipt": { one: "goods receipt", many: "goods receipts", add: "Add goods receipts", invoice: "purchase invoice", none: "This supplier has no posted goods receipts left to add." },
} as const;

/** Picks delivery notes for an invoice that is there already (goods receipts for a bill). */
export function AddDeliveriesDialog({ businessId, kind, invoiceId, onClose }: { businessId: string; kind: DeliveryLinkKind; invoiceId: string; onClose: () => void }) {
  const router = useRouter();
  const copy = COPY[kind];
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ text: string; rows: LinkableDelivery[]; more: boolean } | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const text = search.trim();

  // Asked once typing pauses; an answer for older text is dropped.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const result = await listLinkableDeliveriesAction(businessId, kind, invoiceId, text).catch((cause) => ({ rows: undefined, more: false, error: actionErrorMessage(cause, "The list could not be loaded. Try again.") }));
      if (!current) return;
      setError(result.error ?? "");
      setFound({ text, rows: result.rows ?? [], more: result.more ?? false });
    }, text ? 180 : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [businessId, kind, invoiceId, text]);

  const toggle = (id: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function save() {
    setPending(true);
    setError("");
    try {
      const result = await addDeliveriesToInvoiceAction(businessId, kind, invoiceId, [...ticked]);
      if (result.error) return setError(result.error);
      toast.success(`${ticked.size} ${ticked.size === 1 ? copy.one : copy.many} added. The amounts stay as they are.`);
      broadcastLiveRefresh();
      onClose();
      router.refresh();
    } catch (cause) {
      setError(actionErrorMessage(cause, `The ${copy.many} could not be added.`));
    } finally {
      setPending(false);
    }
  }

  const rows = found?.rows ?? [];
  const hasOrders = rows.some((row) => row.orderNumber);
  const hasProjects = rows.some((row) => row.projectName);
  const nothing = found !== null && !found.text && !rows.length;
  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-4" aria-describedby={undefined}>
        <DialogTitle>{copy.add}</DialogTitle>
        {error && <FormError message={error} />}
        {!nothing && <SearchInput value={search} onChange={setSearch} placeholder="" ariaLabel={`Search ${copy.many}`} className="shrink-0 grow-0 basis-auto" />}
        <div className="min-h-0 overflow-y-auto">
          {found === null ? (
            <LoaderCircle className="mx-auto my-6 size-5 animate-spin text-muted-foreground" aria-label="Loading" />
          ) : rows.length === 0 ? (
            error ? null : <p className="py-4 text-sm text-muted-foreground">{nothing ? copy.none : "Nothing found."}</p>
          ) : (
            <DetailsTable className="data-table min-w-table-sm">
              <thead>
                <tr>
                  <th className="w-10"><span className="sr-only">Add</span></th>
                  <th>Number</th>
                  <th>Date</th>
                  {hasOrders && <th>Order</th>}
                  <th>Description</th>
                  {hasProjects && <th>Project</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="cursor-pointer" onClick={() => toggle(row.id)}>
                    <td><Checkbox checked={ticked.has(row.id)} onCheckedChange={() => toggle(row.id)} onClick={(event) => event.stopPropagation()} aria-label={`Add ${row.number}`} /></td>
                    <td className="tabular font-medium">{row.number}</td>
                    <td className="whitespace-nowrap">{formatDate(row.date)}</td>
                    {hasOrders && <td className="tabular">{row.orderNumber ?? "—"}</td>}
                    <td className="max-w-64 truncate" title={row.about}>{row.about || "—"}</td>
                    {hasProjects && <td className="max-w-40 truncate">{row.projectName ?? "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </DetailsTable>
          )}
          {found?.more && <p className="mt-2 text-xs text-muted-foreground">These are the newest {rows.length}. Search to find older ones.</p>}
        </div>
        <div className="flex items-center justify-end gap-2">
          {ticked.size > 0 && <span className="mr-auto text-sm text-muted-foreground">{ticked.size} selected</span>}
          <Button type="button" press variant="ghost" disabled={pending} onClick={onClose}>{nothing ? "Close" : "Cancel"}</Button>
          {!nothing && <Button type="button" permission="edit" disabled={ticked.size === 0} loading={pending} onClick={save}>Save</Button>}
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

/** The button in the Delivery notes (Goods receipts) part of an invoice's Details. */
export function AddDeliveriesButton({ businessId, kind, invoiceId }: { businessId: string; kind: DeliveryLinkKind; invoiceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button press permission="edit" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Plus className="size-4" /> {COPY[kind].add}
      </Button>
      {open && <AddDeliveriesDialog businessId={businessId} kind={kind} invoiceId={invoiceId} onClose={() => setOpen(false)} />}
    </>
  );
}

/** "Remove" on one linked delivery note (goods receipt). */
export function RemoveDeliveryButton({ businessId, kind, invoiceId, delivery }: { businessId: string; kind: DeliveryLinkKind; invoiceId: string; delivery: { id: string; number: string } }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const copy = COPY[kind];
  return (
    <>
      <Button
        press
        permission="edit"
        size="sm"
        variant="ghost"
        aria-label={`Remove ${delivery.number}`}
        onClick={() => ask({
          title: `Take ${delivery.number} off this ${copy.invoice}?`,
          description: `Only the link goes. The ${copy.one} stays and can be added to another ${copy.invoice}.`,
          confirmLabel: "Remove",
          tone: "warning",
          onConfirm: async () => {
            const result = await saveAnswer(removeDeliveryFromInvoiceAction(businessId, kind, invoiceId, delivery.id));
            if (result.error) throw new Error(result.error);
            toast.success(`${delivery.number} taken off`);
            broadcastLiveRefresh();
            router.refresh();
          },
        })}
      >
        Remove
      </Button>
      {dialog}
    </>
  );
}
