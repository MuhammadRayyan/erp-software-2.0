"use client";

import { shownNumber } from "@/lib/document-name";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Send, TriangleAlert } from "lucide-react";
import { toast } from "@/lib/toast";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { FormError } from "@/components/form-error";
import { saveAnswer } from "@/lib/action-result";
import { shortList } from "@/lib/and-list";
import { batchSendInvoiceEmailsAction, checkInvoiceEmailsAction } from "@/modules/email/actions";
import { EmailNotConnected } from "@/modules/email/email-not-connected";
import { Label } from "@/components/ui/label";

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
  // What the server says about each one: the list only knows its own page.
  const [check, setCheck] = useState<Awaited<ReturnType<typeof checkInvoiceEmailsAction>> | null>(null);
  const ids = invoices.map((invoice) => invoice.id).join(",");
  useEffect(() => {
    if (!open) return;
    let current = true;
    saveAnswer(checkInvoiceEmailsAction(businessId, ids.split(","))).then((answer) => { if (current) setCheck(answer); });
    return () => { current = false; setCheck(null); };
  }, [open, businessId, ids]);

  const leftOut = check?.leftOut ?? {};
  const going = check && !check.error ? invoices.filter((invoice) => !leftOut[invoice.id]) : [];
  const count = going.length;
  const plural = (n: number) => (n === 1 ? "invoice" : "invoices");

  const handleSendBatch = () => {
    if (!count) return;
    const note = customNote.trim() || undefined;
    onOpenChange(false);
    const toastId = toast.loading(`Sending ${count} ${plural(count)}…`);
    batchSendInvoiceEmailsAction(businessId, going.map((invoice) => invoice.id), { customNote: note, attachPdf })
      .then(({ sentCount, notSent, error }) => {
        const action = { label: "Sent emails", onClick: () => router.push(`/b/${businessId}/settings/email?tab=sent-emails`) };
        const why = error ?? shortList(notSent.map((entry) => `${shownNumber(entry.number)}: ${entry.error}`));
        if (!error && notSent.length === 0) toast.success(`${sentCount} ${plural(sentCount)} sent`, { id: toastId, action });
        else if (sentCount > 0) toast.warning(`${sentCount} sent, ${notSent.length} not sent`, { id: toastId, description: why, duration: 15_000, action });
        else toast.error("No invoices were sent", { id: toastId, description: why, duration: 15_000, action });
        if (sentCount > 0) {
          setCustomNote("");
          onSuccess?.();
        }
      })
      .catch(() => {
        toast.error("Sending was interrupted", {
          id: toastId,
          description: "Some invoices may have been sent. Check Sent emails before trying again.",
          duration: 15_000,
        });
      });
  };

  if (check?.connected === false) {
    return (
      <DialogRoot open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogTitle>Email {invoices.length} {plural(invoices.length)}</DialogTitle>
          <EmailNotConnected canConnect={Boolean(check.canConnect)} />
        </DialogContent>
      </DialogRoot>
    );
  }

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined}>
        <DialogTitle className="flex items-center gap-2">
          <Mail className="size-4 text-muted-foreground" />
          Email {invoices.length} {plural(invoices.length)}
        </DialogTitle>

        <div className="mt-4 space-y-4">
          {check?.error && <FormError message={check.error} />}
          {check && !check.error && count < invoices.length && (
            <Callout tone="warning" icon={TriangleAlert}>
              {invoices.length - count} of {invoices.length} {plural(invoices.length)} {invoices.length - count === 1 ? "is" : "are"} left out.
            </Callout>
          )}

          <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface-raised">
            {invoices.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-foreground">
                    {shownNumber(inv.invoiceNumber)} · {inv.customerName}
                  </span>
                  <span className={leftOut[inv.id] ? "font-medium text-danger" : "truncate text-muted-foreground"}>
                    {leftOut[inv.id] ? `Left out: ${leftOut[inv.id]}` : inv.customerEmail}
                  </span>
                </div>
                <span className="money shrink-0 font-medium">{formatMoney(inv.totalMinor, inv.currencyCode)}</span>
              </div>
            ))}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="batch-note">
                Note to customers
              </Label>
              <InfoTip label="About the note">Added to every email, between the message and your signature.</InfoTip>
            </div>
            <Textarea
              id="batch-note"
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              rows={3}
            />
          </div>

          <CheckboxField id="batch-attach-pdf" checked={attachPdf} onCheckedChange={(value) => setAttachPdf(value === true)} label="Attach each invoice as a PDF" />

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button press type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSendBatch} loading={open && !check} disabled={count === 0}>
              <Send className="size-4" />
              {check ? `Send ${count} ${count === 1 ? "email" : "emails"}` : "Send"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
