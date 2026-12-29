"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, ExternalLink, FileText, Mail, Paperclip, PenLine, Send, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/ui/rich-text-editor-lazy";
import { FormError } from "@/components/form-error";
import { cn } from "@/lib/cn";
import { useAccountFeature } from "@/components/permissions-provider";
import { getEmailAttachmentLimitAction, sendDocumentEmailAction, type SendDocumentEmailResult } from "./actions";
import { MAX_EXTRA_ATTACHMENTS, archiveRejection, attachmentRejection, formatFileSize, isZipName, type EmailAttachmentLimit } from "./attachment-rules";
import { EmailNotConnected } from "./email-not-connected";
import { documentEmailLabel } from "./email-document-labels";
import { renderEmail } from "./email-layout";
import { leftoverField, leftoverMessage } from "./email-template-types";
import type { DocumentEmailDefaults } from "./email-defaults";

export type { DocumentEmailDefaults };

type DocumentEmailDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  businessId: string;
  documentType: string;
  documentId: string;
  documentNumber: string;
  defaults: DocumentEmailDefaults;
  /** Whether the PDF can be attached. Defaults to true. */
  pdfAvailable?: boolean;
  /** A statement's period and currency. */
  statement?: { from?: string; to?: string; currency?: string };
};

/**
 * Compose window for emailing a document. The message (with the signature
 * already added below it) is edited as formatted text, never as HTML source.
 * On send, the server cleans the message, wraps it in the business's email
 * layout, attaches the PDF and records it in Sent Emails. Never shown while
 * the platform admin has emailing documents off for the account.
 */
export function DocumentEmailDialog(props: DocumentEmailDialogProps) {
  const emailOn = useAccountFeature("email.send_documents");
  if (!emailOn) return null;
  if (props.defaults.connected) return <DocumentEmailCompose {...props} />;
  return (
    <DialogRoot open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogTitle>Email {props.documentNumber}</DialogTitle>
        <EmailNotConnected canConnect={props.defaults.canConnect} pdfHref={props.pdfAvailable === false ? undefined : pdfUrlOf(props)} />
      </DialogContent>
    </DialogRoot>
  );
}

const pdfUrlOf = ({ businessId, documentType, documentId, statement }: DocumentEmailDialogProps) =>
  `/api/businesses/${businessId}/documents/${documentType}/${documentId}/pdf${statement ? `?${new URLSearchParams(Object.entries(statement).filter(([, value]) => value) as [string, string][])}` : ""}`;

