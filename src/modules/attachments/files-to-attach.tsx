"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { FileText, Paperclip, X } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { formatBytes } from "@/core/format";
import { takesOver } from "@/hooks/use-fill-from";
import type { SavedAnswer } from "@/lib/open-saved";
import { toast } from "@/lib/toast";
import { uploadFile } from "@/lib/upload-file";
import { withParams } from "@/lib/way-back";
import { ATTACHMENT_LIMITS, attachmentDocument, attachmentUrlType, type AttachmentDocumentType } from "./attachment-documents";

/** The files that could not be stored after a save, by name with "/" between them: the Attachments tab of the record says so. */
export const NOT_ATTACHED = "notAttached";

export const attachmentsUrl = (businessId: string, documentType: AttachmentDocumentType, documentId: string) =>
  `/api/businesses/${businessId}/documents/${attachmentUrlType(documentType)}/${documentId}/attachments`;

export const uploadAttachment = (url: string, file: File) =>
  uploadFile(url, file, { maxBytes: ATTACHMENT_LIMITS.maxBytes, tooLarge: "Files must be 10 MB or smaller.", fallbackError: "The file couldn't be attached." });

/** Files of forms that were left for a moment, by address: a File can't be kept with the typed text, so this lasts as long as the tab isn't reloaded. */
const leftBehind = new Map<string, File[]>();

/**
 * "Attach file" on the form of a record that isn't there yet. The files wait
 * in the form; once the first save gave the record an id, `finish` stores them
 * one after another and opens the next page, or the record's Attachments when
 * one failed. The save action is asked to answer instead of redirecting while
 * `waiting` (`savedAnswer`), and the submit handler returns what `finish` does.
 *
 * `accept`: `ATTACHMENT_ACCEPT`, or undefined where files can't be attached
 * (a record that exists has its Attachments tab; the feature is off).
 */
export function useFilesToAttach({ businessId, documentType, accept, busy, putBackCount }: {
  businessId: string;
  documentType: AttachmentDocumentType;
  accept: string | undefined;
  busy: boolean;
  /** `form.unfinished.putBackCount`: with the text the files come back too. */
  putBackCount: number;
}): { field: ReactNode; waiting: boolean; finish: (saved: SavedAnswer) => Promise<true> } {
  const router = useRouter();
  const pathname = usePathname();
  const mayAttach = useActionPermission("edit", documentType === "bank_transaction" ? "expenses" : attachmentDocument(documentType).module) && accept !== undefined;
  const inputRef = useRef<HTMLInputElement>(null);
  // Choosing an order in the form draws it anew.
  const [files, setFiles] = useState<File[]>(() => (takesOver() ? leftBehind.get(pathname) ?? [] : []));
  const [error, setError] = useState("");

  useEffect(() => {
    if (putBackCount) setFiles((now) => (now.length ? now : leftBehind.get(pathname) ?? []));
  }, [putBackCount, pathname]);

  function keep(next: File[]) {
    setFiles(next);
    leftBehind.set(pathname, next);
  }

  function add(chosen: File[]) {
    const allowed = new Set(accept?.split(","));
    const refused = chosen.find((file) => file.size > ATTACHMENT_LIMITS.maxBytes) ? "Files must be 10 MB or smaller."
      : chosen.some((file) => !allowed.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase())) ? "Attach a PDF, a photo, or a Word, Excel, CSV, text or email file."
      : files.length + chosen.length > ATTACHMENT_LIMITS.perDocument ? `Up to ${ATTACHMENT_LIMITS.perDocument} files.` : "";
    setError(refused);
    if (!refused) keep([...files, ...chosen]);
  }

  async function finish({ id, href, page }: SavedAnswer): Promise<true> {
    const url = attachmentsUrl(businessId, documentType, id);
    const failed: string[] = [];
    for (const file of files) {
      try {
        await uploadAttachment(url, file);
      } catch (reason) {
        failed.push(file.name);
        toast.error(`${file.name}: ${reason instanceof Error ? reason.message : "The file couldn't be attached."}`);
      }
    }
    leftBehind.delete(pathname);
    router.replace(failed.length ? withParams(page, { tab: "attachments", [NOT_ATTACHED]: failed.join("/") }) : href);
    return true;
  }

  const field = mayAttach && (
    <div className="mt-4 space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-label="Files to attach"
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (chosen.length) add(chosen);
        }}
      />
      {files.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border" aria-label="Files">
          {files.map((file, index) => (
            <li key={`${file.name} ${index}`} className="flex items-center gap-2.5 py-1 pl-3 pr-1 text-sm">
              <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(file.size)}</span>
              <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Remove ${file.name}`} onClick={() => keep(files.filter((_, at) => at !== index))}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" size="sm" variant="secondary" disabled={busy || files.length >= ATTACHMENT_LIMITS.perDocument} onClick={() => inputRef.current?.click()}>
        <Paperclip className="size-4" /> Attach file
      </Button>
      <FieldError name="files" message={error || undefined} />
    </div>
  );
  return { field, waiting: files.length > 0, finish };
}
