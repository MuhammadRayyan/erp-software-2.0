"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";
import { uploadFile } from "@/lib/upload-file";

const ACCEPT = "application/pdf,image/png,image/jpeg,image/webp,image/heic,image/heif,.pdf,.png,.jpg,.jpeg,.webp,.heic,.heif";
const MAX_BYTES = 10 * 1024 * 1024;

/** Upload a supplier's bill; AI reads it and a new purchase invoice opens filled from it. */
export function UploadBillButton({ businessId }: { businessId: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState<string | null>(null);

  async function upload(file: File) {
    if (file.size > MAX_BYTES) {
      toast.error("The file must be 10 MB or smaller.");
      return;
    }
    setReading(file.name);
    try {
      const result = await uploadFile<{ scanId: string }>(`/api/businesses/${businessId}/bill-scans`, file, {
        maxBytes: MAX_BYTES,
        tooLarge: "The file must be 10 MB or smaller.",
        fallbackError: "The bill couldn't be read. Try again.",
      });
      router.push(`/b/${businessId}/purchases/invoices/new?scanId=${result.scanId}`);
    } catch (error) {
      setReading(null);
      toast.error(error instanceof Error ? error.message : "The bill couldn't be read. Try again.");
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <Button permission="create" variant="secondary" onClick={() => inputRef.current?.click()} disabled={Boolean(reading)}>
        <FileUp className="size-4" /> Upload bill
      </Button>
      <DialogRoot open={Boolean(reading)}>
        <DialogContent role="status" onEscapeKeyDown={(event) => event.preventDefault()} onPointerDownOutside={(event) => event.preventDefault()}>
          <DialogTitle>Reading the bill…</DialogTitle>
          <DialogDescription>{reading} · this takes up to a minute for a long bill.</DialogDescription>
          <div className="mt-4 h-1.5 animate-pulse rounded-full bg-primary/60 motion-reduce:animate-none" />
        </DialogContent>
      </DialogRoot>
    </>
  );
}
