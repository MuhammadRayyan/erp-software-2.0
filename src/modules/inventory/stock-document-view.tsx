import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { DetourLink } from "@/components/detour-link";
import type { ReactNode } from "react";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DocumentDetails } from "@/components/documents/document-details";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { formatDate } from "@/core/format";
import type { DocumentViewBundle } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout, type DocumentViewTab } from "@/modules/document-templates/components/document-view-layout";

type LinkedDocument = { key: string; label: string; id: unknown; number: unknown; path: string };

/** The page of a delivery note or goods receipt: the paper, and in Details where it sits in its flow, and its journal. */
export function StockDocumentView({ businessId, list, label, number, status, date, location, party, linked, cancelledInvoice, userId, kind, id, notice, actions, view, attachments, journal }: {
  businessId: string;
  list: { label: string; path: string };
  label: string;
  number: string;
  status: string;
  date: string;
  /** Null when it moved no stock. */
  location: string | null;
  party: { name: string; href: string };
  /** The quote, order and invoice it can be linked to, in flow order. */
  linked: LinkedDocument[];
  /** The invoice in `linked` is cancelled and still holds this document: what to do about it (`cancelledInvoiceOf`). */
  cancelledInvoice?: { advice: string } | null;
  userId: string;
  kind: "delivery-note" | "goods-receipt";
  id: string;
  /** Something about its stock worth saying. */
  notice?: string | null;
  actions: ReactNode;
  view: DocumentViewBundle;
  attachments: DocumentViewTab[];
  journal?: ReactNode;
}) {
  const links = linked
    .filter((entry) => entry.id)
    .map((entry) => ({ key: entry.key, label: entry.label, number: String(entry.number ?? ""), href: `/b/${businessId}/${entry.path}/${String(entry.id)}` }));
  const flow: FlowStep[] = [
    ...links.map((link) => ({ key: link.key, label: link.label, documentNumber: link.number, href: link.href, state: "completed" as const })),
    { key: "document", label, documentNumber: number, state: "current" as const },
  ];
  const invoice = cancelledInvoice && links.find((link) => link.key === "invoice");
  const facts = documentFacts(businessId, userId, kind, id);
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: list.label, href: `/b/${businessId}/${list.path}` }, { label: number }]} />
      <PageHeader
        stacked
        title={number}
        titleClassName="tabular"
        badges={<StatusBadge status={status} />}
        meta={<>
          <p className="mt-2 font-medium">
            <DetourLink href={party.href} className="hover:text-primary hover:underline transition-colors">{party.name}</DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={userId} kind={kind} id={id} facts={facts}>
            {formatDate(date)}
            {location}
          </DocumentFactLine>
        </>}
      >
        {actions}
      </PageHeader>
      {invoice && (
        <Callout className="mb-5">
          <p>{invoice.label === "Sales invoice" ? "Invoice" : invoice.label} <Link href={invoice.href} className="font-medium text-primary hover:underline">{invoice.number}</Link> is cancelled. {cancelledInvoice.advice}</p>
        </Callout>
      )}
      {notice && <Callout className="mb-5"><p>{notice}</p></Callout>}
      <DocumentViewLayout data={view.data} settings={view.settings} variant={view.variant} pdfUrl={view.pdfUrl} templatePicker={view.templatePicker} documentNumber={number} extraTabs={attachments}>
        <DocumentDetails flow={flow} madeBy={facts.madeBy}>
          {journal}
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
