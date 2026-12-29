"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { Label } from "@/components/ui/label";

export type PaginationInfo = {
  /** 1-indexed page number currently shown. */
  page: number;
  /** Rows per page currently used. */
  pageSize: number;
  /** Total row count across all pages for the active filters. */
  total: number;
  /** Total number of pages computed from `total` / `pageSize`. */
  totalPages: number;
};

/** Page-size options offered in the selector. `0` means "all rows". */
const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
/** Up to here a list has one page whatever is chosen: nothing to turn or to choose, so no bar. */
export const SMALLEST_PAGE = DEFAULT_PAGE_SIZE_OPTIONS[0];

function buildPageHref(pathname: string, searchParams: URLSearchParams, page: number): string {
  const next = new URLSearchParams(searchParams);
  if (page <= 1) next.delete("page");
  else next.set("page", String(page));
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function buildPageSizeHref(pathname: string, searchParams: URLSearchParams, pageSize: number, defaultPageSize: number): string {
  const next = new URLSearchParams(searchParams);
  // Changing page size resets the page to 1 (delete the `page` key so the
  // URL stays clean — page 1 is the implicit default).
  next.delete("page");
  // Only set `pageSize` when it's not the default. Keeping the URL
  // minimal means a clean `?page=2` link still works after a density switch.
  if (pageSize === defaultPageSize) next.delete("pageSize");
  else next.set("pageSize", String(pageSize));
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function rangeStart(page: number, pageSize: number): number {
  return (page - 1) * pageSize + 1;
}

function rangeEnd(page: number, pageSize: number, total: number): number {
  return Math.min(page * pageSize, total);
}

type PagerTarget =
  | { kind: "link"; prevHref: string; nextHref: string }
  | { kind: "button"; onPrev: () => void; onNext: () => void };

/**
 * Pure presentational pagination bar shared between server-driven
 * (`ListPagination`) and client-driven (`ClientListPagination`) tables.
 */
function PaginationBar({
  info,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  onPageSizeChange,
  target,
  className,
}: {
  info: PaginationInfo;
  pageSizeOptions?: readonly number[];
  onPageSizeChange: (pageSize: number) => void;
  target: PagerTarget;
  className?: string;
}) {
  if (info.total <= Math.min(...pageSizeOptions) && info.totalPages <= 1) return null;
  const safeTotalPages = Math.max(1, info.totalPages);
  const safePage = Math.min(Math.max(1, info.page), safeTotalPages);
  const start = rangeStart(safePage, info.pageSize);
  const end = rangeEnd(safePage, info.pageSize, info.total);
  const hasPrev = safePage > 1;
  const hasNext = safePage < safeTotalPages;

  const pagerClasses = (enabled: boolean) =>
    cn(buttonVariants({ variant: "secondary", size: "sm" }), "gap-1 text-xs", !enabled && "pointer-events-none opacity-50");
  const prevClasses = pagerClasses(hasPrev);
  const nextClasses = pagerClasses(hasNext);

  return (
    <nav
      aria-label="Pagination"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-4 py-2.5 text-xs text-muted-foreground",
        className,
      )}
    >
      <div className="flex items-center gap-3">
        <p className="tabular-nums">
          Showing <span className="font-medium text-foreground">{start}</span>–<span className="font-medium text-foreground">{end}</span> of <span className="font-medium text-foreground">{info.total}</span>
        </p>
        {/* Page-size selector — `aria-label` exposes the control to AT. */}
        <Label className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <span className="sr-only">Rows per page</span>
          <div>
            <Select
              size="sm"
              value={String(info.pageSize)}
              onValueChange={(next) => onPageSizeChange(Number(next))}
              options={pageSizeOptions.map((option) => ({ value: String(option), label: `${option} / page` }))}
              ariaLabel="Rows per page"
              className="w-auto h-7 border-border bg-surface text-xs"
            />
          </div>
        </Label>
      </div>
      {safeTotalPages > 1 && <div className="flex items-center gap-1.5">
        {target.kind === "link" ? (
          <Link
            href={target.prevHref}
            aria-label="Previous page"
            aria-disabled={!hasPrev}
            tabIndex={!hasPrev ? -1 : undefined}
            onClick={(e) => {
              if (!hasPrev) e.preventDefault();
            }}
            className={prevClasses}
          >
            <ChevronLeft className="size-3.5" /> Prev
          </Link>
        ) : (
          <button type="button" onClick={target.onPrev} disabled={!hasPrev} aria-label="Previous page" className={prevClasses}>
            <ChevronLeft className="size-3.5" /> Prev
          </button>
        )}
        <span className="px-2 tabular-nums">
          Page <span className="font-medium text-foreground">{safePage}</span> of <span className="font-medium text-foreground">{safeTotalPages}</span>
        </span>
        {target.kind === "link" ? (
          <Link
            href={target.nextHref}
            aria-label="Next page"
            aria-disabled={!hasNext}
            tabIndex={!hasNext ? -1 : undefined}
            onClick={(e) => {
              if (!hasNext) e.preventDefault();
            }}
            className={nextClasses}
          >
            Next <ChevronRight className="size-3.5" />
          </Link>
        ) : (
          <button type="button" onClick={target.onNext} disabled={!hasNext} aria-label="Next page" className={nextClasses}>
            Next <ChevronRight className="size-3.5" />
          </button>
        )}
      </div>}
    </nav>
  );
}

/**
 * Server-side pagination control for list pages. Renders Prev / "Page X
 * of Y" / Next buttons as links so the URL stays the source of truth —
 * the page is shareable, refresh-safe, and survives a back-button press.
 */
export function ListPagination({
  pathname,
  searchParams,
  info,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  defaultPageSize = 50,
  className,
}: {
  pathname: string;
  searchParams: URLSearchParams;
  info: PaginationInfo;
  /** Page-size options offered in the selector. Defaults to 25/50/100/200. */
  pageSizeOptions?: readonly number[];
  /** Rows per page when the address has no `pageSize`: 50 in lists, `REPORT_PAGE_SIZE` in reports. */
  defaultPageSize?: number;
  className?: string;
}) {
  const router = useRouter();
  const prevHref = buildPageHref(pathname, searchParams, Math.max(1, info.page - 1));
  const nextHref = buildPageHref(pathname, searchParams, Math.min(info.totalPages, info.page + 1));

  return (
    <PaginationBar
      info={info}
      pageSizeOptions={pageSizeOptions}
      onPageSizeChange={(value) => router.replace(buildPageSizeHref(pathname, searchParams, value, defaultPageSize))}
      target={{ kind: "link", prevHref, nextHref }}
      className={className}
    />
  );
}

/** Client-state pagination control matching `ListPagination` visually and structurally. */
export function ClientListPagination({
  info,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  className,
}: {
  info: PaginationInfo;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  className?: string;
}) {
  return (
    <PaginationBar
      info={info}
      pageSizeOptions={pageSizeOptions}
      onPageSizeChange={onPageSizeChange}
      target={{
        kind: "button",
        onPrev: () => onPageChange(Math.max(1, info.page - 1)),
        onNext: () => onPageChange(Math.min(info.totalPages, info.page + 1)),
      }}
      className={className}
    />
  );
}

