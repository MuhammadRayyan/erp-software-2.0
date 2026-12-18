"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "@/lib/action-result";

/**
 * The platform admin's permanent delete of a business already under Deleted,
 * confirmed by typing its name. (Owners delete with a plain yes / no, and that
 * only moves the business to Deleted.)
 */
export function DeleteBusinessDialog({
  business,
  open,
  onOpenChange,
  onDelete,
  onDeleted,
}: {
  business: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (businessId: string, confirmName: string) => Promise<ActionResult>;
  onDeleted?: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const matches = typed.trim() === business.name.trim();

  async function submit(event?: React.FormEvent) {
    event?.preventDefault();
    if (!matches || pending) return;
    setPending(true);
    setError("");
    try {
      const result = await onDelete(business.id, typed);
      if (result.error) return setError(result.error);
      setTyped("");
      onOpenChange(false);
      onDeleted?.();
    } catch {
      setError("Could not delete the business. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) {
          setTyped("");
          setError("");
        }
        onOpenChange(next);
      }}
    >
      <DialogContent role="alertdialog">
        <DialogTitle>Delete {business.name} permanently?</DialogTitle>
        <DialogDescription>
          Its database and attachments are removed and can&apos;t be recovered. Download a backup first if you may need it.
        </DialogDescription>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <FormField label="Type the business name to confirm" htmlFor={`delete-${business.id}`}>
            <Input
              id={`delete-${business.id}`}
              value={typed}
              autoComplete="off"
              disabled={pending}
              onChange={(event) => setTyped(event.target.value)}
            />
          </FormField>
          {error ? <FormError message={error} /> : null}
          <div className="flex justify-end gap-2">
            <Button press type="button" variant="secondary" disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={pending} disabled={!matches}>
              Delete permanently
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
