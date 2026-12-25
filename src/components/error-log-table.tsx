"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { LogList } from "@/components/log-list";
import type { PaginationInfo } from "@/components/list-pagination";
import { Badge } from "@/components/ui/badge";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDateTime } from "@/core/format";
import { describeLog, logReference, parseLogMetadata, type LogDescription } from "@/core/logging/describe-log";
import type { LogRow } from "@/core/logging/log-query";
import { copyToClipboard } from "@/lib/clipboard";
import type { CsvColumn } from "@/lib/export-csv";

const LEVELS = {
  error: { label: "Error", tone: "danger" },
  warn: { label: "Warning", tone: "warning" },
  info: { label: "Info", tone: "info" },
  debug: { label: "Debug", tone: "neutral" },
} as const;

/** A row with what `describeLog` makes of it. */
type ErrorLogRow = LogRow & { described: LogDescription };

const who = (row: ErrorLogRow) => row.userName ?? (row.userId ? "Deleted user" : "System");

const CSV: CsvColumn<ErrorLogRow>[] = [
  { header: "Time", accessorFn: (row) => formatDateTime(row.createdAt) },
  { header: "Level", accessorFn: (row) => LEVELS[row.level].label },
  { header: "What happened", accessorFn: (row) => row.described.title },
  { header: "Likely cause", accessorFn: (row) => row.described.cause ?? "" },
  { header: "Page", accessorFn: (row) => row.described.where ?? "" },
  { header: "Person", accessorFn: who },
  { header: "Email", accessorFn: (row) => row.userEmail ?? "" },
  { header: "Business", accessorFn: (row) => row.businessName ?? "" },
  { header: "Reference", accessorFn: logReference },
];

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
    <span className="inline-flex items-center gap-1.5">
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
    </span>
  );
}

function EntryDialog({ row, platform, open, onOpenChange }: { row: ErrorLogRow; platform: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const facts: [string, ReactNode][] = [
    ["Likely cause", row.described.cause],
    ["Time", formatDateTime(row.createdAt)],
    ["Person", row.userEmail ? `${who(row)} (${row.userEmail})` : who(row)],
    ["Business", platform ? row.businessName : null],
    ["Page", row.described.where],
    ["Reference", <Reference key="reference" value={logReference(row)} />],
  ];
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined}>
        <DialogTitle className="pr-8">{row.described.title}</DialogTitle>
        <dl className="mt-4 grid grid-cols-[7rem_1fr] gap-x-4 gap-y-2 text-sm">
          {facts.filter(([, value]) => value).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
        {platform ? (
          <pre className="mt-4 max-h-72 overflow-auto rounded bg-surface-muted px-3 py-2 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
            {technicalDetails(row)}
          </pre>
        ) : null}
      </DialogContent>
    </DialogRoot>
  );
}

/**
 * Errors recorded for a business (its administrators) or the whole platform
 * (`platform`, for platform admins). A row opens its details: administrators
 * get the likely cause and a reference to quote, platform admins also the raw
 * message and stack. Business pages read their rows with `redacted`.
 */
export function ErrorLogTable({
  businessId,
  serverSnapshot,
  rows,
  pagination,
  users,
  platform = false,
}: {
  businessId?: string;
  serverSnapshot?: ColumnVisibility;
  rows: LogRow[];
  pagination: PaginationInfo;
  users: Array<{ id: string; name: string; email: string }>;
  platform?: boolean;
}) {
  // The entry stays while the dialog fades out.
  const [entry, setEntry] = useState<ErrorLogRow | null>(null);
  const [open, setOpen] = useState(false);
  const described = useMemo(() => rows.map((row): ErrorLogRow => ({ ...row, described: describeLog(row) })), [rows]);
  const columns = useMemo(() => {
    type Cell = { row: { original: ErrorLogRow } };
    const dash = <span className="text-muted-foreground">—</span>;
    return [
      { accessorKey: "createdAt", header: "Time", enableHiding: false, meta: { className: "whitespace-nowrap text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => formatDateTime(row.createdAt) },
      { accessorKey: "level", header: "Level", cell: ({ row: { original: row } }: Cell) => <Badge tone={LEVELS[row.level].tone}>{LEVELS[row.level].label}</Badge> },
      { id: "title", header: "What happened", enableHiding: false, enableSorting: false, meta: { wrap: true, className: "min-w-44" }, cell: ({ row: { original: row } }: Cell) => <span className="font-medium text-foreground">{row.described.title}</span> },
      { id: "cause", header: "Likely cause", enableSorting: false, meta: { wrap: true, className: "w-[26%] text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => row.described.cause ?? dash },
      { id: "page", header: "Page", enableSorting: false, meta: { wrap: true, className: "min-w-32" }, cell: ({ row: { original: row } }: Cell) => row.described.where ?? dash },
      { accessorKey: "userName", header: "Person", cell: ({ row: { original: row } }: Cell) => <span title={row.userEmail ?? undefined}>{who(row)}</span> },
      { accessorKey: "userEmail", header: "Email", meta: { defaultHidden: true, className: "text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => row.userEmail ?? "—" },
      ...(platform ? [{ accessorKey: "businessName", header: "Business", cell: ({ row: { original: row } }: Cell) => row.businessName ?? dash }] : []),
      { id: "reference", header: "Reference", enableSorting: false, meta: { defaultHidden: true }, cell: ({ row: { original: row } }: Cell) => <code className="font-mono text-[11.5px]">{logReference(row)}</code> },
    ];
  }, [platform]);

  return (
    <>
      <LogList
        storageKey={platform ? "admin-error-log" : "error-log"}
        businessId={businessId}
        serverSnapshot={serverSnapshot}
        rows={described}
        pagination={pagination}
        columns={columns}
        noun="errors"
        empty="No errors"
        filters={[
          { key: "user", label: "Person", all: "Everyone", options: users.map((user) => ({ value: user.id, label: user.name || user.email })) },
          { key: "level", label: "Level", all: "Errors only", options: [{ value: "warn", label: "Errors and warnings" }, { value: "all", label: "Everything" }] },
        ]}
        csv={CSV}
        onRowClick={(row) => {
          setEntry(row);
          setOpen(true);
        }}
      />
      {entry ? <EntryDialog row={entry} platform={platform} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}
