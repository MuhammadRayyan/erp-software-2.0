import type { ReactNode } from "react";
import { primaryNav } from "@/components/app-shell/nav-items";

/**
 * A page or part with nothing in it yet: the icon of the page's menu entry
 * (`page`: its path, "/sales/quotes"), "No sales quotes yet", and the button of
 * the page. A sentence only where it explains something the button doesn't.
 */
export function EmptyState({
  title,
  description,
  action,
  page,
  icon,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  page?: string;
  /** For what has no menu entry. */
  icon?: ReactNode;
}) {
  const Icon = page ? primaryNav.flatMap((group) => group.items).find((item) => item.path === page)?.icon : undefined;
  return (
    <div className="rounded-lg border border-dashed border-border-strong bg-surface px-4 py-12 text-center">
      {Icon ? <Icon className="mx-auto mb-3 size-7 text-muted-foreground" aria-hidden="true" /> : icon}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description ? <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
