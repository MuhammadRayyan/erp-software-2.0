"use client";

import { useEffect, useState } from "react";
import { toast } from "@/lib/toast";
import { DialogRoot, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { Label } from "@/components/ui/label";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import { type PayslipItemRecord } from "@/modules/payroll/services/payroll-service";
import { savePayslipItemAction } from "@/modules/payroll/actions/payroll-actions";

const ITEM_TYPE_OPTIONS = [
  { value: "earnings", label: "Earnings" },
  { value: "deduction", label: "Deduction" },
];

interface ItemDialogProps {
  businessId: string;
  item?: PayslipItemRecord | null;
  accounts: Array<{ id: string; name: string; type: string; subtype: string }>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}

export function ItemDialog({
  businessId,
  item,
  accounts,
  open,
  onOpenChange,
  onSaved,
}: ItemDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showDescription, setShowDescription] = useState(Boolean(item?.description));
  const isEdit = Boolean(item?.id);

  useEffect(() => {
    if (open) {
      setError(null);
      setFieldErrors({});
      setShowDescription(Boolean(item?.description));
    }
  }, [open, item?.id, item?.description]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});

    const formData = new FormData(e.currentTarget);
    const trimmedName = formData.get("name")?.toString().trim() || "";
    const accountId = formData.get("accountId")?.toString().trim() || "";
    const nextFieldErrors: Record<string, string> = {};
    if (!trimmedName) nextFieldErrors.name = "Item name is required.";
    if (!accountId) nextFieldErrors.accountId = "Chart of accounts mapping is required.";
    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      return;
    }

    setLoading(true);
    const payload = {
      id: item?.id,
      name: trimmedName,
      type: formData.get("type")?.toString() as "earnings" | "deduction",
      accountId,
      description: formData.get("description")?.toString().trim() || null,
      isActive: formData.get("isActive") === "on",
    };

    try {
      const res = await savePayslipItemAction(businessId, payload);
      if (res.fieldErrors) {
        const mapped: Record<string, string> = {};
        for (const [k, msgs] of Object.entries(res.fieldErrors)) {
          if (msgs?.[0]) mapped[k] = msgs[0];
        }
        setFieldErrors(mapped);
      }
      if (res.error) {
        setError(res.error);
        toast.error(res.error);
      } else {
        toast.success(isEdit ? "Payslip item saved" : "Payslip item created");
        onOpenChange(false);
        onSaved?.();
      }
    } catch {
      setError("The payslip item could not be saved.");
      toast.error("The payslip item could not be saved.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" aria-describedby={undefined}>
        <DialogTitle>{isEdit ? "Edit payslip item" : "New payslip item"}</DialogTitle>

        {error && (
          <div className="mt-3">
            <FormError message={error} />
          </div>
        )}

        <form key={`${item?.id ?? "new"}-${open}`} onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="name" required>Item name</Label>
            <Input
              id="name"
              name="name"
              defaultValue={item?.name || ""}
              required
              aria-invalid={!!fieldErrors.name}
              onChange={() => fieldErrors.name && setFieldErrors((p) => { const n = { ...p }; delete n.name; return n; })}
            />
            {fieldErrors.name && <p className="field-error">{fieldErrors.name}</p>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="type" required>Type</Label>
              <Select
                id="type"
                name="type"
                ariaLabel="Type"
                defaultValue={item?.type || "earnings"}
                options={ITEM_TYPE_OPTIONS}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="accountId" required>Account</Label>
              <Select searchable
                id="accountId"
                name="accountId"
                ariaLabel="Account"
                defaultValue={
                  // Like a native select: an id missing from the list falls back to the first account.
                  [item?.accountId || "acct-salaries-expense-6100"].find((id) => accounts.some((acct) => acct.id === id)) ?? accounts[0]?.id ?? ""
                }
                ariaInvalid={!!fieldErrors.accountId}
                options={accounts.map((acct) => ({ value: acct.id, label: `${acct.name} (${acct.type})` }))}
              />
              {fieldErrors.accountId && <p className="field-error">{fieldErrors.accountId}</p>}
            </div>
          </div>

          <RevealField label="Description" checked={showDescription} onCheckedChange={setShowDescription} contentClassName={FIELD_WIDTH.full}>
            <Input
              id="description"
              name="description"
              aria-label="Description"
              defaultValue={item?.description || ""}
            />
          </RevealField>

          <CheckboxField
            id="isActive"
            name="isActive"
            className="pt-2"
            defaultChecked={item ? item.isActive : true}
            label="Active"
          />

          <div className="flex justify-end gap-2 pt-4 border-t border-border">
            <Button press
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button permission={isEdit ? "edit" : "create"} type="submit" loading={loading}>
              {isEdit ? "Save changes" : "Create item"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
