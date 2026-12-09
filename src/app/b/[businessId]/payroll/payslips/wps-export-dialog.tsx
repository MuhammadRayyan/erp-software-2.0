"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2 } from "lucide-react";
import {
  DialogRoot,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import type { WpsSifResult } from "@/modules/payroll/services/wps-service";
import { Callout } from "@/components/ui/callout";
import { actionErrorMessage } from "@/lib/action-result";

interface WpsExportDialogProps {
  businessId: string;
  currency?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WpsExportDialog({
  businessId,
  currency = "AED",
  open,
  onOpenChange,
}: WpsExportDialogProps) {
  const [month, setMonth] = useState(() => getBusinessTodayIso().slice(0, 7));
  const [reference, setReference] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<WpsSifResult | null>(null);
  const [fetchError, setFetchError] = useState("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setFetchError("");

    const params = new URLSearchParams({ preview: "1", month });
    if (reference.trim()) params.set("reference", reference.trim());

    fetch(`/api/businesses/${businessId}/payroll/wps?${params.toString()}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not check the WPS data. Try again.");
        if (active) setPreview(data as WpsSifResult);
      })
      .catch((err) => {
        if (active) setFetchError(actionErrorMessage(err, "Could not check the WPS data. Try again."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, businessId, month, reference]);

  const downloadHref = (() => {
    const params = new URLSearchParams({ month });
    if (reference.trim()) params.set("reference", reference.trim());
    return `/api/businesses/${businessId}/payroll/wps?${params.toString()}`;
  })();

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogTitle className="flex items-center gap-2">
          <FileSpreadsheet className="size-4 text-primary" />
          Export UAE WPS (.SIF) salary file
        </DialogTitle>
        <DialogDescription>
          Generates a CBUAE / MOHRE Wage Protection System Salary Information File (.SIF) from posted payslips.
        </DialogDescription>

        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="wps-month" required>Salary month</Label>
              <Input
                id="wps-month"
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wps-ref">Employer batch reference (optional)</Label>
              <Input
                id="wps-ref"
                placeholder={`PAY-${month}`}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </div>
          </div>

          {loading && (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-raised p-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Checking MOHRE & employee bank details for {month}…
            </div>
          )}

          {fetchError && (
            <Callout tone="danger" role="alert" className="text-danger">
              {fetchError}
            </Callout>
          )}

          {!loading && preview && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg border border-border bg-surface-raised p-3">
                  <p className="text-xs text-muted-foreground">Employees (EDR)</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums">{preview.summary.edrCount}</p>
                </div>
                <div className="rounded-lg border border-border bg-surface-raised p-3">
                  <p className="text-xs text-muted-foreground">Total salary</p>
                  <p className="money mt-1 text-lg font-semibold">
                    {formatMoney(preview.summary.totalSalaryMinor, currency)}
                  </p>
                </div>
                <div className="rounded-lg border border-border bg-surface-raised p-3">
                  <p className="text-xs text-muted-foreground">WPS readiness</p>
                  <div className="mt-1">
                    <Badge tone={preview.valid ? "success" : "danger"}>
                      {preview.valid ? "Ready to export" : `${preview.errors.length} blocking issue(s)`}
                    </Badge>
                  </div>
                </div>
              </div>

              {preview.errors.length > 0 && (
                <Callout tone="danger" icon={AlertTriangle}>
                  <p className="font-medium">Fix before bank submission:</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-xs">
                    {preview.errors.map((err, i) => (
                      <li key={i}>{err.message}</li>
                    ))}
                  </ul>
                </Callout>
              )}

              {preview.warnings.length > 0 && (
                <Callout tone="warning" icon={AlertTriangle}>
                  <p className="font-medium">Warnings</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                    {preview.warnings.map((w, i) => (
                      <li key={i}>{w.message}</li>
                    ))}
                  </ul>
                </Callout>
              )}

              {preview.valid && preview.rows.length > 0 && (
                <Callout tone="success" icon={CheckCircle2}>
                  All {preview.rows.length} posted payslip(s) validated against MOHRE Establishment{" "}
                  <span className="font-mono font-semibold">{preview.summary.employerMolId}</span>. File:{" "}
                  <span className="font-mono">{preview.filename}</span>
                </Callout>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button press type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            {preview?.valid ? (
              <Button permission="export" asChild>
                <a href={downloadHref} download={preview.filename}>
                  <Download className="size-4" /> Download .SIF file
                </a>
              </Button>
            ) : (
              <Button permission="export" disabled>
                <Download className="size-4" /> Download .SIF file
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
