"use client";

import { useSearchParams } from "next/navigation";
import { Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reportFileScope } from "@/core/permissions/module-access";

/**
 * CSV and PDF of the report on screen, with the filters in its address.
 * `report`: its name in report-prints.ts. `csv={false}` where the page has a
 * CSV with more columns of its own.
 */
export function ReportExportButtons({ businessId, report, csv = true }: { businessId: string; report: string; csv?: boolean }) {
  const query = useSearchParams().toString();
  const href = (format: "csv" | "pdf") => `/api/businesses/${businessId}/reports/${report}/${format}${query ? `?${query}` : ""}`;
  return (
    <>
      {csv ? (
        <Button permission="export" permissionModule={reportFileScope(report)} asChild variant="secondary">
          <a href={href("csv")}><Download className="size-4" /> Export CSV</a>
        </Button>
      ) : null}
      <Button permission="export" permissionModule={reportFileScope(report)} asChild variant="secondary">
        <a href={href("pdf")} target="_blank" rel="noreferrer"><FileText className="size-4" /> PDF</a>
      </Button>
    </>
  );
}
