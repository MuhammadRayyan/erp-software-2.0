import Link from "@/components/ui/link";
import { AlertTriangle, ChevronRight, Download, FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { cn } from "@/lib/cn";
import { formatDate, formatDateTime, getBusinessTodayIso } from "@/core/format";
import type { DocumentViewTab } from "@/modules/document-templates/components/document-view-layout";
import type { EInvoicePanelData } from "@/modules/einvoicing/einvoice-service";
import type { ReadinessFixTarget, ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import {
  DOCUMENT_TYPE_LABEL,
  EINVOICE_STATUS_HEADLINE,
  EINVOICE_STATUS_HELP,
  EINVOICE_STATUS_LABEL,
  EINVOICE_STATUS_TONE,
  EInvoiceStatusBadge,
  deadlinePhrase,
  eInvoiceNeedsAttention,
} from "./status";
import { EInvoiceActions } from "./einvoice-actions";

type SourceType = "sales_invoice" | "sales_credit_note";
type PanelDocument = NonNullable<EInvoicePanelData["document"]>;

const EINVOICE_TAB = "einvoice";

/** The tab is shown to users who may view e-invoices, once there is (or could be) an e-invoice. */
function eInvoiceVisible(panel: EInvoicePanelData) {
  return panel.can.view && Boolean(panel.document || (panel.active && panel.sourcePosted));
}

const attention = (doc: PanelDocument) => eInvoiceNeedsAttention(doc);

// ---------------------------------------------------------------------------
// Header: a status badge that opens the tab, and a one-line notice when the user has to act.
// ---------------------------------------------------------------------------

export function EInvoiceHeaderBadge({ panel }: { panel: EInvoicePanelData }) {
  if (!eInvoiceVisible(panel)) return null;
  const doc = panel.document;
  return (
    <Link href={`?tab=${EINVOICE_TAB}`} scroll={false} title="Open the e-invoice" className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Badge tone={doc ? EINVOICE_STATUS_TONE[doc.status] : "neutral"} className="gap-1 hover:brightness-95">
        <FileCode2 className="size-3" aria-hidden />
        E-invoice: {doc ? EINVOICE_STATUS_LABEL[doc.status] : "Not prepared"}
      </Badge>
    </Link>
  );
}

/**
 * A one-line notice only when the e-invoice went wrong (rejected, not sent,
 * overdue). Missing data or a hold show on the E-invoice tab and its badge.
 */
export function EInvoiceAttentionNotice({ panel }: { panel: EInvoicePanelData }) {
  const doc = panel.document;
  if (!eInvoiceVisible(panel) || !doc || !attention(doc)) return null;
  if (doc.status === "NeedsData" || doc.status === "Held") return null;
  const message = doc.status === "Rejected" ? "The e-invoice was rejected."
    : doc.status === "Failed" ? "The e-invoice could not be sent."
    : `The e-invoice is overdue: it had to be reported by ${formatDate(doc.reportDueDate)}.`;
  return (
    <Callout tone="danger" icon={AlertTriangle} role="status" className="no-print mb-4">
      {message}{" "}
      <Link href={`?tab=${EINVOICE_TAB}`} scroll={false} className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline">
        Review <ChevronRight className="size-3.5" aria-hidden />
      </Link>
    </Callout>
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

const FIX_GROUP: Record<ReadinessFixTarget, { title: string; action: string }> = {
  customer: { title: "Customer", action: "Edit customer" },
  item: { title: "Item", action: "Edit item" },
  "tax-code": { title: "Tax codes", action: "Open tax codes" },
  unit: { title: "Units of measure", action: "Open units" },
  "business-profile": { title: "Your business profile", action: "Open profile" },
  "tax-settings": { title: "Your VAT settings", action: "Open VAT settings" },
  "einvoice-settings": { title: "E-invoicing settings", action: "Open settings" },
  "bank-account": { title: "Bank account", action: "Open bank accounts" },
  document: { title: "This document", action: "Edit document" },
};

function fixHref(businessId: string, fix: ReadinessIssue["fix"], editHref: string) {
  const base = `/b/${businessId}`;
  switch (fix.target) {
    case "customer": return fix.id ? `${base}/customers/${fix.id}/edit?section=einvoicing` : `${base}/customers`;
    case "item": return fix.id ? `${base}/inventory/items/${fix.id}/edit` : `${base}/inventory/items`;
    case "tax-code": return `${base}/settings/tax?tab=codes`;
    case "unit": return `${base}/settings/form-defaults?tab=units`;
    case "business-profile": return `${base}/settings/business-profile`;
    case "tax-settings": return `${base}/settings/tax`;
    case "einvoice-settings": return `${base}/settings/einvoicing`;
    case "bank-account": return `${base}/banking/accounts`;
    default: return editHref;
  }
}

/** Groups the missing data by the record that has to change, so each record gets one "Edit" link. */
function groupIssues(issues: ReadinessIssue[]) {
  const groups = new Map<string, { fix: ReadinessIssue["fix"]; issues: ReadinessIssue[] }>();
  for (const issue of issues) {
    const key = `${issue.fix.target}:${issue.fix.id ?? ""}`;
    const group = groups.get(key) ?? { fix: issue.fix, issues: [] };
    group.issues.push(issue);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Progress: prepared → checked → sent → accepted. */
function progressSteps(doc: PanelDocument): FlowStep[] {
  const s = doc.status;
  const sent = s === "Submitted" || s === "Accepted" || s === "Rejected";
  const checked = sent || s === "Ready" || s === "Queued" || s === "Submitting" || s === "Failed";
  const validation = doc.schematron?.status;
  return [
    { key: "prepare", label: "Prepare", documentNumber: s === "NeedsData" ? "Information missing" : "Done", state: s === "NeedsData" ? "current" : "completed" },
    {
      key: "check", label: "Check",
      documentNumber: !checked ? "Waiting" : validation === "failed" ? "Failed" : validation === "pending" ? "Checking…" : "Passed",
      state: !checked ? "pending" : validation === "failed" ? "error" : validation === "pending" ? "current" : "completed",
    },
    {
      key: "send", label: "Send",
      documentNumber: sent ? "Sent" : s === "Queued" || s === "Submitting" ? "Sending…" : s === "Failed" ? "Retrying" : "Not sent",
      state: sent ? "completed" : s === "Failed" && !doc.nextAttemptAt ? "error" : s === "Queued" || s === "Submitting" || s === "Failed" || s === "Ready" ? "current" : "pending",
    },
    {
      key: "result", label: "Result",
      documentNumber: s === "Accepted" ? "Accepted" : s === "Rejected" ? "Rejected" : s === "Submitted" ? "Waiting" : "—",
      state: s === "Accepted" ? "completed" : s === "Rejected" ? "error" : s === "Submitted" ? "current" : "pending",
    },
  ];
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium">{children}</dd>
    </div>
  );
}

function Card({ title, children, tone }: { title?: string; children: React.ReactNode; tone?: "warning" | "danger" }) {
  return (
    <section className={cn(
      "rounded-lg border bg-surface-raised p-4",
      tone === "warning" ? "border-warning/35" : tone === "danger" ? "border-danger/30" : "border-border",
    )}>
      {title && <h3 className="mb-3 text-sm font-semibold">{title}</h3>}
      {children}
    </section>
  );
}

const NOT_SUPPORTED = "Not supported yet:";

/** "Not supported yet: reverse-charge lines." under a "Not supported yet" headline reads twice; keep the reason only. */
function notApplicableText(reason: string) {
  if (!reason.startsWith(NOT_SUPPORTED)) return reason;
  const what = reason.slice(NOT_SUPPORTED.length).trim();
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} Support is planned for a later release.`;
}

function problemText(doc: PanelDocument, sourceType: SourceType) {
  if (doc.status === "Rejected") {
    const stage = doc.rejectionStage === "provider"
      ? "The provider refused it before sending it on. Correct the document, click Check again, then send it again."
      : sourceType === "sales_invoice"
        ? "It was refused after it was sent, so it cannot be changed any more. Cancel it with a credit note and issue a corrected invoice."
        : "It was refused after it was sent, so it cannot be changed any more. Reverse it with a new invoice and issue a corrected credit note.";
    return { title: "Why it was rejected", text: stage };
  }
  if (doc.status === "Failed") return { title: "What happened", text: doc.nextAttemptAt ? `Next automatic attempt ${formatDateTime(doc.nextAttemptAt)}.` : "Automatic retries are used up. Retry when the provider is reachable again." };
  return null;
}

function EInvoiceTabContent({ businessId, panel, sourceType, sourceId, editHref }: {
  businessId: string;
  panel: EInvoicePanelData;
  sourceType: SourceType;
  sourceId: string;
  editHref: string;
}) {
  const doc = panel.document;
  const actions = (
    <EInvoiceActions
      businessId={businessId}
      sourceType={sourceType}
      sourceId={sourceId}
      documentId={doc?.id ?? null}
      status={doc?.status ?? null}
      rebuildable={doc ? doc.rebuildable : true}
      active={panel.active}
      canSubmit={panel.can.submit}
      canConfigure={panel.can.configure}
      checkAgainFirst={Boolean(doc?.legacyBuyerIdentifier)}
      autoRefresh={doc ? ["Queued", "Submitting", "Submitted"].includes(doc.status) || (doc.status === "Failed" && Boolean(doc.nextAttemptAt)) : false}
    />
  );

  if (!doc) {
    return (
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <h2 className="text-base font-semibold">No e-invoice yet</h2>
            <p className="mt-1 text-sm text-muted-foreground">This document was posted before e-invoicing was turned on. Prepare its e-invoice to check it and send it.</p>
          </div>
          {actions}
        </div>
      </Card>
    );
  }

  const errors = doc.readiness.filter((issue) => issue.severity === "error");
  const warnings = doc.readiness.filter((issue) => issue.severity === "warning");
  const problem = problemText(doc, sourceType);
  const showDeadline = doc.reportDueDate && doc.status !== "Accepted" && doc.status !== "NotApplicable";
  const schematron = doc.schematron;
  const notApplicable = doc.status === "NotApplicable";

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{notApplicable && doc.notApplicableReason?.startsWith(NOT_SUPPORTED) ? "Not supported yet" : EINVOICE_STATUS_HEADLINE[doc.status]}</h2>
              <EInvoiceStatusBadge status={doc.status} />
              {doc.environment === "mock" && !notApplicable && (
                <span title="Mock provider: submissions are simulated and nothing is sent to the FTA."><Badge tone="neutral">Test mode</Badge></span>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {notApplicable && doc.notApplicableReason ? notApplicableText(doc.notApplicableReason) : EINVOICE_STATUS_HELP[doc.status]}
            </p>
          </div>
          {actions}
        </div>

        {!notApplicable && (
          <>
            <DocumentFlowStepper steps={progressSteps(doc)} ariaLabel="E-invoice progress" className="mt-4 mb-0" />
            <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {doc.typeCode && <Fact label="Type">{DOCUMENT_TYPE_LABEL[doc.typeCode] ?? doc.typeCode}</Fact>}
              {showDeadline && (
                <Fact label="Report by">
                  <span className={doc.overdue ? "text-danger" : undefined}>
                    {formatDate(doc.reportDueDate)} <span className="font-normal text-muted-foreground">· {deadlinePhrase(doc.reportDueDate!, getBusinessTodayIso())}</span>
                  </span>
                </Fact>
              )}
              {doc.status === "Accepted" && doc.acceptedAt && <Fact label="Accepted on">{formatDateTime(doc.acceptedAt)}</Fact>}
              {doc.providerDocumentId && <Fact label="Provider reference"><span className="font-mono text-xs">{doc.providerDocumentId}</span></Fact>}
            </dl>
            {warnings.length > 0 && (
              <ul className="mt-4 space-y-0.5 border-t border-border pt-3 text-xs text-muted-foreground">
                {warnings.map((issue, index) => <li key={`${issue.ruleId}-${index}`}>Note: {issue.message}</li>)}
              </ul>
            )}
          </>
        )}
      </Card>

      {errors.length > 0 && (
        <Card title="What to fix" tone="warning">
          <div className="divide-y divide-border">
            {groupIssues(errors).map((group) => {
              const meta = FIX_GROUP[group.fix.target];
              return (
                <div key={`${group.fix.target}:${group.fix.id ?? ""}`} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{meta.title}</p>
                    <ul className="mt-1 space-y-0.5 text-sm">
                      {group.issues.map((issue, index) => (
                        <li key={`${issue.ruleId}-${index}`} title={issue.specRules.length ? `Official rule ${issue.specRules.join(", ")}` : undefined}>{issue.message}</li>
                      ))}
                    </ul>
                  </div>
                  <Button asChild size="sm" variant="secondary">
                    <Link href={fixHref(businessId, group.fix, editHref)}>{meta.action}</Link>
                  </Button>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">After fixing, come back and click <strong className="font-medium text-foreground">Check again</strong>.</p>
        </Card>
      )}

      {(problem || doc.lastError || doc.fatalRules.length > 0) && !notApplicable && (
        <Card title={problem?.title ?? "What happened"} tone="danger">
          <div className="space-y-2 text-sm">
            {problem && <p>{problem.text}</p>}
            {doc.status === "Rejected" && !doc.rebuildable && sourceType === "sales_invoice" && (
              <Button press asChild size="sm" variant="secondary" permission="create" permissionModule="sales">
                <Link href={`/b/${businessId}/sales/credit-notes/new?invoiceId=${sourceId}`}>Create credit note</Link>
              </Button>
            )}
            {doc.lastError && <p className="text-muted-foreground">Message: {doc.lastError}</p>}
            {doc.fatalRules.length > 0 && (
              <>
                <p>The e-invoice did not pass the official PINT AE check:</p>
                <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                  {doc.fatalRules.slice(0, 10).map((rule, index) => <li key={`${rule.ruleId}-${index}`} title={rule.ruleId}>{rule.message}</li>)}
                </ul>
              </>
            )}
          </div>
        </Card>
      )}

      {panel.attempts.length > 0 && (
        <Card title="Sending history">
          <ol className="space-y-2 text-sm">
            {panel.attempts.map((attempt) => (
              <li key={attempt.attemptNumber} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="w-36 shrink-0 text-xs text-muted-foreground tabular">{formatDateTime(attempt.submittedAt)}</span>
                <span className="font-medium">{attempt.respondedAt ? attemptLabel(attempt.status) : "No response (interrupted)"}</span>
                {attempt.errorMessage && <span className="text-muted-foreground">{attempt.errorMessage}</span>}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {!notApplicable && (
        <details className="group rounded-lg border border-border bg-surface-raised px-4 py-3 text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
            Technical details
          </summary>
          <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            <div><dt className="text-muted-foreground">E-invoice ID (UUID)</dt><dd className="mt-0.5 font-mono break-all">{doc.uuid}</dd></div>
            <div><dt className="text-muted-foreground">Specification</dt><dd className="mt-0.5">PINT AE {doc.specificationVersion}{doc.staleSpecification ? ` (rebuilt as ${doc.currentSpecificationVersion} before sending)` : ""}</dd></div>
            {doc.legacyBuyerIdentifier && <div><dt className="text-muted-foreground">Customer identifier</dt><dd className="mt-0.5">Registration number: check again before sending</dd></div>}
            <div><dt className="text-muted-foreground">Provider</dt><dd className="mt-0.5">{doc.environment === "mock" ? "Mock (test mode)" : doc.environment}</dd></div>
            <div>
              <dt className="text-muted-foreground">Official check</dt>
              <dd className="mt-0.5">
                {!schematron ? "Not run yet"
                  : schematron.status === "passed" ? "Passed"
                  : schematron.status === "pending" ? "Running"
                  : schematron.status === "failed" ? `Failed (${doc.fatalRules.length} rule${doc.fatalRules.length === 1 ? "" : "s"})`
                  : schematron.status === "unavailable" ? "Validator not installed on this server"
                  : `Could not run (${schematron.message ?? "error"})`}
              </dd>
            </div>
          </dl>
          {doc.hasXml && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3">
              <Button asChild size="sm" variant="secondary">
                <a href={`/api/businesses/${businessId}/einvoicing/${doc.id}/xml`}><Download className="size-3.5" /> Download XML</a>
              </Button>
              <span className="text-xs text-muted-foreground">The exact file sent to the provider, for your accountant, auditor or support.</span>
            </div>
          )}
        </details>
      )}
    </>
  );
}

function attemptLabel(status: string) {
  switch (status) {
    case "Accepted": return "Accepted";
    case "Submitted": return "Received by the provider";
    case "Rejected": return "Rejected";
    case "Failed": return "Could not be sent";
    default: return status;
  }
}

/** The e-invoice tab for a sales invoice or credit note page, or null when it should not show. */
export function eInvoiceViewTab(props: {
  businessId: string;
  panel: EInvoicePanelData;
  sourceType: SourceType;
  sourceId: string;
  editHref: string;
}): DocumentViewTab | null {
  if (!eInvoiceVisible(props.panel)) return null;
  const doc = props.panel.document;
  const tone = doc ? EINVOICE_STATUS_TONE[doc.status] : "neutral";
  return {
    value: EINVOICE_TAB,
    label: "E-invoice",
    icon: <FileCode2 className="size-3.5" />,
    indicator: doc && attention(doc) ? (tone === "warning" ? "warning" : "danger") : doc?.status === "Accepted" ? "success" : undefined,
    content: <EInvoiceTabContent {...props} />,
  };
}
