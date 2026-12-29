import { formatMoney } from "@/core/format";
import { cn } from "@/lib/cn";

/** Under a balance up to today: what it becomes with the entries dated ahead. Nothing when there are none. */
export function LaterBalance({ balanceMinor, laterMinor, currency, className }: { balanceMinor: number; laterMinor: number; currency: string; className?: string }) {
  if (!laterMinor) return null;
  return <p className={cn("text-xs font-normal text-muted-foreground", className)}><span className="money">{formatMoney(balanceMinor + laterMinor, currency)}</span> with later entries</p>;
}
