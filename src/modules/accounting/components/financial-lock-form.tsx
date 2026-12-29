"use client";

import { useState } from "react";
import { Lock, Unlock } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { FormError } from "@/components/form-error";
import { updateFinancialLockDateAction } from "../actions";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { closingAhead } from "../closing-ahead";

export function FinancialLockForm({
  businessId,
  currentLockDate,
}: {
  businessId: string;
  currentLockDate: string | null;
}) {
  const router = useRouter();
  const [lockDate, setLockDate] = useState<string>(currentLockDate ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>("");
  const { ask, dialog } = useConfirmDialog();

  async function handleSave(newDate: string | null) {
    setPending(true);
    setError("");
    const res = await saveAnswer(updateFinancialLockDateAction(businessId, newDate));
    setPending(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    toast.success(newDate ? `Books are closed up to ${formatDate(newDate)}` : "Books are open again");
    router.refresh();
  }

  function apply() {
    const ahead = closingAhead(lockDate, getBusinessTodayIso());
    if (!ahead) return void handleSave(lockDate);
    ask({ title: "Close the books already?", description: ahead, confirmLabel: "Close the books", tone: "warning", onConfirm: () => handleSave(lockDate) });
  }

  const isLocked = Boolean(currentLockDate);

  return (
    <div className="space-y-6">
      <div className="data-panel p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className={`flex size-11 items-center justify-center rounded-lg ${isLocked ? "bg-warning/10 text-warning" : "bg-primary/10 text-primary"}`}>
              {isLocked ? <Lock className="size-5" /> : <Unlock className="size-5" />}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold">Lock date</h2>
                <Badge tone={isLocked ? "warning" : "neutral"}>
                  {isLocked ? `Closed up to ${formatDate(currentLockDate)}` : "Open"}
                </Badge>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 border-t border-border pt-6">
          <div className="max-w-md space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="lock-date" required>Lock date</Label>
              <Input
                id="lock-date"
                type="date"
                value={lockDate}
                onChange={(e) => setLockDate(e.target.value)}
                className="w-full"
              />
              <p className="text-xs text-muted-foreground">
                Nothing dated on or before this date can be added or voided. Only its wording can still be changed.
              </p>
            </div>

            {error && <FormError message={error} />}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                onClick={apply}
                disabled={pending || !lockDate}
              >
                <Lock className="size-4" /> Apply lock date
              </Button>

              {isLocked && (
                <Button press
                  variant="secondary"
                  onClick={() => {
                    setLockDate("");
                    handleSave(null);
                  }}
                  disabled={pending}
                >
                  <Unlock className="size-4" /> Remove lock date
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      {dialog}
    </div>
  );
}
