import React from "react";
import { cn } from "@/lib/cn";

interface PageHeaderProps {
  title: React.ReactNode;
  /** A small line above the title (e.g. a project code and its status). */
  eyebrow?: React.ReactNode;
  /** Status badges, revision switcher, etc. Rendered beside the heading, not inside it,
   *  so the heading's accessible name stays exactly the title. */
  badges?: React.ReactNode;
  description?: React.ReactNode;
  /** Free-form lines under the title/description: party link, dates, totals. */
  meta?: React.ReactNode;
  /** Actions, shown on the right. */
  children?: React.ReactNode;
  /** Extra classes for the h1, e.g. "tabular" for document numbers. */
  titleClassName?: string;
  /** Stack the actions under the title until the lg breakpoint (for wide action bars); on a wide screen they keep to one row and the title gives way. */
  stacked?: boolean;
  className?: string;
}

export function PageHeader({ title, eyebrow, badges, description, meta, children, titleClassName, stacked, className }: PageHeaderProps) {
  const heading = <h1 className={cn("page-title", titleClassName)}>{title}</h1>;
  return (
    <div className={cn("page-header", stacked && "flex-col items-stretch! lg:flex-row lg:items-start!", className)}>
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 flex flex-wrap items-center gap-2">{eyebrow}</div>}
        {badges ? (
          <div className="flex flex-wrap items-center gap-2">
            {heading}
            {badges}
          </div>
        ) : (
          heading
        )}
        {description && <p className="page-description">{description}</p>}
        {meta}
      </div>
      {children && <div className={cn("page-header-actions flex min-w-0 flex-wrap gap-2", stacked && "xl:shrink-0")}>{children}</div>}
    </div>
  );
}
