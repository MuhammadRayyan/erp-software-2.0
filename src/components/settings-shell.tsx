"use client";

import Link from "@/components/ui/link";
import React from "react";
import { ChevronLeft } from "lucide-react";
import { usePermissions } from "@/components/permissions-provider";

export function SettingsShell({
  businessId,
  title,
  description,
  children,
  maxWidth = "",
  actions,
  backHref,
  backLabel,
  titleSlot,
}: {
  businessId: string;
  title: React.ReactNode;
  /** Replaces the plain `<h1>` (it must render the page's heading itself), e.g. `EditableTitle`. */
  titleSlot?: React.ReactNode;
  /** Data about the record shown (e.g. a member's email), not explanatory copy. */
  description?: React.ReactNode;
  children: React.ReactNode;
  /** Optional cap (e.g. "max-w-4xl") for a page that is a single form; lists use the full width. */
  maxWidth?: string;
  actions?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
}) {
  const { hasSettingsModule } = usePermissions();
  const resolvedBackHref =
    backHref ?? (hasSettingsModule ? `/b/${businessId}/settings` : `/b/${businessId}/overview`);
  const resolvedBackLabel = backLabel ?? (hasSettingsModule ? "Settings" : "Overview");

  return (
    <div className={`page-container space-y-5 ${maxWidth}`.trim()}>
      <Link
        href={resolvedBackHref}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronLeft className="size-3.5" />
        {resolvedBackLabel}
      </Link>
      <div className="page-header mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {titleSlot ?? <h1 className="page-title">{title}</h1>}
          {description && <p className="page-description mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
