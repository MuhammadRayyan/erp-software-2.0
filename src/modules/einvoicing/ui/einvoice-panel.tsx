import Link from "next/link";
import { FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime, getBusinessDateIso } from "@/core/format";
import { getEInvoicePanel } from "@/modules/einvoicing/einvoice-service";
import type { ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { DOCUMENT_TYPE_LABEL, EINVOICE_STATUS_HELP, EInvoiceStatusBadge } from "./status";
import { EInvoicePanelActions } from "./einvoice-panel-actions";

function fixHref(businessId: string, issue: ReadinessIssue, editHref: string) {
  const base = `/b/${businessId}`;
  switch (issue.fix.target) {
    case "customer": return issue.fix.id ? `${base}/customers/${issue.fix.id}` : `${base}/customers`;
    case "item": return issue.fix.id ? `${base}/inventory/items/${issue.fix.id}` : `${base}/inventory/items`;
    case "tax-code": return `${base}/settings/tax-codes`;
    case "unit": return `${base}/settings/units-of-measure`;
    case "business-profile": return `${base}/settings/business-profile`;
    case "tax-settings": return `${base}/settings/tax`;
    case "einvoice-settings": return `${base}/settings/einvoicing`;
    case "bank-account": return `${base}/banking/accounts`;
    default: return editHref;
  }
}

/**
 * E-invoice status panel on the sales invoice and credit note pages: status,
 * reporting deadline, readiness and validation issues, attempts, XML download
 * and the actions the user may take.
 */
export function EInvoicePanel({ businessId, userId, sourceType, sourceId, editHref }: {
  businessId: string;
  userId: string;
  sourceType: "sales_invoice" | "sales_credit_note";
  sourceId: string;
  editHref: string;
}) {
  const panel = getEInvoicePanel(businessId, userId, sourceType, sourceId);
  const doc = panel.document;
  if (!panel.can.view) return null;
  if (!doc && (!panel.active || !panel.sourcePosted)) return null;
  const errors = doc?.readiness.filter((issue) => issue.severity === "error") ?? [];
  const warnings = doc?.readiness.filter((issue) => issue.severity === "warning") ?? [];
  const schematron = doc?.schematron;
  const inFlight = doc ? ["Queued", "Submitting", "Submitted"].includes(doc.status) || (doc.status === "Failed" && Boolean(doc.nextAttemptAt)) : false;

  return (
    <section aria-label="E-invoice" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <FileCode2 className="size-4 text-muted-foreground" aria-hidden />
            <h2 className="text-sm font-semibold">E-invoice</h2>
            {doc ? <EInvoiceStatusBadge status={doc.status} /> : <Badge>Not prepared</Badge>}
            {doc?.typeCode && <span className="text-xs text-muted-foreground">{DOCUMENT_TYPE_LABEL[doc.typeCode] ?? doc.typeCode}</span>}
            {doc && doc.environment === "mock" && <Badge tone="warning">Mock provider</Badge>}
            {doc?.overdue && <Badge tone="danger">Overdue</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {doc
              ? doc.status === "NotApplicable" && doc.notApplicableReason
                ? doc.notApplicableReason
                : doc.status === "Rejected" && doc.rejectionStage
                  ? `${EINVOICE_STATUS_HELP.Rejected} ${doc.rejectionStage === "provider" ? "It was refused before transmission: correct the document and submit again." : "It was refused after transmission: correct it with a credit note."}`
                  : EINVOICE_STATUS_HELP[doc.status]
              : "This document was posted before e-invoicing was enabled. Prepare its e-invoice to check and submit it."}
          </p>
          {doc?.reportDueDate && doc.status !== "Accepted" && doc.status !== "NotApplicable" && (
            <p className="text-xs text-muted-foreground">Report by <strong className="font-medium text-foreground">{formatDate(doc.reportDueDate)}</strong> (14 business days)</p>
          )}
          {doc?.status === "Accepted" && doc.acceptedAt && (
            <p className="text-xs text-muted-foreground">Accepted {formatDate(getBusinessDateIso(doc.acceptedAt))}{doc.providerDocumentId ? ` · Provider ref ${doc.providerDocumentId}` : ""}</p>
          )}
          {doc?.status === "Failed" && doc.nextAttemptAt && (
            <p className="text-xs text-muted-foreground">Next automatic attempt {formatDateTime(doc.nextAttemptAt)}</p>
          )}
        </div>
        <EInvoicePanelActions
          businessId={businessId}
          sourceType={sourceType}
          sourceId={sourceId}
          documentId={doc?.id ?? null}
          status={doc?.status ?? null}
          rebuildable={doc ? doc.rebuildable : true}
          hasXml={Boolean(doc?.hasXml)}
          active={panel.active}
          canSubmit={panel.can.submit}
          canConfigure={panel.can.configure}
          autoRefresh={inFlight}
        />
      </div>

      {doc?.lastError && doc.status !== "NotApplicable" && (
        <p className="mt-3 rounded-md border border-danger/25 bg-danger/8 px-3 py-2 text-sm text-danger">{doc.lastError}</p>
      )}

      {errors.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">To fix</p>
          <ul className="mt-1.5 space-y-1 text-sm">
            {errors.map((issue, index) => (
              <li key={`${issue.ruleId}-${index}`} className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-warning" aria-hidden>●</span>
                <span>{issue.message}</span>
                <Link href={fixHref(businessId, issue, editHref)} className="text-xs font-medium text-primary hover:underline">Fix</Link>
                <span className="text-[11px] text-muted-foreground">{issue.specRules.join(", ")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {doc && doc.fatalRules.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Official validation failed</p>
          <ul className="mt-1.5 space-y-1 text-sm">
            {doc.fatalRules.slice(0, 10).map((rule, index) => (
              <li key={`${rule.ruleId}-${index}`}><span className="font-mono text-xs">{rule.ruleId}</span> {rule.message}</li>
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-xs text-muted-foreground">
          {warnings.map((issue, index) => <li key={`${issue.ruleId}-${index}`}>Note: {issue.message}</li>)}
        </ul>
      )}

      {doc && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            Details{panel.attempts.length ? ` · ${panel.attempts.length} attempt${panel.attempts.length === 1 ? "" : "s"}` : ""}
          </summary>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
            <div><dt className="inline text-muted-foreground">UUID </dt><dd className="inline font-mono">{doc.uuid}</dd></div>
            <div><dt className="inline text-muted-foreground">Specification </dt><dd className="inline">PINT AE {doc.specificationVersion}</dd></div>
            <div><dt className="inline text-muted-foreground">Environment </dt><dd className="inline">{doc.environment}</dd></div>
            <div>
              <dt className="inline text-muted-foreground">Official validation </dt>
              <dd className="inline">
                {!schematron ? "—"
                  : schematron.status === "passed" ? "passed"
                  : schematron.status === "pending" ? "pending"
                  : schematron.status === "failed" ? `failed (${doc.fatalRules.length} rule${doc.fatalRules.length === 1 ? "" : "s"})`
                  : schematron.status === "unavailable" ? "validator not installed on this server"
                  : `could not run (${schematron.message ?? "error"})`}
              </dd>
            </div>
          </dl>
          {panel.attempts.length > 0 && (
            <div className="mt-2 overflow-x-auto rounded-md border border-border">
              <table className="data-table min-w-table-sm text-xs">
                <thead><tr><th>#</th><th>Sent</th><th>Result</th><th>Code</th><th>Message</th></tr></thead>
                <tbody>
                  {panel.attempts.map((attempt) => (
                    <tr key={attempt.attemptNumber}>
                      <td className="tabular">{attempt.attemptNumber}</td>
                      <td>{formatDateTime(attempt.submittedAt)}</td>
                      <td>{attempt.respondedAt ? attempt.status : "No response (interrupted)"}</td>
                      <td className="font-mono">{attempt.responseCode ?? "—"}</td>
                      <td className="text-muted-foreground">{attempt.errorMessage ?? ([attempt.exchangeStatus, attempt.reportingStatus].filter(Boolean).join(" · ") || "—")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      )}
    </section>
  );
}
