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
import Link from "@/components/ui/link";
import { Callout } from "@/components/ui/callout";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { closeBooksAgainAction, openBooksAction, updateFinancialLockDateAction } from "../actions";
import type { BooksOpening } from "../services/financial-lock-service";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDate, formatDateTime, getBusinessTodayIso } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { closingAhead } from "../closing-ahead";

export function FinancialLockForm({
  businessId,
  currentLockDate,
  openings,
  now,
}: {
  businessId: string;
  currentLockDate: string | null;
  /** The last times closed months were opened; null for people who may not open them. */
  openings: BooksOpening[] | null;
  now: string;
}) {
  const router = useRouter();
  const [lockDate, setLockDate] = useState<string>(currentLockDate ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>("");
  const { ask, dialog } = useConfirmDialog();

  /** Why months open: for a while ("open"), or for good because the lock date moves back or goes ("release"). */
  const [asking, setAsking] = useState<{ kind: "open" } | { kind: "release"; date: string | null } | null>(null);
  const [from, setFrom] = useState(currentLockDate ? `${currentLockDate.slice(0, 7)}-01` : "");
  const [reason, setReason] = useState("");
  const [forWhom, setForWhom] = useState("me");
  const [days, setDays] = useState("0");
  const active = openings?.find((opening) => !opening.closedAt && opening.closesAt > now);
  const earlier = (openings ?? []).filter((opening) => opening !== active);

  async function run(action: Promise<{ error?: string }>, done: string) {
    setPending(true);
    setError("");
    const res = await saveAnswer(action);
    setPending(false);
    if (res.error) return setError(res.error);
    setAsking(null);
    setReason("");
    toast.success(done);
    router.refresh();
  }

  async function handleSave(newDate: string | null, why = "") {
    setPending(true);
    setError("");
    const res = await saveAnswer(updateFinancialLockDateAction(businessId, newDate, why));
    setPending(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setAsking(null);
    setReason("");
    if (!newDate) setLockDate("");
    toast.success(newDate ? `Books are closed up to ${formatDate(newDate)}` : "Books are open again");
    router.refresh();
  }

  function apply() {
    if (currentLockDate && lockDate < currentLockDate) return setAsking({ kind: "release", date: lockDate });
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

        {active && (
          <Callout tone="warning" className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>Open from {formatDate(active.openFrom)} for {active.forUserId ? active.openedByName : "everyone"} until {formatDateTime(active.closesAt)}: {active.reason}</span>
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => void run(closeBooksAgainAction(businessId), "Books are closed again")}>Close now</Button>
            </div>
          </Callout>
        )}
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

            {error && !asking && <FormError message={error} />}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                onClick={apply}
                disabled={pending || !lockDate}
              >
                <Lock className="size-4" /> {isLocked ? "Save" : "Close the books"}
              </Button>

              {isLocked && openings && !active && (
                <Button variant="secondary" disabled={pending} onClick={() => { setError(""); setAsking({ kind: "open" }); }}>
                  <Unlock className="size-4" /> Open for a while
                </Button>
              )}
              {isLocked && (
                <Button press
                  variant="secondary"
                  onClick={() => { setError(""); setAsking({ kind: "release", date: null }); }}
                  disabled={pending}
                >
                  <Unlock className="size-4" /> Remove lock date
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      {(active || earlier.length > 0) && (
        <section className="data-panel p-6" aria-label="Opened before">
          <h2 className="text-base font-semibold">Opened closed months</h2>
          <ul className="mt-3 space-y-3 text-sm">
            {[...(active ? [active] : []), ...earlier].map((opening) => (
              <li key={opening.id}>
                <p><span className="font-medium">From {formatDate(opening.openFrom)}</span> <span className="text-muted-foreground">{formatDateTime(opening.openedAt)} – {opening === active ? "now" : formatDateTime(opening.closedAt ?? opening.closesAt)} · {opening.openedByName}{opening.forUserId ? "" : ", for everyone"}</span></p>
                <p>{opening.reason}</p>
                {opening.changed.length > 0 && <p className="text-muted-foreground">Changed: {opening.changed.map((row, index) => <span key={`${row.type}-${row.id}`}>{index > 0 && ", "}{row.kept ? <Link href={`/b/${businessId}/history/${row.type}/${row.id}`} className="text-primary hover:underline">{row.number}</Link> : row.number}</span>)}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <DialogRoot open={asking !== null} onOpenChange={(open) => { if (!open) { setAsking(null); setError(""); } }} unsaved={Boolean(reason)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{asking?.kind === "open" ? "Open closed months for a while" : asking?.date ? `Close only up to ${formatDate(asking.date)}?` : "Remove the lock date?"}</DialogTitle>
          <form className="mt-4 space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (asking?.kind === "open") void run(openBooksAction(businessId, { from, reason, onlyMe: forWhom === "me", days: Number(days) }), `Books are open from ${formatDate(from)}`);
            else if (asking) void handleSave(asking.date, reason);
          }}>
            {asking?.kind === "open" && <>
              <div className="space-y-1.5"><Label htmlFor="open-from" required>From</Label><Input id="open-from" type="date" max={currentLockDate ?? undefined} value={from} onChange={(event) => setFrom(event.target.value)} /></div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="open-for">For</Label><Select id="open-for" ariaLabel="For" value={forWhom} onValueChange={setForWhom} options={[{ value: "me", label: "Only me" }, { value: "all", label: "Everyone" }]} /></div>
                <div className="space-y-1.5"><Label htmlFor="open-until">Closes by itself</Label><Select id="open-until" ariaLabel="Closes by itself" value={days} onValueChange={setDays} options={[{ value: "0", label: "At the end of today" }, { value: "3", label: "In 3 days" }, { value: "7", label: "In 7 days" }]} /></div>
              </div>
            </>}
            <div className="space-y-1.5"><Label htmlFor="open-reason" required>Reason</Label><Input id="open-reason" value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} /></div>
            {error && <FormError message={error} />}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setAsking(null)}>Cancel</Button>
              <Button type="submit" loading={pending} disabled={!reason.trim() || (asking?.kind === "open" && !from)}>{asking?.kind === "open" ? "Open" : asking?.date ? "Move the lock date" : "Remove lock date"}</Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
      {dialog}
    </div>
  );
}
