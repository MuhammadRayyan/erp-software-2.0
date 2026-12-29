"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { countLabel } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { recordLastWorkingDayAction } from "../actions/payroll-actions";

/** Deactivating somebody asks for their last working day, and goes on to what they still get. */
export function LastWorkingDayDialog({ businessId, employees, today, onClose, onDone }: {
  businessId: string;
  employees: { id: string; name: string; leavingDate: string | null }[];
  today: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const one = employees.length === 1 ? employees[0] : null;
  const [lastDay, setLastDay] = useState(one?.leavingDate ?? today);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const endOfService = `/b/${businessId}/payroll/end-of-service`;

  async function save() {
    setError("");
    setSaving(true);
    const answer = await saveAnswer(recordLastWorkingDayAction(businessId, employees.map((employee) => employee.id), lastDay));
    const failure = answer.result?.errors[0];
    if (answer.error || !answer.result || failure) {
      setSaving(false);
      if (answer.result?.successCount) router.refresh();
      return setError(answer.error ?? (failure ? `${one ? "" : `${failure.number}: `}${failure.error}` : "The last working day could not be saved."));
    }
    onDone();
    toast.success("Last working day saved");
    router.push(one ? `${endOfService}/${one.id}` : endOfService);
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); document.getElementById("last-working-day")?.focus(); }}>
        <DialogTitle>Deactivate {one ? one.name : countLabel(employees.length, "employee")}</DialogTitle>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
          <div className="mt-5 space-y-4">
            <FormField label="Last working day" htmlFor="last-working-day" required info="The month is still paid up to this day. From the day after it, the employee has left."><Input id="last-working-day" type="date" className="w-44" value={lastDay} onChange={(event) => setLastDay(event.target.value)} /></FormField>
            <FormError message={error} />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button press type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button press type="submit" permission="edit" loading={saving}>Deactivate</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
