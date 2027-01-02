import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/cn";

/**
 * The one bar above a report: the period (or As of) first, then what narrows
 * it, then Apply (`apply={false}`: nothing but the period, which applies itself). It prints as the period and the filters in use (globals.css).
 * autoComplete off: after Back the browser would put the last typed dates beside older figures.
 */
export function ReportFilterBar({ children, className, apply = true, ...props }: Omit<React.ComponentProps<"form">, "children"> & { children: ReactNode; apply?: boolean }) {
  return (
    <form autoComplete="off" className={cn("report-filters mb-3 flex flex-wrap items-end gap-3", className)} {...props}>
      {children}
      {apply && <Button type="submit" variant="secondary">Apply</Button>}
    </form>
  );
}

/** A filter with its name above it. */
export function ReportFilter({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <Label className={cn("space-y-1 text-xs font-normal text-muted-foreground", className)}>
      {label}
      {children}
    </Label>
  );
}

/** `name`: its name in the address. */
export function ReportDate({ label, name, value }: { label: "As of" | "Compare from" | "Compare to" | "Compare as of"; name: string; value?: string }) {
  return (
    <ReportFilter label={label}>
      <Input name={name} type="date" defaultValue={value} className="mt-1 w-38 text-foreground" />
    </ReportFilter>
  );
}
