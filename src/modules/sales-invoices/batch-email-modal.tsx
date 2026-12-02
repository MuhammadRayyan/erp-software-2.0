"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Send, TriangleAlert } from "lucide-react";
import { toast } from "@/lib/toast";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoTip } from "@/components/ui/info-tip";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { batchSendDocumentEmailsAction } from "@/modules/email/actions";

export interface BatchEmailInvoiceItem {
  id: string;
  invoiceNumber: string;
  customerName: string;
  customerEmail?: string | null;
  totalMinor: number;
  currencyCode: string;
}

/**
 * Emails several invoices at once, each to its customer, using the invoice
 * email template and the sender's signature. Sending runs in the background:
 * the window closes straight away and a notification reports the outcome.
 */
export function BatchEmailModal({
  open,
  onOpenChange,
  businessId,
  invoices,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  businessId: string;
  invoices: BatchEmailInvoiceItem[];
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const [customNote, setCustomNote] = useState("");
  const [attachPdf, setAttachPdf] = useState(true);

  const eligibleInvoices = invoices.filter((i) => Boolean(i.customerEmail?.trim()));
  const missingEmailCount = invoices.length - eligibleInvoices.length;
  const count = eligibleInvoices.length;
  const plural = (n: number) => (n === 1 ? "invoice" : "invoices");

  const handleSendBatch = () => {
    if (!count) return;
    const ids = eligibleInvoices.map((i) => i.id);
    const note = customNote.trim() || undefined;
    onOpenChange(false);
    const toastId = toast.loading(`Sending ${count} ${plural(count)}…`);
    batchSendDocumentEmailsAction(businessId, "sales-invoice", ids, { customNote: note, attachPdf })
      .then((result) => {
        const sentEmails = { label: "Sent Emails", onClick: () => router.push(`/b/${businessId}/emails`) };
        if (result.failedCount === 0 && result.skippedCount === 0) {
          toast.success(`${result.sentCount} ${plural(result.sentCount)} sent`, { id: toastId, action: sentEmails });
        } else if (result.sentCount > 0) {
          toast.warning(`${result.sentCount} sent, ${result.failedCount + result.skippedCount} not sent`, {
            id: toastId,
            description: "Open Sent Emails to see which ones failed and why.",
            duration: 15_000,
            action: sentEmails,
          });
        } else {
          toast.error(`No invoices were sent`, {
            id: toastId,
            description: result.errors[0]?.error ?? "Open Sent Emails to see why.",
            duration: 15_000,
            action: sentEmails,
          });
        }
        if (result.sentCount > 0) {
          setCustomNote("");
          onSuccess?.();
        }
      })
      .catch(() => {
        toast.error("Sending was interrupted", {
          id: toastId,
          description: "Some invoices may have been sent. Check Sent Emails before trying again.",
          duration: 15_000,
        });
      });
  };

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogTitle className="flex items-center gap-2">
          <Mail className="size-4 text-muted-foreground" />
          Email {invoices.length} {plural(invoices.length)}
        </DialogTitle>
        <DialogDescription>Each customer gets their invoice using your invoice email template and signature.</DialogDescription>

        <div className="mt-4 space-y-4">
          {missingEmailCount > 0 && (
            <Callout tone="warning" icon={TriangleAlert}>
              {missingEmailCount} of {invoices.length} {plural(invoices.length)} can&apos;t be sent because the customer has
              no email address.
            </Callout>
          )}

          <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface-raised">
            {invoices.map((inv) => {
              const hasEmail = Boolean(inv.customerEmail?.trim());
              return (
                <div key={inv.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium text-foreground">
                      {inv.invoiceNumber} · {inv.customerName}
                    </span>
                    <span className={hasEmail ? "truncate text-muted-foreground" : "font-medium text-danger"}>
                      {hasEmail ? inv.customerEmail : "No email address"}
                    </span>
                  </div>
                  <span className="money shrink-0 font-medium">{formatMoney(inv.totalMinor, inv.currencyCode)}</span>
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <label htmlFor="batch-note" className="text-[13px] font-medium text-foreground">
                Note to customers <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <InfoTip label="About the note">Added to every email, between the message and your signature.</InfoTip>
            </div>
            <Textarea
              id="batch-note"
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="e.g. Kindly arrange payment by the due date."
              rows={3}
            />
          </div>

          <div className="flex items-center gap-2.5 text-sm">
            <Checkbox id="batch-attach-pdf" checked={attachPdf} onCheckedChange={(value) => setAttachPdf(value === true)} />
            <label htmlFor="batch-attach-pdf" className="cursor-pointer">
              Attach each invoice as a PDF
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button press type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSendBatch} disabled={count === 0}>
              <Send className="size-4" />
              Send {count} {count === 1 ? "email" : "emails"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
