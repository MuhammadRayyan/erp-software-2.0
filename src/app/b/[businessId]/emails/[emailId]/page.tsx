import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { FileText, Paperclip } from "lucide-react";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { requireAnyModule } from "@/core/permissions/require-module";
import { formatBytes, formatDateTime } from "@/core/format";
import { getSentEmail } from "@/modules/email/email-service";
import { parseMailboxes } from "@/modules/email/email-driver";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getRelatedDocumentPath } from "@/modules/email/email-links";
import { sentAttachmentNames } from "@/modules/email/attachment-rules";

export const metadata = { title: "Sent email" };

function displayMailbox(mailboxes: ReturnType<typeof parseMailboxes>): string {
  if (mailboxes.length === 0) return "—";
  return mailboxes
    .map((r) => (r.name ? `${r.name} <${r.email}>` : r.email))
    .join(", ");
}

export default async function SentEmailViewPage({ params }: { params: Promise<{ businessId: string; emailId: string }> }) {
  const { businessId, emailId } = await params;
  const { user } = await requireAnyModule(businessId, ["sales", "purchases", "inventory"]);
  const email = getSentEmail(businessId, user.id, emailId);
  if (!email) notFound();
  const to = parseMailboxes(email.toAddresses);
  const cc = parseMailboxes(email.ccAddresses);
  const attachments = sentAttachmentNames(email.attachmentFilename);
  const bcc = parseMailboxes(email.bccAddresses ?? "");
  const documentPath = getRelatedDocumentPath(businessId, email.relatedEntityType, email.relatedEntityId);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sent emails", href: `/b/${businessId}/settings/email?tab=sent-emails` },
          { label: email.subject },
        ]}
      />
      <PageHeader
        stacked
        title={email.subject}
        badges={<>
          <StatusBadge status={email.status} label={email.status === "sent" ? "Sent" : undefined} />
        </>}
        meta={<>
          <p className="mt-2 text-sm text-muted-foreground">
            {email.status === "failed" ? "Attempted" : "Sent"} {formatDateTime(email.createdAt)}
          </p>
          {email.sentAt && email.sentAt !== email.createdAt && (
            <p className="mt-1 text-xs text-muted-foreground">Delivery timestamp: {formatDateTime(email.sentAt)}</p>
          )}
          {email.errorMessage && (
            <p className="mt-2 text-sm text-danger">Error: {email.errorMessage}</p>
          )}
        </>}
      >
        {documentPath && email.relatedDocumentNumber && (
          <Button asChild variant="secondary">
            <Link href={documentPath}>
              <FileText className="size-4" /> View {email.relatedDocumentNumber}
            </Link>
          </Button>
        )}
      </PageHeader>

      <section className="mb-5 rounded-lg border border-border bg-surface-raised p-5">
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">From</dt>
            <dd className="mt-1 font-medium text-foreground">{email.fromAddress}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">To</dt>
            <dd className="mt-1 text-foreground">{displayMailbox(to)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">CC</dt>
            <dd className="mt-1 text-foreground">{cc.length ? displayMailbox(cc) : "—"}</dd>
          </div>
          {bcc.length ? (
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">BCC</dt>
              <dd className="mt-1 text-foreground">{displayMailbox(bcc)}</dd>
            </div>
          ) : null}
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Message-ID</dt>
            <dd className="mt-1 text-xs text-muted-foreground tabular break-all">{email.messageId}</dd>
          </div>
        </dl>
      </section>

      <section aria-label="Email body preview" className="rounded-lg border border-border bg-surface-raised overflow-hidden">
        <header className="border-b border-border bg-surface-muted/40 px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Body preview
        </header>
        <iframe
          title="Email body preview"
          srcDoc={email.bodyHtml}
          sandbox=""
          className="h-[600px] w-full bg-white"
        />
      </section>

      {attachments.length ? (
        <section aria-label="Attachments" className="mt-5 rounded-lg border border-border bg-surface-raised overflow-hidden">
          <header className="flex items-center justify-between border-b border-border bg-surface-muted/40 px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <span>Attachments ({attachments.length})</span>
            <span className="normal-case tracking-normal">{formatBytes(email.attachmentSizeBytes)} in total</span>
          </header>
          <ul className="divide-y divide-border">
            {attachments.map((name, index) => (
              <li key={`${name}-${index}`} className="flex items-center gap-2 px-4 py-2.5 text-sm text-foreground">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                <span className="break-all">{name}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
