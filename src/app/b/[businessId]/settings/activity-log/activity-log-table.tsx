"use client";

import { nameDraft } from "@/lib/document-name";
import { useMemo } from "react";
import Link from "@/components/ui/link";
import { LogList } from "@/components/log-list";
import type { PaginationInfo } from "@/components/list-pagination";
import { Badge } from "@/components/ui/badge";
import type { SelectOption } from "@/components/ui/select";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatDateTime } from "@/core/format";
import type { CsvColumn } from "@/lib/export-csv";
import { activityAction, activityEntityHref, activityEntityLabel } from "@/modules/activity-log/activity-entities";
import type { ActivityLogItem } from "@/modules/activity-log/activity-log-service";

/** The entry's own words, with its dates (2026-12-22) as the app writes them. */
const details = (row: ActivityLogItem) => nameDraft(row.summary).text.replace(/(?<![\w-])\d{4}-\d{2}-\d{2}(?![\w-])/g, (date) => formatDate(date));

const CSV: CsvColumn<ActivityLogItem>[] = [
  { header: "Time", accessorFn: (row) => formatDateTime(row.createdAt) },
  { header: "User", accessorKey: "userName" },
  { header: "Email", accessorKey: "userEmail" },
  { header: "Action", accessorFn: (row) => activityAction(row.action).label },
  { header: "Type", accessorFn: (row) => activityEntityLabel(row.entityType) },
  { header: "Number", accessorFn: (row) => row.entityNumber ?? "" },
  { header: "Details", accessorFn: details },
  { header: "IP address", accessorFn: (row) => row.ipAddress ?? "" },
];

/** What was done in this business. Administrators see everyone; others only their own entries, so without the user column. */
export function ActivityLogTable({
  businessId,
  rows,
  pagination,
  users,
  types,
  actions,
  isAdmin,
  serverSnapshot,
}: {
  businessId: string;
  rows: ActivityLogItem[];
  pagination: PaginationInfo;
  users: { id: string; name: string }[];
  types: SelectOption[];
  actions: SelectOption[];
  isAdmin: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  const columns = useMemo(() => {
    type Cell = { row: { original: ActivityLogItem } };
    return [
      { accessorKey: "createdAt", header: "Time", enableHiding: false, meta: { className: "whitespace-nowrap text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => formatDateTime(row.createdAt) },
      ...(isAdmin ? [
        { accessorKey: "userName", header: "User", cell: ({ row: { original: row } }: Cell) => <span title={row.userEmail}>{row.userName}</span> },
        { accessorKey: "userEmail", header: "Email", meta: { defaultHidden: true, className: "text-muted-foreground" } },
      ] : []),
      {
        accessorKey: "action",
        header: "Action",
        cell: ({ row: { original: row } }: Cell) => {
          const { label, tone } = activityAction(row.action);
          return <Badge tone={tone}>{label}</Badge>;
        },
      },
      { accessorKey: "entityType", header: "Type", cell: ({ row: { original: row } }: Cell) => activityEntityLabel(row.entityType) },
      {
        accessorKey: "entityNumber",
        header: "Number",
        // Some records are named by a sentence; it is cut, never the details.
        meta: { className: "max-w-44" },
        cell: ({ row: { original: row } }: Cell) => {
          const href = activityEntityHref(businessId, row);
          if (!row.entityNumber) return <span className="text-muted-foreground">—</span>;
          return href ? <Link href={href} title={row.entityNumber} className="font-medium text-primary hover:underline">{row.entityNumber}</Link> : <span title={row.entityNumber}>{row.entityNumber}</span>;
        },
      },
      { accessorKey: "summary", header: "Details", enableSorting: false, meta: { wrap: true, className: "w-[42%]" }, cell: ({ row: { original: row } }: Cell) => details(row) },
      { accessorKey: "ipAddress", header: "IP address", enableSorting: false, meta: { defaultHidden: true, className: "text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => row.ipAddress ?? "—" },
    ];
  }, [businessId, isAdmin]);

  return (
    <LogList
      storageKey="activity-log"
      businessId={businessId}
      serverSnapshot={serverSnapshot}
      rows={rows}
      pagination={pagination}
      columns={columns}
      noun="activity"
      empty="No activity yet"
      filters={[
        ...(isAdmin ? [{ key: "user" as const, label: "User", all: "All users", options: users.map((user) => ({ value: user.id, label: user.name })) }] : []),
        { key: "action", label: "Action", all: "All actions", options: actions },
        { key: "type", label: "Type", all: "All types", options: types },
      ]}
      csv={CSV}
      rowHref={(row) => activityEntityHref(businessId, row) ?? undefined}
    />
  );
}
