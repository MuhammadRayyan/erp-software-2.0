"use client";

import { useState } from "react";
import { FileArchive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getBusinessTodayIso } from "@/core/format";
import { toast } from "@/lib/toast";

/** The server makes this many PDFs at a time (batch-pdf/route.ts). */
const MOST = 100;

/** The PDFs of the ticked documents in one ZIP file, for the bar under a document list. */
export function DownloadZipButton({ businessId, kind, ids, disabled, filePrefix }: { businessId: string; kind: string; ids: string[]; disabled?: boolean; filePrefix: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    if (ids.length > MOST) return void toast.error(`Choose at most ${MOST} for one ZIP file.`);
    setBusy(true);
    try {
      toast.loading("Preparing the PDFs…", { id: "batch-pdf" });
      const response = await fetch(`/api/businesses/${businessId}/documents/${kind}/batch-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentIds: ids }),
      });
      if (!response.ok) throw new Error("Batch download failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${filePrefix}-${getBusinessTodayIso()}.zip`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Download started", { id: "batch-pdf" });
    } catch {
      toast.error("Could not create the ZIP file. Try again.", { id: "batch-pdf" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button permission="export" type="button" variant="secondary" size="sm" onClick={download} loading={busy} disabled={disabled} className="h-8 gap-1.5 text-xs">
      <FileArchive className="size-3.5" /> Download ZIP
    </Button>
  );
}