function DocumentEmailCompose({
  open,
  onOpenChange,
  businessId,
  documentType,
  documentId,
  documentNumber,
  defaults,
  pdfAvailable,
  statement,
}: DocumentEmailDialogProps) {
  const router = useRouter();
  const [to, setTo] = useState(defaults.to);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(defaults.subject);
  const [messageHtml, setMessageHtml] = useState(`${defaults.messageHtml}${defaults.signatureHtml}`);
  const [editorKey, setEditorKey] = useState(0);
  const [attachPdf, setAttachPdf] = useState(true);
  const [sendCopyToMe, setSendCopyToMe] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [limit, setLimit] = useState<EmailAttachmentLimit | null>(null);
  const [pdfSize, setPdfSize] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const withPdf = pdfAvailable !== false;
  const fileName = `${documentNumber}.pdf`;
  const pdfUrl = pdfUrlOf({ open, onOpenChange, businessId, documentType, documentId, documentNumber, defaults, statement });

  // Reset when the page hands over other defaults (another document, or it was changed); a page that was only read again keeps what is written.
  const defaultsNow = JSON.stringify(defaults);
  const [defaultsKey, setDefaultsKey] = useState(defaultsNow);
  if (defaultsNow !== defaultsKey) {
    setDefaultsKey(defaultsNow);
    setTo(defaults.to);
    setCc("");
    setBcc("");
    setShowCc(false);
    setShowBcc(false);
    setSubject(defaults.subject);
    setMessageHtml(`${defaults.messageHtml}${defaults.signatureHtml}`);
    setEditorKey((key) => key + 1);
    setAttachPdf(true);
    setSendCopyToMe(false);
    setFiles([]);
    setPdfSize(null);
    setPreview(false);
    setError("");
    setFieldErrors({});
  }

  // The sending limit (from the mail server) and the PDF's size, once the window opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (!limit) getEmailAttachmentLimitAction(businessId).then((value) => { if (!cancelled) setLimit(value); }).catch(() => undefined);
    if (withPdf && pdfSize === null) {
      fetch(pdfUrl).then((response) => (response.ok ? response.blob() : null)).then((blob) => { if (!cancelled && blob) setPdfSize(blob.size); }).catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [open, limit, withPdf, pdfSize, pdfUrl, businessId]);

  const usedBytes = files.reduce((sum, file) => sum + file.size, withPdf && attachPdf ? pdfSize ?? 0 : 0);

  /** Adds files in order while they fit; says which were left out and why. Zips are opened to check what is inside. */
  async function addFiles(list: FileList | File[]) {
    const added: File[] = [];
    const refused: string[] = [];
    let used = usedBytes;
    for (const file of Array.from(list)) {
      const rejection = attachmentRejection(file.name, file.size)
        ?? (isZipName(file.name) ? archiveRejection(file.name, new Uint8Array(await file.arrayBuffer())) : null);
      if (rejection) refused.push(rejection);
      else if (files.length + added.length >= MAX_EXTRA_ATTACHMENTS) refused.push(`${file.name}: up to ${MAX_EXTRA_ATTACHMENTS} files can be added.`);
      else if (files.some((existing) => existing.name === file.name && existing.size === file.size)) continue;
      else if (limit && used + file.size > limit.maxBytes) refused.push(`${file.name} (${formatFileSize(file.size)}) doesn't fit: the limit is ${formatFileSize(limit.maxBytes)} per email.`);
      else {
        added.push(file);
        used += file.size;
      }
    }
    if (added.length) setFiles((current) => [...current, ...added]);
    if (refused.length) toast.error(refused.length === 1 ? "A file wasn't attached" : `${refused.length} files weren't attached`, { description: refused.join("\n"), duration: 10_000 });
  }

  const clearFieldError = (field: string) =>
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });

  /** Checks the fields before the window closes, so most mistakes are fixed in place. */
  function validate(): Record<string, string[]> {
    const errors: Record<string, string[]> = {};
    const toList = splitAddresses(to);
    if (toList.length === 0) errors.to = ["Enter at least one recipient."];
    else if (!toList.every(isEmailAddress)) errors.to = ["Enter valid email addresses separated by commas."];
    if (cc.trim() && !splitAddresses(cc).every(isEmailAddress)) errors.cc = ["Enter valid Cc addresses separated by commas."];
    if (bcc.trim() && !splitAddresses(bcc).every(isEmailAddress)) errors.bcc = ["Enter valid Bcc addresses separated by commas."];
    if (!subject.trim()) errors.subject = ["Subject is required."];
    if (!hasMessageContent(messageHtml)) errors.messageHtml = ["Write a message before sending."];
    // A template's field nothing filled in, or one typed by hand.
    const [inSubject, inMessage] = [leftoverField(subject), leftoverField(messageHtml.replace(/<[^>]*>/g, ""))];
    if (inSubject) errors.subject = [leftoverMessage(inSubject)];
    if (inMessage) errors.messageHtml = [leftoverMessage(inMessage)];
    return errors;
  }

  function showErrors(errors: Record<string, string[]>) {
    setFieldErrors(errors);
    if (errors.cc) setShowCc(true);
    if (errors.bcc) setShowBcc(true);
    if (errors.messageHtml) setPreview(false);
  }

  /**
   * Sending (PDF + mail server) can take several seconds, so it runs in the
   * background: the window closes at once and a notification reports the
   * result, with a link to the Sent Emails record when something went wrong.
   */
  function handleSend() {
    setError("");
    const errors = validate();
    if (Object.keys(errors).length > 0) {
      showErrors(errors);
      return;
    }
    if (limit && limit.maxBytes > 0 && usedBytes > limit.maxBytes) {
      setError(`The attachments come to ${formatFileSize(usedBytes)}; the limit is ${formatFileSize(limit.maxBytes)} per email. Remove some files.`);
      return;
    }
    setFieldErrors({});
    onOpenChange(false);

    const toastId = toast.loading(`Sending ${documentNumber}…`);
    const releaseGuard = holdPageWhileSending();
    const payload = { to, cc, bcc, sendCopyToMe, subject, messageHtml, attachPdf: withPdf ? attachPdf : false, statement };
    // Added files go as an upload (too large for an action); otherwise the action.
    const sending: Promise<SendDocumentEmailResult> = files.length
      ? (() => {
          const form = new FormData();
          form.set("payload", JSON.stringify({ ...payload, documentNumber }));
          for (const file of files) form.append("attachments", file, file.name);
          return fetch(`/api/businesses/${businessId}/documents/${documentType}/${documentId}/email`, { method: "POST", body: form })
            .then((response) => response.json() as Promise<SendDocumentEmailResult>);
        })()
      : sendDocumentEmailAction(businessId, documentType, documentId, documentNumber, payload);
    sending
      .then((result) => {
        if (result.error) {
          // Nothing was sent (e.g. the PDF could not be made). Keep the draft so it can be fixed.
          setError(result.error);
          if (result.fieldErrors) showErrors(result.fieldErrors);
          toast.error(`${documentNumber} was not sent`, {
            id: toastId,
            description: result.error,
            duration: 12_000,
            action: { label: "Edit email", onClick: () => onOpenChange(true) },
          });
          return;
        }
        if (result.status === "sent") {
          toast.success(`${documentNumber} sent`, {
            id: toastId,
            description: `To ${to}`,
            action: { label: "View", onClick: () => router.push(`/b/${businessId}/emails/${result.emailId}`) },
          });
          // The next email starts afresh.
          setDefaultsKey("");
          router.refresh();
        } else {
          // The text stays in the window, for another try.
          const reason = result.failureReason ?? "The mail server didn't accept the message.";
          setError(reason);
          toast.error(`${documentNumber} was not sent`, {
            id: toastId,
            description: reason,
            duration: 15_000,
            action: { label: "Edit email", onClick: () => onOpenChange(true) },
          });
        }
      })
      .catch(() => {
        toast.error(`${documentNumber} was not sent`, {
          id: toastId,
          description: "The connection was interrupted. Check Sent emails before trying again.",
          duration: 15_000,
          action: { label: "Sent emails", onClick: () => router.push(`/b/${businessId}/settings/email?tab=sent-emails`) },
        });
      })
      .finally(releaseGuard);
  }

  const previewHtml = preview
    ? renderEmail(defaults.emailStyle, {
        businessName: defaults.businessName,
        documentLabel: documentEmailLabel(documentType),
        documentNumber,
        messageHtml,
        attachmentName: [withPdf && attachPdf ? fileName : null, ...files.map((file) => file.name)].filter(Boolean).join(", ") || null,
      })
    : "";

  return (
    <DialogRoot unsaved={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle className="flex items-center gap-2">
          <Mail className="size-4 text-muted-foreground" />
          Email {documentNumber}
        </DialogTitle>

        <div className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="email-to" required>To</Label>
              <div className="flex items-center gap-1 text-xs">
                {!showCc ? (
                  <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-muted-foreground" onClick={() => setShowCc(true)}>
                    Cc
                  </Button>
                ) : null}
                {!showBcc ? (
                  <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-muted-foreground" onClick={() => setShowBcc(true)}>
                    Bcc
                  </Button>
                ) : null}
              </div>
            </div>
            <Input
              id="email-to"
              value={to}
              onChange={(e) => { setTo(e.target.value); clearFieldError("to"); }}
              aria-invalid={Boolean(fieldErrors.to)}
              className={cn(fieldErrors.to && "border-danger")}
            />
            {fieldErrors.to?.[0] ? <p className="field-error">{fieldErrors.to[0]}</p> : null}
          </div>

          {showCc ? (
            <FormField label="Cc" htmlFor="email-cc" error={fieldErrors.cc?.[0]} info="Separate addresses with commas.">
              <Input id="email-cc" autoFocus value={cc} onChange={(e) => { setCc(e.target.value); clearFieldError("cc"); }} />
            </FormField>
          ) : null}
          {showBcc ? (
            <FormField
              label="Bcc"
              htmlFor="email-bcc"
              error={fieldErrors.bcc?.[0]}
              info="Other recipients don't see these addresses. Separate addresses with commas."
            >
              <Input id="email-bcc" autoFocus value={bcc} onChange={(e) => { setBcc(e.target.value); clearFieldError("bcc"); }} />
            </FormField>
          ) : null}

          <FormField label="Subject" htmlFor="email-subject" required error={fieldErrors.subject?.[0]}>
            <Input id="email-subject" value={subject} onChange={(e) => { setSubject(e.target.value); clearFieldError("subject"); }} />
          </FormField>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span id="email-message-label" className="text-[13px] font-medium text-foreground">
                Message
              </span>
              <SegmentedControl
                ariaLabel="Message view"
                value={preview ? "preview" : "write"}
                onValueChange={(value) => setPreview(value === "preview")}
                options={[
                  { value: "write", label: <><PenLine className="size-3.5" />Write</> },
                  { value: "preview", label: <><Eye className="size-3.5" />Preview</> },
                ]}
              />
            </div>
            <div className={cn(preview && "hidden")}>
              <RichTextEditor
                key={editorKey}
                id="email-message"
                ariaLabel="Message"
                defaultValue={messageHtml}
                onChange={(html) => { setMessageHtml(html); clearFieldError("messageHtml"); }}
                invalid={Boolean(fieldErrors.messageHtml)}
                minHeightClass="min-h-56"
              />
            </div>
            {preview ? (
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={previewHtml}
                className="h-[28rem] w-full rounded-md border border-border bg-white"
              />
            ) : null}
            {fieldErrors.messageHtml?.[0] ? <p className="field-error">{fieldErrors.messageHtml[0]}</p> : null}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-foreground">Attachments</span>
              {limit && limit.maxBytes > 0 ? (
                <span className={cn("text-xs tabular-nums", usedBytes > limit.maxBytes ? "text-danger" : "text-muted-foreground")}>
                  {formatFileSize(usedBytes)} of {formatFileSize(limit.maxBytes)}
                </span>
              ) : null}
            </div>
            <ul className="divide-y divide-border rounded-md border border-border">
              {withPdf ? (
                <li className="flex items-center gap-2.5 px-3 py-2 text-sm">
                  <Checkbox id="email-attach" checked={attachPdf} onCheckedChange={(value) => setAttachPdf(value === true)} aria-label={`Attach ${fileName}`} />
                  <label htmlFor="email-attach" className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                    <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium">{fileName}</span>
                  </label>
                  {pdfSize !== null ? <span className="text-xs tabular-nums text-muted-foreground">{formatFileSize(pdfSize)}</span> : null}
                  <a href={pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                    View
                    <ExternalLink className="size-3" />
                  </a>
                </li>
              ) : null}
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center gap-2.5 px-3 py-2 text-sm">
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{formatFileSize(file.size)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
                    className="rounded p-0.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
              <li
                onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => { event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) void addFiles(event.dataTransfer.files); }}
                className={cn("flex items-center justify-center gap-1.5 px-3 py-3 text-sm text-muted-foreground transition-colors", dragging && "bg-accent text-accent-foreground")}
              >
                Drop files here or
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => fileInput.current?.click()}>
                  browse
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  aria-label="Add attachments"
                  onChange={(event) => { if (event.target.files?.length) void addFiles(Array.from(event.target.files)); event.target.value = ""; }}
                />
              </li>
            </ul>
          </div>

          <CheckboxField id="email-copy-me" checked={sendCopyToMe} onCheckedChange={(value) => setSendCopyToMe(value === true)} label="Send me a copy" />

          {error ? <FormError message={error} /> : null}

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button press variant="secondary" onClick={(e) => { e.stopPropagation(); onOpenChange(false); }}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleSend(); }}
            >
              <Send className="size-4" />
              Send
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function splitAddresses(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.match(/<([^>]+)>/)?.[1]?.trim() ?? part);
}

function isEmailAddress(value: string) {
  return ADDRESS.test(value);
}

function hasMessageContent(html: string) {
  if (/<img\s/i.test(html)) return true;
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim().length > 0;
}

let sendsInFlight = 0;
function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

/** While an email is still being sent, closing or reloading the tab asks first. */
function holdPageWhileSending() {
  sendsInFlight += 1;
  if (sendsInFlight === 1) window.addEventListener("beforeunload", warnBeforeLeaving);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    sendsInFlight -= 1;
    if (sendsInFlight === 0) window.removeEventListener("beforeunload", warnBeforeLeaving);
  };
}
