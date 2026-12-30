import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { ChevronRight, Download, FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import { formatDate, formatDateTime, getBusinessTodayIso } from "@/core/format";
import type { DocumentViewTab } from "@/modules/document-templates/components/document-view-layout";
import type { EInvoicePanelData } from "@/modules/einvoicing/einvoice-service";
import { displayStatus } from "@/modules/einvoicing/domain/status";
import { EINVOICE_STATUS_WORDS } from "@/modules/einvoicing/domain/status-words";
import { DOCUMENT_TYPE_LABEL, EINVOICE_STATUS_HEADLINE, EINVOICE_STATUS_LABEL, EINVOICE_STATUS_TONE, deadlinePhrase, eInvoiceNeedsAttention } from "./status";
import { CheckAgainButton, EInvoiceActions } from "./einvoice-actions";
import { EInvoiceNotice } from "./einvoice-notice";
import { MissingDetailsList } from "./missing-details";

type SourceType = "sales_invoice" | "sales_credit_note";
type PanelDocument = NonNullable<EInvoicePanelData["document"]>;

const EINVOICE_TAB = "einvoice";

/** The status as shown: "Can't be made here" apart from "Not needed", a refused invoice that was cancelled apart from "Rejected". */
const shown = (doc: PanelDocument) => displayStatus(doc.status, doc.notApplicableCode, doc.cancelledBy.length > 0);
const attention = (doc: PanelDocument) => eInvoiceNeedsAttention({ ...doc, status: shown(doc) });

/**
 * The tab and the badge are shown to people who may view e-invoices, where
 * there is, or could be, an e-invoice: not on a document that needs none, and
 * (the service leaves those out) not for practice e-invoices once e-invoicing
 * is off again.
 */
function eInvoiceVisible(panel: EInvoicePanelData) {
  if (!panel.can.view) return false;
  return panel.document ? shown(panel.document) !== "NotApplicable" : panel.active && panel.sourcePosted;
}

// ---------------------------------------------------------------------------
// Header: a status badge that opens the tab, and a one-line notice when the user has to act.
// ---------------------------------------------------------------------------

export function EInvoiceHeaderBadge({ panel }: { panel: EInvoicePanelData }) {
  if (!eInvoiceVisible(panel)) return null;
  const doc = panel.document;
  return (
    <Link href={`?tab=${EINVOICE_TAB}`} scroll={false} title="Open the e-invoice" className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Badge tone={doc ? EINVOICE_STATUS_TONE[shown(doc)] : "neutral"} className="gap-1 hover:brightness-95">
        <FileCode2 className="size-3" aria-hidden />
        E-invoice: {doc ? EINVOICE_STATUS_LABEL[shown(doc)] : "Not prepared"}
      </Badge>
    </Link>
  );
}

/**
 * A one-line notice only when a real e-invoice went wrong (rejected, not sent,
 * overdue), on the other tabs of the document. Missing data or a hold show on
 * the E-invoice tab and its badge, and so does everything in practice mode.
 */
export function EInvoiceAttentionNotice({ panel }: { panel: EInvoicePanelData }) {
  const doc = panel.document;
  if (!eInvoiceVisible(panel) || !doc || doc.practice || !attention(doc)) return null;
  if (doc.status === "NeedsData" || doc.status === "Held" || doc.status === "NotApplicable") return null;
  const message = doc.status === "Rejected" ? "The e-invoice was rejected."
    : doc.status === "Failed" ? "The e-invoice could not be sent."
    : `The e-invoice is overdue: it had to be reported by ${formatDate(doc.reportDueDate)}.`;
  return <EInvoiceNotice tab={EINVOICE_TAB}>{message}</EInvoiceNotice>;
}

// ---------------------------------------------------------------------------
// The tab: the state once, the reason once, one button.
// ---------------------------------------------------------------------------

/** Why it was refused, or what the official check found: said once. */
function Reason({ doc }: { doc: PanelDocument }) {
  if (doc.fatalRules.length > 0) {
    return (
      <div className="space-y-1">
        <p>It did not pass the official check:</p>
        <ul className="list-disc space-y-0.5 pl-5">
          {doc.fatalRules.slice(0, 10).map((rule, index) => <li key={`${rule.ruleId}-${index}`} title={rule.ruleId}>{rule.message}</li>)}
        </ul>
      </div>
    );
  }
  return doc.lastError ? <p>{doc.lastError}</p> : null;
}

/** What to do about it, where the button doesn't say it. */
function nextStep(doc: PanelDocument, sourceType: SourceType): string | null {
  const word = sourceType === "sales_invoice" ? "invoice" : "credit note";
  switch (shown(doc)) {
    case "Rejected":
      if (doc.rebuildable) return `Correct the ${word} and send it again.`;
      return sourceType === "sales_invoice" ? null : "It can't be changed or sent again. Make a new invoice for the same amount, then a corrected credit note.";
    case "Failed": return doc.nextAttemptAt ? `Next attempt ${formatDateTime(doc.nextAttemptAt)}.` : "It is not tried again by itself.";
    case "Unsupported": return doc.notApplicableReason;
    default: return EINVOICE_STATUS_WORDS[shown(doc)].help ?? null;
  }
}

function Card({ children }: { children: React.ReactNode }) {
  return <section className="space-y-4 rounded-lg border border-border bg-surface-raised p-4">{children}</section>;
}

type TabProps = {
  businessId: string;
  panel: EInvoicePanelData;
  sourceType: SourceType;
  sourceId: string;
  /** The invoice's or credit note's own number. */
  number: string;
  editHref: string;
};

function EInvoiceTabContent({ businessId, panel, sourceType, sourceId, number, editHref }: TabProps) {
  const doc = panel.document;
  const mayRecheck = panel.can.submit && panel.active;
  if (!doc) {
    return (
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">No e-invoice yet</h2>
            <p className="mt-1 text-sm text-muted-foreground">Posted before e-invoicing was on.</p>
          </div>
          {mayRecheck && <CheckAgainButton businessId={businessId} sourceType={sourceType} sourceId={sourceId} label="Prepare e-invoice" />}
        </div>
      </Card>
    );
  }

  const status = shown(doc);
  const cancelled = status === "Cancelled";
  const warnings = doc.readiness.filter((issue) => issue.severity === "warning");
  const showDeadline = !doc.practice && doc.reportDueDate && !["Accepted", "NotApplicable", "Cancelled"].includes(status);
  const step = nextStep(doc, sourceType);
  const failed = !cancelled && (doc.status === "Rejected" || doc.status === "Failed" || doc.fatalRules.length > 0 || doc.missing.length === 0);
  // Saving the customer, an item or a setting checks it again by itself; where no such thing is missing, somebody has to ask.
  const askToCheck = mayRecheck && doc.rebuildable && !doc.missing.length && doc.status === "NeedsData";
  const schematron = doc.schematron;

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-2xl space-y-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">
                {EINVOICE_STATUS_HEADLINE[status]}
                {status === "Accepted" && doc.acceptedAt && <span className="font-normal text-muted-foreground"> {formatDateTime(doc.acceptedAt)}</span>}
              </h2>
              {doc.practice && <span title="Nothing is sent to the customer or the FTA."><Badge tone="neutral">Practice mode</Badge></span>}
            </div>
            {cancelled ? (
              <p>
                Cancelled with credit note {doc.cancelledBy.map((note, index) => (
                  <span key={note.id}>{index > 0 && ", "}<Link href={`/b/${businessId}/sales/credit-notes/${note.id}`} className="tabular font-medium text-primary hover:underline">{note.number}</Link></span>
                ))}
              </p>
            ) : (
              <>
                {failed && <Reason doc={doc} />}
                {step && <p className="text-muted-foreground">{step}</p>}
                {doc.nameChanged && (
                  <p className="text-muted-foreground">
                    This {sourceType === "sales_invoice" ? "invoice" : "credit note"} names your company &quot;{doc.nameChanged.on}&quot;, your business profile now says &quot;{doc.nameChanged.now}&quot;.{sourceType === "sales_invoice" && ` To change it: ${CANCEL_OR_CORRECT}.`}
                  </p>
                )}
                {doc.typeCode && <p className="text-muted-foreground">{DOCUMENT_TYPE_LABEL[doc.typeCode] ?? doc.typeCode}{showDeadline && (
                  <> · Report by <span className={cn(doc.overdue && "font-medium text-danger")}>{formatDate(doc.reportDueDate)}, {deadlinePhrase(doc.reportDueDate!, getBusinessTodayIso())}</span></>
                )}</p>}
                {warnings.map((issue, index) => <p key={`${issue.ruleId}-${index}`} className="text-muted-foreground">{issue.message}</p>)}
                {/* MoF Guidelines V2.1 §10.2.2: a buyer that is not on the network still needs the invoice itself. */}
                {doc.buyerOffNetwork && (doc.status === "Submitted" || doc.status === "Accepted") && (
                  <p className="text-muted-foreground">
                    This customer is not on the network: also email the PDF.
                    {sourceType === "sales_invoice" && <> <Link href="?composeEmail=1" scroll={false} className="font-medium text-primary hover:underline">Email</Link></>}
                  </p>
                )}
              </>
            )}
          </div>
          {status === "Rejected" && doc.rebuildable ? (
            <Button asChild size="sm" permission={["edit", "post"]}><DetourLink href={editHref}>Edit</DetourLink></Button>
          ) : askToCheck ? (
            <CheckAgainButton businessId={businessId} sourceType={sourceType} sourceId={sourceId} />
          ) : cancelled ? null : (
            <EInvoiceActions
              businessId={businessId}
              sourceType={sourceType}
              sourceId={sourceId}
              number={number}
              documentId={doc.id}
              status={doc.status}
              rebuildable={doc.rebuildable}
              active={panel.active}
              canSubmit={panel.can.submit}
              canConfigure={panel.can.configure}
              checkAgainFirst={doc.legacyBuyerIdentifier}
              refreshEvery={panel.checking ? 1_500 : ["Queued", "Submitting", "Submitted"].includes(doc.status) || (doc.status === "Failed" && Boolean(doc.nextAttemptAt)) ? 5_000 : null}
            />
          )}
        </div>
        {doc.status === "NeedsData" && doc.missing.length > 0 && (
          <div className="border-t border-border pt-4">
            <MissingDetailsList businessId={businessId} missing={doc.missing} editHref={editHref} source={{ type: sourceType, id: sourceId }} />
          </div>
        )}
      </Card>

      {status !== "Unsupported" && (
        <details className="group rounded-lg border border-border bg-surface-raised px-4 py-3 text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
            Technical details
          </summary>
          {panel.attempts.length > 0 && (
            <div className="mt-3 text-xs">
              <p className="text-muted-foreground">Sending history</p>
              <ol className="mt-1 space-y-1">
                {panel.attempts.map((attempt) => (
                  <li key={attempt.attemptNumber} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className="w-36 shrink-0 text-muted-foreground tabular">{formatDateTime(attempt.submittedAt)}</span>
                    <span className="font-medium">{attempt.respondedAt ? attemptLabel(attempt.status) : "No response (interrupted)"}</span>
                    {attempt.errorMessage && attempt.errorMessage !== doc.lastError && <span className="text-muted-foreground">{attempt.errorMessage}</span>}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            <div><dt className="text-muted-foreground">E-invoice ID (UUID)</dt><dd className="mt-0.5 font-mono break-all">{doc.uuid}</dd></div>
            <div><dt className="text-muted-foreground">Specification</dt><dd className="mt-0.5">PINT AE {doc.specificationVersion}{doc.staleSpecification ? ` (rebuilt as ${doc.currentSpecificationVersion} before sending)` : ""}</dd></div>
            {doc.legacyBuyerIdentifier && <div><dt className="text-muted-foreground">Customer identifier</dt><dd className="mt-0.5">Registration number: check again before sending</dd></div>}
            <div><dt className="text-muted-foreground">Provider</dt><dd className="mt-0.5">{doc.environment === "mock" ? "Practice mode" : doc.environment}</dd></div>
            {doc.providerDocumentId && <div><dt className="text-muted-foreground">Provider reference</dt><dd className="mt-0.5 font-mono">{doc.providerDocumentId}</dd></div>}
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
          {(doc.hasXml || (mayRecheck && doc.rebuildable && !askToCheck)) && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
              {doc.hasXml && (
                <Button asChild size="sm" variant="secondary">
                  <a href={`/api/businesses/${businessId}/einvoicing/${doc.id}/xml`}><Download className="size-3.5" /> Download XML</a>
                </Button>
              )}
              {mayRecheck && doc.rebuildable && !askToCheck && <CheckAgainButton businessId={businessId} sourceType={sourceType} sourceId={sourceId} />}
            </div>
          )}
        </details>
      )}
    </>
  );
}

function attemptLabel(status: string) {
  switch (status) {
    case "Accepted": return EINVOICE_STATUS_LABEL.Accepted;
    case "Submitted": return "Received by the provider";
    case "Rejected": return "Rejected";
    case "Failed": return "Could not be sent";
    default: return status;
  }
}

/** The e-invoice tab for a sales invoice or credit note page, or null when it should not show. */
export function eInvoiceViewTab(props: TabProps): DocumentViewTab | null {
  if (!eInvoiceVisible(props.panel)) return null;
  const doc = props.panel.document;
  const tone = doc ? EINVOICE_STATUS_TONE[shown(doc)] : "neutral";
  return {
    value: EINVOICE_TAB,
    label: "E-invoice",
    icon: <FileCode2 className="size-3.5" />,
    indicator: doc && attention(doc) ? (tone === "warning" ? "warning" : "danger") : doc?.status === "Accepted" ? "success" : undefined,
    content: <EInvoiceTabContent {...props} />,
  };
}
