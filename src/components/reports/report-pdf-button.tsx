"use client";

import { useSearchParams } from "next/navigation";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Opens the report on screen as a PDF, with the filters in its address. `report`: its name in report-prints.ts. */
export function ReportPdfButton({ businessId, report }: { businessId: string; report: string }) {
  const query = useSearchParams().toString();
  return (
    <Button permission="export" permissionModule="reports" asChild variant="secondary">
      <a href={`/api/businesses/${businessId}/reports/${report}/pdf${query ? `?${query}` : ""}`} target="_blank" rel="noreferrer">
        <FileText className="size-4" /> PDF
      </a>
    </Button>
  );
}
