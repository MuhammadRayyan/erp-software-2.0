import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { linkedDocumentsFlowStep, madeFromStep } from "@/components/documents/flow-steps";
import type { ProformaLinks } from "./proforma-engine";

const WORDS = {
  sales: { path: "sales", quote: "Sales quote", order: "Sales order", proforma: "Pro forma invoice", invoice: "Sales invoice" },
  purchases: { path: "purchases", quote: "Purchase quote", order: "Purchase order", proforma: "Supplier pro forma", invoice: "Purchase invoice" },
} as const;

/**
 * A pro forma's flow strip: quote → order → the pro forma → the invoice it was
 * last copied to (related information only; the invoice's own payment is on
 * the invoice's page). What it isn't linked to is left out.
 */
export function proformaFlowSteps({
  businessId,
  side,
  proforma,
  links,
}: {
  businessId: string;
  side: "sales" | "purchases";
  proforma: { number: string };
  links: Pick<ProformaLinks, "quote" | "order" | "invoice">;
}): (FlowStep | null)[] {
  const words = WORDS[side];
  const b = `/b/${businessId}/${words.path}`;
  const { quote, order, invoice } = links;
  return [
    madeFromStep("quote", words.quote, quote && { ...quote, href: `${b}/quotes/${quote.id}` }),
    madeFromStep("order", words.order, order && { ...order, href: `${b}/orders/${order.id}` }),
    { key: "proforma", label: words.proforma, documentNumber: proforma.number, state: "current" },
    linkedDocumentsFlowStep(invoice ? [{ ...invoice, href: `${b}/invoices/${invoice.id}` }] : [], { key: "invoice", label: words.invoice, many: "invoices" }),
  ];
}
