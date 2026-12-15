"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronDown, Copy } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatDateTime } from "@/core/format";
import { describeLog, logReference, parseLogMetadata } from "@/core/logging/describe-log";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/cn";

export interface ErrorLogRow {
  id: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  traceId: string | null;
  businessName: string | null;
  userName: string | null;
  userEmail: string | null;
  metadataJson: string | null;
  createdAt: string;
}

type LevelFilter = "error" | "warn" | "all";

const LEVELS: { value: LevelFilter; label: string }[] = [
  { value: "error", label: "Errors" },
  { value: "warn", label: "Errors & warnings" },
  { value: "all", label: "Everything" },
];

const LEVEL_DOT: Record<ErrorLogRow["level"], string> = {
  error: "bg-danger",
  warn: "bg-warning",
  info: "bg-info",
  debug: "bg-muted-foreground/50",
};

/** Raw message, page, digest and stack, for platform admins. The reference is shown above it. */
function technicalDetails(row: ErrorLogRow): string {
  const metadata = parseLogMetadata(row.metadataJson);
  const error = metadata.error as { name?: string; message?: string; stack?: string } | undefined;
  const lines = [row.message];
  if (typeof metadata.path === "string") lines.push(`Page: ${metadata.path}`);
  if (typeof metadata.digest === "string") lines.push(`Digest: ${metadata.digest}`);
  if (error?.stack) lines.push("", error.stack);
  else if (error?.message && error.message !== row.message) lines.push("", error.message);
  return lines.join("\n");
}

function Reference({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>Reference</span>
      <code className="font-mono text-[11.5px] text-foreground select-all">{value}</code>
      <button
        type="button"
        aria-label="Copy reference"
        onClick={async () => {
          if (await copyToClipboard(value)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }
        }}
        className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

function LogEntry({ row, showBusiness, showDetails }: { row: ErrorLogRow; showBusiness: boolean; showDetails: boolean }) {
  const [open, setOpen] = useState(false);
  const description = describeLog(row);
  const who = row.userName ? `${row.userName}${row.userEmail ? ` (${row.userEmail})` : ""}` : "System";
  const summary = (
    <>
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", LEVEL_DOT[row.level])} aria-label={row.level} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{description.title}</span>
        {description.cause ? <span className="block text-xs text-muted-foreground">{description.cause}</span> : null}
        <span className="mt-1 block text-xs text-muted-foreground">
          {[formatDateTime(row.createdAt), who, showBusiness ? row.businessName : null, description.where]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </>
  );
  return (
    <li className="border-b border-border/60 pb-2 last:border-b-0">
      {showDetails ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-start gap-3 px-4 pt-3 pb-1 text-left transition-colors hover:bg-surface-muted/50"
        >
          {summary}
          <ChevronDown className={cn("mt-1 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
      ) : (
        <div className="flex items-start gap-3 px-4 pt-3 pb-1">{summary}</div>
      )}
      <div className="pr-4 pl-9">
        <Reference value={logReference(row)} />
      </div>
      {showDetails && open ? (
        <pre className="mx-4 mt-1 mb-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-muted px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted-foreground">
          {technicalDetails(row)}
        </pre>
      ) : null}
    </li>
  );
}

/**
 * Errors recorded for a business (its administrators) or the whole platform
 * (platform admins). Filters live in the URL and are applied on the server.
 * Business administrators see the description and a reference to quote; the
 * raw message and stack (`showDetails`, on for the platform view) are for
 * platform admins. Business pages should pass rows through `redactLogEntry`.
 */
export function ErrorLogTable({
  rows,
  users,
  showBusiness = false,
  showDetails = showBusiness,
}: {
  rows: ErrorLogRow[];
  users: Array<{ id: string; name: string; email: string }>;
  showBusiness?: boolean;
  /** Raw message, page and stack behind an expander. Defaults to `showBusiness` (the platform view). */
  showDetails?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const searchParams = useSearchParams();
  const level = (searchParams.get("level") as LevelFilter | null) ?? "error";
  const userId = searchParams.get("user") ?? "";
  const [search, setSearch] = useState(searchParams.get("q") ?? "");

  const setParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  // Search is applied on the server after a short pause in typing.
  useEffect(() => {
    if (search === (searchParams.get("q") ?? "")) return;
    const timer = setTimeout(() => setParam("q", search.trim()), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search" />
        {users.length > 0 ? (
          <ToolbarSelect
            value={userId}
            onChange={(value) => setParam("user", value)}
            ariaLabel="Person"
            options={[{ value: "", label: "Everyone" }, ...users.map((user) => ({ value: user.id, label: user.name || user.email }))]}
          />
        ) : null}
        <SegmentedControl
          options={LEVELS}
          value={level}
          onValueChange={(value) => setParam("level", value === "error" ? "" : value)}
          ariaLabel="Level"
        />
      </div>
      {rows.length === 0 ? (
        <EmptyState title="Nothing logged" />
      ) : (
        <ul className="rounded-lg border border-border bg-surface-raised">
          {rows.map((row) => (
            <LogEntry key={row.id} row={row} showBusiness={showBusiness} showDetails={showDetails} />
          ))}
        </ul>
      )}
    </div>
  );
}
