import { statusLabel } from "@/lib/status-label";
import type { FlowStep } from "./document-flow-stepper";
import type { FlowStepDocument } from "./flow-step-documents-menu";

type FulfillmentLine = { itemId: string | null; item?: { itemType?: string } | null; receivedMicros: number; remainingMicros: number };

/** Goods wait for delivery; a service, or text typed on the line, doesn't. */
export const waitsForDelivery = (line: Pick<FulfillmentLine, "itemId" | "item">) => Boolean(line.itemId) && line.item?.itemType !== "S";

/** An order's lines that are delivered (received): goods, and the others once something of them was. A service nobody ever delivers doesn't hold the order open. */
export const deliveredLines = <Line extends FulfillmentLine>(lines: readonly Line[]) => lines.filter((line) => waitsForDelivery(line) || line.receivedMicros > 0);

const WORDS = {
  delivery: { done: "Delivered", partial: "Partially delivered", awaiting: "Awaiting delivery", over: "Over-delivered", many: "delivery notes" },
  receipt: { done: "Received", partial: "Partially received", awaiting: "Awaiting receipt", over: "Over-received", many: "goods receipts" },
} as const;

/**
 * The delivery / goods-receipt step of an order's flow strip, over its
 * `deliveredLines`. An order of free text of which nothing was delivered follows
 * its documents, and without any the step is skipped rather than shown as done.
 * More than ordered (`surplusMicros`) is allowed and marked "Over-delivered" /
 * "Over-received". `documents`: the delivery notes / goods receipts that count
 * on the order (one opens directly; several open a list).
 */
export function fulfillmentFlowStep(
  lines: FulfillmentLine[],
  {
    key,
    label,
    kind,
    surplusMicros = 0,
    documents = [],
  }: { key: string; label: string; kind: keyof typeof WORDS; surplusMicros?: number; documents?: FlowStepDocument[] }
): FlowStep {
  const words = WORDS[kind];
  const counting = deliveredLines(lines);
  // Goods received for an item no longer on the order still show (as over-received).
  const counted = counting.length > 0 || surplusMicros > 0;
  if (!counted && documents.length === 0) return { key, label, documentNumber: "Not required", state: "skipped" };
  const links: Partial<FlowStep> = documents.length === 1 ? { href: documents[0].href } : documents.length > 1 ? { documents } : {};
  const over = surplusMicros > 0 ? { statusLabel: words.over } : {};
  if (!counted) {
    const posted = documents.some((document) => document.status === "posted");
    return { key, label, documentNumber: documents.length === 1 ? documents[0].number : `${documents.length} ${words.many}`, statusLabel: posted ? undefined : "Draft", state: posted ? "completed" : "pending", ...links };
  }
  if (counting.every((line) => line.remainingMicros === 0)) return { key, label, documentNumber: words.done, statusLabel: "Complete", state: "completed", ...links, ...over };
  if (surplusMicros > 0 || counting.some((line) => line.receivedMicros > 0)) return { key, label, documentNumber: words.partial, statusLabel: "Partial", state: "pending", ...links, ...over };
  return { key, label, documentNumber: words.awaiting, statusLabel: "Pending", state: "pending", ...links };
}

type LinkedDocument = { id: string; number: string; status: string; amount?: string };

/**
 * A step for the documents that follow this one (orders of a quote, invoices
 * of an order). Done only once one of them is issued or posted: a draft
 * shows as pending with its status, and none leaves the step pending.
 */
export function linkedDocumentsFlowStep(
  documents: LinkedDocument[],
  {
    key,
    label,
    href,
    listHref,
    plural,
    doneStatuses,
    emptyStatus,
    total,
  }: { key: string; label: string; href: (id: string) => string; listHref: string; plural: string; doneStatuses: string[]; emptyStatus?: string; total?: string }
): FlowStep {
  if (documents.length === 0) return { key, label, statusLabel: emptyStatus, state: "pending" };
  const done = documents.filter((document) => doneStatuses.includes(document.status));
  const shown = done[0] ?? documents[0];
  const single = documents.length === 1;
  return {
    key,
    label,
    documentNumber: single ? shown.number : `${documents.length} ${plural}`,
    href: single ? href(shown.id) : listHref,
    // Several: the number opens a list of them (not the whole list page).
    documents: single ? undefined : documents.map((document) => ({ id: document.id, number: document.number, href: href(document.id), status: document.status, amount: document.amount })),
    documentsTotal: single ? undefined : total,
    statusLabel: shown.status,
    state: done.length ? "completed" : "pending",
  };
}

/** Statuses at which a follow-on document counts as done in the flow strip. */
export const DONE_ORDER_STATUSES = ["active", "completed", "issued", "closed"];
export const DONE_INVOICE_STATUSES = ["posted"];

/**
 * The last step of an invoice's flow, "Payment" when nothing is handed over:
 * the word of its badge (`paymentStatusOf`; a draft is unpaid) and, when the
 * invoice has stock to hand over, delivery or receipt of the goods.
 */
export function settlementFlowStep({
  key,
  label: goodsLabel,
  documentStatus,
  paymentStatus,
  goods,
}: {
  key: string;
  /** With goods to hand over: "Payment & delivery". */
  label: string;
  documentStatus: string;
  paymentStatus: string | null | undefined;
  /** null when nothing physical is handed over (no stock lines, or inventory off). */
  goods: { done: boolean; doneLabel: string } | null;
}): FlowStep {
  const label = goods ? goodsLabel : "Payment";
  if (documentStatus === "void") return { key, label, documentNumber: "Not required", state: "skipped" };
  const paid = paymentStatus === "paid";
  const goodsDone = goods ? goods.done : true;
  return {
    key,
    label,
    documentNumber: paid && goods?.done ? `Paid & ${goods.doneLabel}` : statusLabel(paymentStatus ?? "unpaid"),
    state: paid && goodsDone ? "completed" : "pending",
  };
}

/**
 * The pro formas made in a flow, as a step of its own between the order and
 * the invoice (owner's flow: quote → order → pro forma → invoice). Only for
 * reference: a pro forma never holds up or completes anything. Null when
 * there are none, so flows without pro formas look as before.
 */
export function proformaFlowStep(
  rows: { id: string; proforma_number: string; document_status: string; request_total_minor: number; currency_code: string }[],
  side: "sales" | "purchases",
  businessId: string,
  formatAmount: (minor: number, currency: string) => string,
): FlowStep | null {
  if (!rows.length) return null;
  const path = side === "purchases" ? "purchases/proformas" : "sales/proformas";
  return linkedDocumentsFlowStep(
    rows.map((row) => ({ id: row.id, number: row.proforma_number, status: row.document_status, amount: formatAmount(row.request_total_minor, row.currency_code) })),
    {
      key: "proforma",
      label: side === "purchases" ? "Supplier pro forma" : "Pro forma invoice",
      href: (id) => `/b/${businessId}/${path}/${id}`,
      listHref: `/b/${businessId}/${path}`,
      plural: "Pro formas",
      doneStatuses: ["sent"],
    },
  );
}

/** `steps` with `step` placed just before the step keyed `beforeKey` (unchanged when `step` is null). */
export function withStepBefore(steps: FlowStep[], beforeKey: string, step: FlowStep | null): FlowStep[] {
  if (!step) return steps;
  const at = steps.findIndex((existing) => existing.key === beforeKey);
  return at === -1 ? [...steps, step] : [...steps.slice(0, at), step, ...steps.slice(at)];
}
