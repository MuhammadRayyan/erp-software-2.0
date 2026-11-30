import { cn } from "@/lib/cn";

const tones = {
  info: "border-info/25 bg-info/10",
  warning: "border-warning/30 bg-warning/10",
  danger: "border-danger/25 bg-danger/8",
  success: "border-success/25 bg-success/10",
};

const iconTones = {
  info: "text-info",
  warning: "text-warning",
  danger: "text-danger",
  success: "text-success",
};

/**
 * An inline notice (read-only mode, locks, test mode, things to fix). One style
 * for the whole app; pass `icon` for a leading icon and `role="status"` when the
 * notice reports a state that changes while the page is open.
 */
export function Callout({
  tone = "info",
  icon,
  className,
  children,
  role,
}: {
  tone?: keyof typeof tones;
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  className?: string;
  children: React.ReactNode;
  role?: "status" | "alert";
}) {
  const Icon = icon;
  return (
    <div role={role} className={cn("rounded-md border px-3 py-2.5 text-sm", tones[tone], Icon && "flex items-start gap-2.5", className)}>
      {Icon && <Icon className={cn("mt-0.5 size-4 shrink-0", iconTones[tone])} aria-hidden />}
      {Icon ? <div className="min-w-0 flex-1">{children}</div> : children}
    </div>
  );
}
