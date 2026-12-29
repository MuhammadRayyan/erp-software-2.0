import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DetailsTable } from "@/components/documents/document-details";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import Link from "@/components/ui/link";
import { formatDate, formatDateTime, formatMoney } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { activityEntityHref } from "@/modules/activity-log/activity-entities";
import { versionFacts, versionLines } from "@/modules/history/history-changes";
import { HISTORY_DOCUMENTS, isHistoryType } from "@/modules/history/history-service";
import { getDocumentHistory, isStillThere } from "@/modules/history/history-view";
import { HistorySteps } from "@/modules/history/components/document-history";

export const metadata = { title: "History" };

/** Every version of a posted document before each change, in full: also of one that was deleted. */
export default async function DocumentHistoryPage({ params }: { params: Promise<{ businessId: string; documentType: string; documentId: string }> }) {
  const { businessId, documentType, documentId } = await params;
  if (!isHistoryType(documentType)) notFound();
  const { label, module } = HISTORY_DOCUMENTS[documentType];
  const { user, access } = await requireModule(businessId, module);
  const steps = getDocumentHistory(businessId, user.id, documentType, documentId);
  if (!steps.length) notFound();
  const currency = access.business.currency;
  const mayViewLedger = hasActionPermission(businessId, user.id, "accounting", "view");
  const number = steps.find((step) => step.number)?.number ?? "";
  const there = isStillThere(businessId, user.id, documentType, documentId);
  const href = there ? activityEntityHref(businessId, { entityType: documentType, entityId: documentId, action: "updated" }) : null;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: `${label} ${number}`.trim(), ...(href ? { href } : {}) }, { label: "History" }]} />
      <PageHeader title={`${label} ${number}`.trim()} titleClassName="tabular" badges={there ? undefined : <Badge tone="danger">Deleted</Badge>} />
      <div className="space-y-5">
        {steps.map((step) => {
          const lines = versionLines(step.before, currency);
          return (
            <section key={step.id} className="rounded-lg border border-border bg-surface-raised p-4">
              <HistorySteps steps={[step]} />
              <details className="mt-3">
                <summary className="cursor-pointer text-sm font-medium text-primary">Before this change</summary>
                <div className="mt-3 space-y-4">
                  {step.before.header && <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">{versionFacts(step.before, currency).map((fact) => <div key={fact.what} className="flex gap-2"><dt className="shrink-0 text-muted-foreground">{fact.what}</dt><dd className="min-w-0 whitespace-pre-wrap break-words">{fact.value}</dd></div>)}</dl>}
                  {lines.length > 0 && <DetailsTable className="data-table min-w-table-md"><thead><tr><th className="w-10">#</th><th>Line</th></tr></thead><tbody>{lines.map((line, index) => <tr key={index}><td className="tabular-nums text-muted-foreground">{index + 1}</td><td>{line}</td></tr>)}</tbody></DetailsTable>}
                  {mayViewLedger && step.before.entries.map((entry) => (
                    <div key={`${entry.sourceType}-${entry.number}`}>
                      <p className="mb-1 text-sm font-medium">Journal entry {entry.number} <span className="font-normal text-muted-foreground">{formatDate(entry.date)}</span></p>
                      <DetailsTable className="data-table min-w-table-sm"><thead><tr><th>Account</th><th className="text-right!">Debit</th><th className="text-right!">Credit</th></tr></thead><tbody>{entry.lines.map((line, index) => <tr key={index}><td>{step.before.names[String(line.account_id)] ?? "—"}</td><td className="money text-right">{line.debit_minor ? formatMoney(Number(line.debit_minor), currency) : ""}</td><td className="money text-right">{line.credit_minor ? formatMoney(Number(line.credit_minor), currency) : ""}</td></tr>)}</tbody></DetailsTable>
                    </div>
                  ))}
                  {step.before.vat.length > 0 && <DetailsTable className="data-table min-w-table-sm"><thead><tr><th>Tax code</th><th>Tax date</th><th className="text-right!">Net</th><th className="text-right!">VAT</th></tr></thead><tbody>{step.before.vat.map((row, index) => <tr key={index}><td>{String(row.tax_code_name)}</td><td>{formatDate(String(row.tax_date))}</td><td className="money text-right">{formatMoney(Number(row.net_amount_minor), currency)}</td><td className="money text-right">{formatMoney(Number(row.vat_amount_minor), currency)}</td></tr>)}</tbody></DetailsTable>}
                  {step.before.files.length > 0 && <p className="text-sm">Files: {step.before.files.join(", ")}</p>}
                  {step.before.entries[0]?.postedAt && <p className="text-xs text-muted-foreground">Posted {formatDateTime(step.before.entries[0].postedAt)}</p>}
                </div>
              </details>
            </section>
          );
        })}
        {href && <p className="text-sm"><Link href={href} className="text-primary hover:underline">Open {number || label.toLowerCase()} as it is now</Link></p>}
      </div>
    </div>
  );
}
