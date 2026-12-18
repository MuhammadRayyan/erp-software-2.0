"use client";

import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { getAllModuleDefinitions, type ModuleKey } from "@/core/permissions/module-access";
import { TRIAL_LENGTHS, type AccountState } from "@/core/admin/plans";
import { formatDate } from "@/core/format";
import { cn } from "@/lib/cn";

/** Trial lengths for the selects on New account and the account page. */
export const TRIAL_LENGTH_OPTIONS = TRIAL_LENGTHS.map((days) => ({ value: String(days), label: `${days} days` }));

/** "Trial · ends 23 Dec 2026" or "Trial ended 23 Dec 2026"; null for a Full account. */
export function trialSummary(plan: Pick<AccountState, "isTrial" | "trialLastDay" | "trialDaysLeft">) {
  if (!plan.isTrial) return null;
  if (!plan.trialLastDay) return "Trial";
  const day = formatDate(plan.trialLastDay, "DD MMM YYYY");
  return plan.trialDaysLeft === 0 ? `Trial ended ${day}` : `Trial · ends ${day}`;
}

/** One quiet row of figures under a page title (instead of a grid of stat cards). */
export function SummaryStrip({ items }: { items: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
      {items.map((item, i) => (
        <div key={item.label} className={cn("flex items-baseline gap-1.5", i > 0 && "sm:border-l sm:border-border sm:pl-6")}>
          <dt className="order-last text-muted-foreground">{item.label}</dt>
          <dd className="font-semibold tabular-nums text-foreground">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type AccountStatus = "active" | "invited" | "not_invited" | "read_only" | "suspended";

/**
 * One status per account, the same on the list and the account page. Suspended
 * wins, then read-only. Without a password: "Invited" once an invite went out
 * (`inviteSent`), "Not invited" before.
 */
export function accountStatusOf(account: {
  status: "active" | "suspended";
  /** Hasn't set a password yet. */
  invited: boolean;
  inviteSent: boolean;
  plan: { readOnly: boolean };
}): AccountStatus {
  if (account.status === "suspended") return "suspended";
  if (account.plan.readOnly) return "read_only";
  if (!account.invited) return "active";
  return account.inviteSent ? "invited" : "not_invited";
}

export const ACCOUNT_STATUS_BADGE = {
  active: { tone: "success", label: "Active" },
  invited: { tone: "info", label: "Invited" },
  not_invited: { tone: "neutral", label: "Not invited" },
  read_only: { tone: "warning", label: "Read-only" },
  suspended: { tone: "warning", label: "Suspended" },
} as const;

export function AccountStatusBadge({ status }: { status: AccountStatus }) {
  const badge = ACCOUNT_STATUS_BADGE[status];
  return <Badge tone={badge.tone}>{badge.label}</Badge>;
}

/** Section card used on admin detail pages: title row + body, matching settings cards. */
export function AdminSection({
  title,
  actions,
  children,
  className,
}: {
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-[10px] border border-border bg-surface-raised", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

/** One tick-box card of a checklist grid (modules, features). */
export function ChecklistCard({
  id,
  label,
  checked,
  disabled,
  muted,
  note,
  onCheckedChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  /** Greyed label: the item can't be used (e.g. a feature of a module that is off). */
  muted?: boolean;
  note?: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-[8px] border border-border px-3 py-2.5 transition-colors hover:bg-surface-muted",
        checked && "border-primary/40 bg-primary/5",
        disabled && "cursor-default hover:bg-transparent",
      )}
    >
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(next) => onCheckedChange(next === true)} />
      <span className={cn("min-w-0 flex-1 text-[13px] font-medium", muted ? "text-muted-foreground" : "text-foreground")}>{label}</span>
      {note && <span className="shrink-0 text-xs text-muted-foreground">{note}</span>}
    </label>
  );
}

/** Checkbox grid of product modules. Settings is always on. */
export function ModuleChecklist({
  value,
  onChange,
  disabled,
}: {
  value: ModuleKey[];
  onChange: (next: ModuleKey[]) => void;
  disabled?: boolean;
}) {
  const definitions = getAllModuleDefinitions();
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {definitions.map((mod) => {
        const locked = mod.key === "settings";
        return (
          <ChecklistCard
            key={mod.key}
            id={`module-${mod.key}`}
            label={mod.label}
            checked={locked || value.includes(mod.key)}
            disabled={locked || disabled}
            note={locked ? "Always on" : undefined}
            onCheckedChange={(next) => {
              if (locked) return;
              onChange(next ? [...value, mod.key] : value.filter((m) => m !== mod.key));
            }}
          />
        );
      })}
    </div>
  );
}
