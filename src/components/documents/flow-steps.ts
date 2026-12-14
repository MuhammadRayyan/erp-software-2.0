import type { FlowStep } from "./document-flow-stepper";

type FulfillmentLine = { itemId: string | null; receivedMicros: number; remainingMicros: number };

const WORDS = {
  delivery: { done: "Delivered", partial: "Partially delivered", awaiting: "Awaiting delivery" },
  receipt: { done: "Received", partial: "Partially received", awaiting: "Awaiting receipt" },
} as const;

/**
 * The delivery / goods-receipt step of an order's flow strip. Only stock-item
 * lines are delivered or received, so an order without any (or with inventory
 * off) has nothing to fulfil: the step is skipped rather than shown as done.
 */
export function fulfillmentFlowStep(
  lines: FulfillmentLine[],
  { key, label, kind, inventoryEnabled }: { key: string; label: string; kind: keyof typeof WORDS; inventoryEnabled: boolean }
): FlowStep {
  const words = WORDS[kind];
  const itemLines = lines.filter((line) => line.itemId);
  if (!inventoryEnabled || itemLines.length === 0) return { key, label, documentNumber: "Not required", state: "skipped" };
  if (itemLines.every((line) => line.remainingMicros === 0)) return { key, label, documentNumber: words.done, statusLabel: "Complete", state: "completed" };
  if (itemLines.some((line) => line.receivedMicros > 0)) return { key, label, documentNumber: words.partial, statusLabel: "Partial", state: "pending" };
  return { key, label, documentNumber: words.awaiting, statusLabel: "Pending", state: "pending" };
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
 * The last step of an invoice's flow: payment (receipts, payments and credit
 * allocations all count, through the balance) and, when the invoice has stock
 * to hand over, delivery or receipt of the goods.
 */
export function settlementFlowStep({
  key,
  label,
  documentStatus,
  paymentStatus,
  totalMinor,
  balanceMinor,
  goods,
  detail,
}: {
  key: string;
  label: string;
  documentStatus: string;
  paymentStatus: string | null | undefined;
  totalMinor: number;
  balanceMinor: number;
  /** null when nothing physical is handed over (no stock lines, or inventory off). */
  goods: { done: boolean; doneLabel: string } | null;
  detail?: string;
}): FlowStep {
  if (documentStatus === "void") return { key, label, documentNumber: "Not required", state: "skipped" };
  const posted = documentStatus === "posted";
  const paid = posted && balanceMinor <= 0;
  const payment = paid ? "Paid" : posted && balanceMinor < totalMinor ? "Partially paid" : "Pending";
  const goodsDone = goods ? goods.done : true;
  return {
    key,
    label,
    documentNumber: paid && goods?.done ? `Paid & ${goods.doneLabel}` : payment,
    statusLabel: paymentStatus ?? undefined,
    detail,
    state: paid && goodsDone ? "completed" : "pending",
  };
}
