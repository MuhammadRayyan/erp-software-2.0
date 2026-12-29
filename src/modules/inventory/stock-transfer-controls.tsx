"use client";

import { DetourLink } from "@/components/detour-link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, SlidersHorizontal } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { getBusinessTodayIso } from "@/core/format";
import type { ActionKey } from "@/core/permissions/module-access";
import { formatQuantityMicros } from "./inventory-format";
import { createStockTransferAction, deleteStockTransferAction } from "./stock-transfer-actions";
import { saveAnswer } from "@/lib/action-result";

export type TransferLocation = { id: string; code: string; name: string; isActive: boolean; quantityMicros: number };
type TransferItem = { id: string; name: string; unit: string };

const TRANSFER_PERMISSIONS: ActionKey[] = ["create", "post"];

/** Whether stock of the item can leave this location for another one. */
const canLeave = (location: TransferLocation | undefined, locations: TransferLocation[]) =>
  Boolean(location && location.quantityMicros > 0 && locations.some((other) => other.isActive && other.id !== location.id));

function StockTransferDialog({
  businessId,
  item,
  locations,
  fromLocationId,
  onClose,
}: {
  businessId: string;
  item: TransferItem;
  /** Every active location, and any other that still holds the item. */
  locations: TransferLocation[];
  fromLocationId?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const sources = locations.filter((location) => canLeave(location, locations));
  const [from, setFrom] = useState(fromLocationId ?? sources[0]?.id ?? "");
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("");
  const [date, setDate] = useState(getBusinessTodayIso());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    const result = await saveAnswer(createStockTransferAction(businessId, { date, itemId: item.id, fromLocationId: from, toLocationId: to, quantity }));
    setPending(false);
    setFieldErrors(result.fieldErrors ?? {});
    if (result.error) return setError(result.error);
    toast.success("Stock transferred");
    onClose();
    router.refresh();
  }

  const targets = locations.filter((location) => location.isActive && location.id !== from);
  const label = (location: TransferLocation) => `${location.code} — ${location.name}`;
  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Transfer {item.name}</DialogTitle>
        <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
          {error && <FormError message={error} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="From" htmlFor="transfer-from" required error={fieldErrors.fromLocationId?.[0]}>
              <Select
                searchable
                id="transfer-from"
                ariaLabel="From"
                value={from}
                onValueChange={(value) => { setFrom(value); if (value === to) setTo(""); }}
                options={sources.map((location) => ({ value: location.id, label: `${label(location)} (${formatQuantityMicros(location.quantityMicros)} ${item.unit})` }))}
              />
            </FormField>
            <FormField label="To" htmlFor="transfer-to" required error={fieldErrors.toLocationId?.[0]}>
              <Select
                searchable
                id="transfer-to"
                ariaLabel="To"
                value={to}
                onValueChange={setTo}
                options={targets.map((location) => ({ value: location.id, label: label(location) }))}
              />
            </FormField>
            <FormField label={`Quantity (${item.unit})`} htmlFor="transfer-quantity" required error={fieldErrors.quantity?.[0]}>
              <Input id="transfer-quantity" inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
            </FormField>
            <FormField label="Date" htmlFor="transfer-date" required error={fieldErrors.date?.[0]}>
              <Input id="transfer-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </FormField>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" press variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
            <Button type="submit" permission={TRANSFER_PERMISSIONS} loading={pending}>Transfer stock</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}

/** The item page's "Transfer stock", once a location holds the item and there is another to send it to. */
export function TransferStockButton({ businessId, item, locations }: { businessId: string; item: TransferItem; locations: TransferLocation[] }) {
  const [open, setOpen] = useState(false);
  if (!locations.some((location) => canLeave(location, locations))) return null;
  return (
    <>
      <Button press permission={TRANSFER_PERMISSIONS} variant="secondary" onClick={() => setOpen(true)}>
        <ArrowRightLeft className="size-4" /> Transfer stock
      </Button>
      {open ? <StockTransferDialog businessId={businessId} item={item} locations={locations} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Row menu for one item at one location: adjust it there, or transfer it to another location. */
export function StockAtLocationActions({ businessId, item, locations, locationId }: { businessId: string; item: TransferItem; locations: TransferLocation[]; locationId: string }) {
  const [open, setOpen] = useState(false);
  const canCreate = useActionPermission("create");
  const canTransfer = useActionPermission(TRANSFER_PERMISSIONS);
  const location = locations.find((entry) => entry.id === locationId);
  const mayAdjust = canCreate && Boolean(location?.isActive);
  const mayTransfer = canTransfer && canLeave(location, locations);
  if (!mayAdjust && !mayTransfer) return null;
  return (
    <>
      <ListRowActions
        name={`${item.name} at ${location?.name ?? "this location"}`}
        menu={
          <>
            {mayAdjust ? (
              <DropdownMenuItem asChild>
                <DetourLink back="cancel" href={`/b/${businessId}/inventory/adjustments/new?itemId=${item.id}&locationId=${locationId}`}>
                  <SlidersHorizontal className="size-4 text-muted-foreground" /> Adjust stock
                </DetourLink>
              </DropdownMenuItem>
            ) : null}
            {mayTransfer ? (
              <DropdownMenuItem onSelect={() => setOpen(true)}>
                <ArrowRightLeft className="size-4 text-muted-foreground" /> Transfer stock
              </DropdownMenuItem>
            ) : null}
          </>
        }
      />
      {open ? <StockTransferDialog businessId={businessId} item={item} locations={locations} fromLocationId={locationId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Deletes a transfer from the item's movements (refused once stock has moved since). */
export function DeleteStockTransferButton({ businessId, transferId, description }: { businessId: string; transferId: string; description: string }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  return (
    <>
      <ListRowActions
        name={`transfer ${description}`}
        deletePermission="delete"
        onDelete={() => ask({
          title: "Delete this transfer?",
          description: "The stock goes back to where it came from.",
          confirmLabel: "Delete transfer",
          tone: "danger",
          onConfirm: async () => {
            const result = await saveAnswer(deleteStockTransferAction(businessId, transferId));
            if (result.error) throw new Error(result.error);
            toast.success("Transfer deleted");
            router.refresh();
          },
        })}
      />
      {dialog}
    </>
  );
}
