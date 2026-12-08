"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { getAllModuleDefinitions, type ModuleKey } from "@/core/permissions/module-access";
import { cn } from "@/lib/cn";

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

/** Section card used on admin detail pages: title row + body, matching settings cards. */
export function AdminSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-[10px] border border-border bg-surface-raised", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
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
        const checked = locked || value.includes(mod.key);
        const id = `module-${mod.key}`;
        return (
          <label
            key={mod.key}
            htmlFor={id}
            className={cn(
              "flex cursor-pointer items-start gap-2.5 rounded-[8px] border border-border px-3 py-2.5 transition-colors hover:bg-surface-muted",
              checked && "border-primary/40 bg-primary/5",
              (locked || disabled) && "cursor-default hover:bg-transparent",
            )}
          >
            <Checkbox
              id={id}
              className="mt-0.5"
              checked={checked}
              disabled={locked || disabled}
              onCheckedChange={(next) => {
                if (locked) return;
                onChange(next ? [...value, mod.key] : value.filter((m) => m !== mod.key));
              }}
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-foreground">{mod.label}</span>
              <span className="block text-xs text-muted-foreground">{locked ? "Always on" : mod.description}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
