"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { exportCsv, type CsvColumn } from "@/lib/export-csv";
import type { PermissionScope } from "@/core/permissions/module-access";
import { toast } from "@/lib/toast";

type ExportCsvButtonProps<T extends Record<string, any> = Record<string, any>> = {
  filename: string;
  columns: CsvColumn<T>[];
  data: T[];
  totalCount?: number;
  /** Fetches every matching row, so a list that holds one page still exports them all. */
  loadAll?: () => Promise<{ rows?: T[]; error?: string }>;
  label?: string;
  permissionModule?: PermissionScope | PermissionScope[];
  className?: string;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "default" | "sm" | "lg" | "icon";
};

export function ExportCsvButton<T extends Record<string, any> = Record<string, any>>({
  filename,
  columns,
  data,
  totalCount,
  loadAll,
  label,
  permissionModule,
  className,
  variant = "secondary",
  size = "default",
}: ExportCsvButtonProps<T>) {
  const isTruncated = totalCount != null && totalCount > data.length;
  const [loading, setLoading] = useState(false);
  const pageOnly = isTruncated && !loadAll;
  const buttonLabel = label ?? (pageOnly ? `Export page (${data.length})` : "Export CSV");
  const title = pageOnly
    ? `Exports the ${data.length} visible rows on this page out of ${totalCount} matching records`
    : "Export to CSV";

  async function run() {
    if (!isTruncated || !loadAll) return exportCsv(filename, columns, data);
    setLoading(true);
    const result = await loadAll().catch(() => ({ rows: undefined, error: undefined }));
    setLoading(false);
    if (result.rows) exportCsv(filename, columns, result.rows);
    else toast.error(result.error ?? "The list couldn't be exported. Try again.");
  }

  return (
    <Button
      permission="export"
      permissionModule={permissionModule}
      type="button"
      variant={variant}
      size={size}
      className={className}
      onClick={() => void run()}
      loading={loading}
      title={title}
      disabled={data.length === 0}
    >
      <Download className="size-3.5" aria-hidden="true" />
      <span>{buttonLabel}</span>
    </Button>
  );
}
