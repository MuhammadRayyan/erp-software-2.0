"use client";

import type { FormEventHandler, ReactNode } from "react";
import { FormError } from "@/components/form-error";
import { LineToolsPlace, LineToolsProvider } from "@/components/documents/line-tools";
import { cn } from "@/lib/cn";
import type { DocumentLink } from "@/lib/document-links";

export interface DocumentWorkspaceLayoutProps {
  banner?: ReactNode;
  serverError?: string | null;
  /** The documents the refusal names. */
  serverErrorLinks?: readonly DocumentLink[];
  /** A way on, under the refusal. */
  serverErrorAction?: ReactNode;
  headerTitle: string;
  headerSubtitle?: string;
  header: ReactNode;
  linesTitle?: string;
  linesSubtitle?: string;
  linesActions?: ReactNode;
  /** Left out when only the wording is edited. */
  lines?: ReactNode;
  /** Shown between the header card and the line items (e.g. custom sections). */
  beforeLines?: ReactNode;
  /** Shown right after the line items. */
  afterLines?: ReactNode;
  bottomLeft?: ReactNode;
  bottomRight?: ReactNode;
  /** Full width, below the totals (e.g. terms & conditions). */
  afterBottom?: ReactNode;
  footer?: ReactNode;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  className?: string;
}

export function DocumentWorkspaceLayout({
  banner,
  serverError,
  serverErrorLinks,
  serverErrorAction,
  headerTitle,
  headerSubtitle,
  header,
  linesTitle = "Line items",
  linesSubtitle,
  linesActions,
  lines,
  beforeLines,
  afterLines,
  bottomLeft,
  bottomRight,
  afterBottom,
  footer,
  onSubmit,
  className,
}: DocumentWorkspaceLayoutProps) {
  return (
    <LineToolsProvider>
    <form
      onSubmit={onSubmit}
      className={cn("space-y-5 max-w-none", className)}
      noValidate
    >
      {banner}
      {serverError && <div className="space-y-2"><FormError message={serverError} links={serverErrorLinks} />{serverErrorAction}</div>}

      <section className="form-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">{headerTitle}</h2>
            {headerSubtitle && (
              <p className="mt-0.5 text-sm text-muted-foreground">{headerSubtitle}</p>
            )}
          </div>
        </div>
        <div className="mt-4">{header}</div>
      </section>

      {beforeLines}

      {lines && <section className="form-section">
        {/* Stays in view while the lines scroll: the buttons that format their descriptions are in it. */}
        <div className="sticky top-14 z-20 -mx-4 -mt-2 mb-3 flex flex-wrap items-center justify-between gap-3 bg-surface-raised px-4 py-2 sm:-mx-5 sm:px-5">
          <div>
            <h2 className="text-base font-semibold">{linesTitle}</h2>
            {linesSubtitle && (
              <p className="mt-0.5 text-sm text-muted-foreground">{linesSubtitle}</p>
            )}
          </div>
          <div className="mr-auto"><LineToolsPlace /></div>
          {linesActions}
        </div>
        {lines}
      </section>}

      {afterLines}

      {(bottomLeft || bottomRight) && (
        <section className="grid gap-5 lg:grid-cols-[1.25fr_0.75fr] items-start">
          <div className="space-y-4 min-w-0">{bottomLeft}</div>
          <div className="form-section lg:sticky lg:top-20 flex flex-col gap-4">
            {bottomRight}
          </div>
        </section>
      )}

      {afterBottom}

      {footer}
    </form>
    </LineToolsProvider>
  );
}
