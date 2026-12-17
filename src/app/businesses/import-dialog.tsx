"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Database,
  FileArchive,
  FileCheck2,
  LoaderCircle,
  Receipt,
  Upload,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { formatDate } from "@/core/format";

interface ManagerSummary {
  businessName: string;
  trn?: string;
  country: string;
  currency: string;
  customersCount: number;
  suppliersCount: number;
  inventoryItemsCount: number;
  fixedAssetsCount: number;
  projectsCount: number;
  accountsCount: number;
  bankAccountsCount: number;
  salesInvoicesCount: number;
  salesQuotesCount: number;
  salesOrdersCount?: number;
  purchaseInvoicesCount: number;
  receiptsCount?: number;
  paymentsCount?: number;
  bankTransfersCount: number;
  employeesCount?: number;
  payslipsCount?: number;
  journalEntriesCount?: number;
}

interface InspectionResult {
  type: "manager" | "uaemanager" | "ledgerly";
  summary?: ManagerSummary;
  manifest?: {
    originalBusinessName: string;
    exportedAt: string;
    country?: string;
    baseCurrencyCode?: string;
  };
  uploadId?: string;
  error?: string;
}

type ImportResult = {
  businessId?: string;
  businessName?: string;
  source?: string;
  error?: string;
};

/** Posts the form with XMLHttpRequest, which (unlike fetch) reports upload progress. */
function postWithUploadProgress<T>(url: string, body: FormData, onProgress: (percent: number) => void) {
  return new Promise<T>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    request.onload = () => {
      if (request.response && typeof request.response === "object") resolve(request.response as T);
      else reject(new Error(`Unexpected response (${request.status}).`));
    };
    request.onerror = () => reject(new Error("Network error."));
    request.onabort = () => reject(new Error("Upload cancelled."));
    request.send(body);
  });
}

export function ImportDialog() {
  const [open, setOpen] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [inspection, setInspection] = useState<InspectionResult | null>(null);
  const [documentStatus, setDocumentStatus] = useState<"posted" | "draft">("posted");
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      setInspection(null);
      return;
    }

    setInspecting(true);
    setUploadPercent(0);
    setError("");
    setInspection(null);

    const formData = new FormData();
    formData.append("backup", file);

    try {
      const data = await postWithUploadProgress<InspectionResult>("/api/businesses/import/inspect", formData, setUploadPercent);
      if (data.error) {
        setError(data.error);
        setInspection(null);
      } else {
        setInspection(data);
      }
    } catch {
      setError("The backup file could not be read. Try again.");
      setInspection(null);
    } finally {
      setInspecting(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");

    const formData = new FormData(event.currentTarget);
    formData.set("documentStatus", documentStatus);
    // The file was already uploaded for inspection; send its id, not the file again.
    if (inspection?.uploadId) {
      formData.delete("backup");
      formData.set("uploadId", inspection.uploadId);
    }

    let result: ImportResult;
    try {
      const response = await fetch("/api/businesses/import", {
        method: "POST",
        body: formData,
      });
      result = (await response.json()) as ImportResult;
    } catch {
      setPending(false);
      setError("The upload was interrupted. Check your connection and try again.");
      return;
    }
    setPending(false);
    if (result.error) return setError(result.error);

    setOpen(false);
    formRef.current?.reset();
    setInspection(null);
    toast.success(
      result.source === "manager.io"
        ? "Manager.io business workspace migrated successfully!"
        : "Business imported as a separate copy",
    );
    if (result.businessId) router.push(`/b/${result.businessId}/overview`);
  }

  function handleOpenChange(newOpen: boolean) {
    setOpen(newOpen);
    if (!newOpen) {
      setError("");
      setInspection(null);
      setDocumentStatus("posted");
    }
  }

  return (
    <DialogRoot open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="secondary">
          <Upload className="size-4" /> Import
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogTitle>Import business backup</DialogTitle>
        <DialogDescription>
          A UAE Manager backup (<code className="text-xs">.erpbackup</code>) or a Manager.io backup (<code className="text-xs">.manager</code>) becomes a new business.
        </DialogDescription>
        <form ref={formRef} onSubmit={submit} className="mt-5 space-y-4">
          <div className="rounded-lg border border-dashed border-border-strong bg-surface p-4">
            <div className="flex items-center gap-2 mb-2 text-primary font-medium text-sm">
              <FileArchive className="size-5" />
              <span>Backup file</span>
            </div>
            <Label htmlFor="backup" className="sr-only">Backup file</Label>
            <Input
              id="backup"
              name="backup"
              type="file"
              accept=".erpbackup,.manager,application/zip,application/octet-stream"
              onChange={handleFileChange}
              className="mt-1.5 h-auto py-2 file:mr-3 file:border-0 file:bg-transparent file:text-sm"
              required
            />
          </div>

          {inspecting && (
            <div className="rounded-lg border bg-surface p-4 text-sm text-muted-foreground">
              <div className="flex items-center gap-3">
                <LoaderCircle className="size-4 animate-spin text-primary" />
                <span>{uploadPercent < 100 ? `Uploading… ${uploadPercent}%` : "Reading your backup…"}</span>
              </div>
              <div
                role="progressbar"
                aria-label="Upload progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={uploadPercent}
                className="mt-3 h-1.5 overflow-hidden rounded-full bg-border"
              >
                <div
                  className={`h-full rounded-full bg-primary transition-[width] duration-300 ${uploadPercent >= 100 ? "animate-pulse motion-reduce:animate-none" : ""}`}
                  style={{ width: `${uploadPercent}%` }}
                />
              </div>
            </div>
          )}

          {inspection?.type === "manager" && inspection.summary && (
            <Callout tone="info" icon={Database}>
              <div className="space-y-2">
                <p className="font-semibold text-sm text-foreground">Manager.io backup verified</p>
                <ChoiceCardGroup ariaLabel="Document status on import" className="grid-cols-2 gap-2">
                  <ChoiceCard
                    selected={documentStatus === "posted"}
                    onSelect={() => setDocumentStatus("posted")}
                    icon={<FileCheck2 />}
                    title="Posted (recommended)"
                    description="Invoices and bills arrive posted, with their balances and payments."
                    className="p-2.5"
                  />
                  <ChoiceCard
                    selected={documentStatus === "draft"}
                    onSelect={() => setDocumentStatus("draft")}
                    icon={<Receipt />}
                    title="Drafts"
                    description="Everything arrives as a draft for you to check and post."
                    className="p-2.5"
                  />
                </ChoiceCardGroup>
              </div>
            </Callout>
          )}

          {(inspection?.type === "uaemanager" || inspection?.type === "ledgerly") && inspection.manifest && (
            <Callout tone="success" icon={CheckCircle2}>
              <p className="font-medium text-success">UAE Manager backup verified</p>
              <p className="mt-2 text-xs text-muted-foreground">
                Original business: <span className="font-semibold text-foreground">{inspection.manifest.originalBusinessName}</span>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Exported: {formatDate(inspection.manifest.exportedAt)}
              </p>
            </Callout>
          )}

          {error && <FormError message={error} />}

          <div className="flex justify-end gap-2 pt-2">
            <Button press type="button" variant="ghost" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={inspecting} loading={pending}>
              {inspection?.type === "manager" ? "Migrate Manager.io data" : "Import copy"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
