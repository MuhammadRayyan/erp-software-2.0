import type { FlowStep } from "./document-flow-stepper";
import type { FlowStepDocument } from "./flow-step-documents-menu";

type FulfillmentLine = { itemId: string | null; item?: { itemType?: string } | null; receivedMicros: number; remainingMicros: number };

/** Goods wait for delivery; a service, or text typed on the line, doesn't. */
export const waitsForDelivery = (line: Pick<FulfillmentLine, "itemId" | "item">) => Boolean(line.itemId) && line.item?.itemType !== "S";

/** An order's lines that are delivered (received): goods, and the others once something of them was. A service nobody ever delivers doesn't hold the order open. */
export const deliveredLines = <Line extends FulfillmentLine>(lines: readonly Line[]) => lines.filter((line) => waitsForDelivery(line) || line.receivedMicros > 0);

const WORDS = {
  delivery: { label: "Delivery", done: "Delivered", partial: "Partially delivered", over: "Over-delivered", many: "delivery notes" },
  receipt: { label: "Goods receipt", done: "Received", partial: "Partially received", over: "Over-received", many: "goods receipts" },
} as const;

/** A document this one was made from: its quote, its order. Null without one, so the strip shows only what exists. */
export const madeFromStep = (key: string, label: string, document: { number: string; status?: string | null; href: string } | null | undefined): FlowStep | null =>
  document ? { key, label, documentNumber: document.number, href: document.href, statusLabel: document.status ?? undefined, state: "completed" } : null;

/** One opens directly; several open a list. */
const linksOf = (documents: FlowStepDocument[], many: string): Pick<FlowStep, "documentNumber" | "href" | "documents"> =>
  documents.length === 1 ? { documentNumber: documents[0].number, href: documents[0].href } : { documentNumber: `${documents.length} ${many}`, documents };

/**
 * The goods handed over: the delivery notes / goods receipts with one word for
 * how far they are. `complete`: nothing is left to deliver (receive); null
 * where that isn't known (a quote), then nothing is said about it. Null
 * without any document: what still has to go out is no step yet.
 */
export function goodsFlowStep(documents: FlowStepDocument[], { kind, complete, over = false }: { kind: keyof typeof WORDS; complete: boolean | null; over?: boolean }): FlowStep | null {
  const live = documents.filter((document) => document.status !== "void");
  if (!live.length) return null;
  const words = WORDS[kind];
  const posted = live.some((document) => document.status === "posted");
  return {
    key: "goods",
    label: words.label,
    ...linksOf(live, words.many),
    statusLabel: !posted ? "Draft" : over ? words.over : complete ? words.done : complete === null ? undefined : words.partial,
    state: posted && complete !== false ? "completed" : "pending",
  };
}

/**
 * The delivery / goods-receipt step of an order, over its `deliveredLines`: an
 * order of free text follows its documents. More than ordered
 * (`surplusMicros`) is allowed and marked "Over-delivered" / "Over-received".
 */
export function fulfillmentFlowStep(lines: FulfillmentLine[], { kind, surplusMicros = 0, documents = [] }: { kind: keyof typeof WORDS; surplusMicros?: number; documents?: FlowStepDocument[] }): FlowStep | null {
  return goodsFlowStep(documents, { kind, complete: deliveredLines(lines).every((line) => line.remainingMicros === 0), over: surplusMicros > 0 });
}

/** Cancelled one way or another: still listed, but it says nothing about how far the others are. */
const OFF = ["void", "cancelled", "credited", "debited", "superseded"];
/** Issued or posted: more than a draft. */
const isDraft = (status: string) => ["draft", "pending_approval"].includes(status);

/**
 * A step for the documents that follow this one (orders of a quote, invoices
 * of an order), with the one status they share; else how many are drafts.
 * Null when there are none.
 */
export function linkedDocumentsFlowStep(documents: FlowStepDocument[], { key, label, many }: { key: string; label: string; many: string }): FlowStep | null {
  if (!documents.length) return null;
  const counting = documents.some((document) => !OFF.includes(document.status)) ? documents.filter((document) => !OFF.includes(document.status)) : documents;
  const drafts = counting.filter((document) => isDraft(document.status)).length;
  const shared = counting.every((document) => document.status === counting[0].status) ? counting[0].status : undefined;
  return {
    key,
    label,
    ...linksOf(documents, many),
    statusLabel: shared ?? (drafts ? `${drafts} ${drafts === 1 ? "draft" : "drafts"}` : undefined),
    state: drafts ? "pending" : "completed",
  };
}

/** The money received or paid on an invoice, with the word of its badge. Null before the first. */
export const paymentFlowStep = (documents: { id: string; number: string; href: string }[], { label, many, paymentStatus }: { label: string; many: string; paymentStatus: string | null | undefined }): FlowStep | null =>
  documents.length
    ? { key: "payment", label, ...linksOf(documents.map((document) => ({ ...document, status: "posted" })), many), statusLabel: paymentStatus ?? undefined, state: paymentStatus === "paid" ? "completed" : "pending" }
    : null;

/** A supplier's pro forma is recorded, not sent. */
export const proformaStatus = (side: "sales" | "purchases", status: string) => (side === "purchases" && status === "sent" ? "Recorded" : status);

/**
 * The pro formas made in a flow, as a step of its own before the invoice
 * (owner's flow: quote → order → pro forma → invoice). Only for reference: a
 * pro forma never holds up or completes anything.
 */
export const proformaFlowStep = (
  rows: { id: string; proforma_number: string; document_status: string; request_total_minor: number; currency_code: string }[],
  side: "sales" | "purchases",
  businessId: string,
  formatAmount: (minor: number, currency: string) => string,
): FlowStep | null =>
  linkedDocumentsFlowStep(
    rows.map((row) => ({ id: row.id, number: row.proforma_number, href: `/b/${businessId}/${side}/proformas/${row.id}`, status: proformaStatus(side, row.document_status), amount: formatAmount(row.request_total_minor, row.currency_code) })),
    { key: "proforma", label: side === "purchases" ? "Supplier pro forma" : "Pro forma invoice", many: "pro formas" },
  );
