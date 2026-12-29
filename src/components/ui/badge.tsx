import { cn } from "@/lib/cn";

/** The status colour, moved towards the text colour until it reads on its own pale background (4.5:1, light and dark). */
const TEXT = {
  info: "text-[color-mix(in_srgb,var(--info)_72%,var(--foreground))]",
  warning: "text-[color-mix(in_srgb,var(--warning)_72%,var(--foreground))]",
  success: "text-[color-mix(in_srgb,var(--success)_72%,var(--foreground))]",
  danger: "text-[color-mix(in_srgb,var(--danger)_66%,var(--foreground))]",
};

const styles = {
  neutral: "border-border-strong/70 bg-surface-muted text-muted-foreground",
  info: `bg-info/12 dark:bg-info/18 ${TEXT.info}`,
  warning: `bg-warning/12 dark:bg-warning/18 ${TEXT.warning}`,
  success: `bg-success/12 dark:bg-success/18 ${TEXT.success}`,
  danger: `bg-danger/12 dark:bg-danger/18 ${TEXT.danger}`,
};

export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: React.ReactNode;
  tone?: keyof typeof styles;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center rounded-[5px] border px-2 text-[11.5px] font-medium leading-none whitespace-nowrap",
        styles[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
