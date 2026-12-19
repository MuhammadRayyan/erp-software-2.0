import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DONE_INVOICE_STATUSES } from "@/components/documents/flow-steps";
import type { ProformaLinks } from "./proforma-engine";

const WORDS = {
  sales: { path: "sales", quote: "Sales quote", order: "Sales order", proforma: "Pro forma invoice", invoice: "Sales invoice", settlement: "Payment & delivery" },
  purchases: { path: "purchases", quote: "Purchase quote", order: "Purchase order", proforma: "Supplier pro forma", invoice: "Purchase invoice", settlement: "Payment & goods receipt" },
} as const;

/**
 * A pro forma's flow strip: quote → order → the pro forma → the invoice it was
 * copied to → that invoice's payment (and delivery). The quote and order are
 * skipped when it names none; `settlement` is the invoice's last step (built by
 * the page from the invoice), pending while there is no invoice.
 */
export function proformaFlowSteps({
  businessId,
  side,
  proforma,
  links,
  settlement,
}: {
  businessId: string;
  side: "sales" | "purchases";
  proforma: { number: string; status: string };
  links: Pick<ProformaLinks, "quote" | "order" | "invoice">;
  settlement: FlowStep | null;
}): FlowStep[] {
  const words = WORDS[side];
  const b = `/b/${businessId}/${words.path}`;
  const { quote, order, invoice } = links;
  return [
    { key: "quote", label: words.quote, documentNumber: quote?.number, href: quote ? `${b}/quotes/${quote.id}` : undefined, statusLabel: quote?.status, state: quote ? "completed" : "skipped" },
    { key: "order", label: words.order, documentNumber: order?.number, href: order ? `${b}/orders/${order.id}` : undefined, statusLabel: order?.status, state: order ? "completed" : "skipped" },
    {
      key: "proforma",
      label: words.proforma,
      documentNumber: proforma.number,
      statusLabel: side === "purchases" && proforma.status === "sent" ? "Recorded" : proforma.status,
      state: "current",
    },
    invoice
      ? { key: "invoice", label: words.invoice, documentNumber: invoice.number, href: `${b}/invoices/${invoice.id}`, statusLabel: invoice.status, state: DONE_INVOICE_STATUSES.includes(invoice.status) ? "completed" : "pending" }
      : { key: "invoice", label: words.invoice, statusLabel: "Not invoiced", state: "pending" },
    settlement ?? { key: "settlement", label: words.settlement, state: "pending" },
  ];
}

/** The settlement step's label, for the page building it from the invoice. */
export function proformaSettlementLabel(side: "sales" | "purchases") {
  return WORDS[side].settlement;
}
