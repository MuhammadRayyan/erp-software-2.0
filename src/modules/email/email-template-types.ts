export type EmailTemplate = {
  id: string;
  document_type: string;
  name: string;
  subject: string;
  body: string;
  created_at: string;
  updated_at: string;
};

export const SUPPORTED_TEMPLATE_TYPES: { type: string; name: string; description: string }[] = [
  {
    type: "sales-invoice",
    name: "Sales Invoice",
    description: "Email sent to customer when dispatching a sales invoice.",
  },
  {
    type: "sales-quote",
    name: "Sales Quote",
    description: "Email sent to customer when presenting an estimate or quote.",
  },
  {
    type: "sales-order",
    name: "Sales Order",
    description: "Order confirmation sent upon sales order approval.",
  },
  {
    type: "sales-proforma",
    name: "Pro Forma Invoice",
    description: "Sent to a customer asking for payment (an advance) before the tax invoice.",
  },
  {
    type: "sales-credit-note",
    name: "Credit Note",
    description: "Sent to a customer with a credit note.",
  },
  {
    type: "delivery-note",
    name: "Delivery Note",
    description: "Dispatch notification sent when goods are delivered.",
  },
  {
    type: "purchase-quote",
    name: "Purchase Quote Request",
    description: "Sent to a supplier to request or confirm a quote.",
  },
  {
    type: "purchase-order",
    name: "Purchase Order",
    description: "Official purchase order issued to vendors and suppliers.",
  },
  {
    type: "purchase-proforma",
    name: "Supplier Pro Forma",
    description: "Sent to a supplier with their pro forma as recorded (for example with an advance payment).",
  },
  {
    type: "debit-note",
    name: "Debit Note",
    description: "Sent to a supplier with a debit note.",
  },
  {
    type: "customer-statement",
    name: "Customer Statement",
    description: "Periodic account balance and transaction statement.",
  },
  {
    type: "supplier-statement",
    name: "Supplier Statement",
    description: "Sent to a supplier with their account as recorded in your books.",
  },
  {
    type: "receipt",
    name: "Receipt",
    description: "Confirmation of received payment sent to customers, and to suppliers who paid you back.",
  },
  {
    type: "supplier-payment",
    name: "Payment",
    description: "Sent to a supplier when you have paid them, and to a customer you refunded.",
  },
];

export const TEMPLATE_VARIABLES: { key: string; label: string; example: string }[] = [
  { key: "{{customer_name}}", label: "Customer / Recipient Name", example: "Acme Corp" },
  { key: "{{document_number}}", label: "Document Reference Number", example: "INV-00104" },
  { key: "{{business_name}}", label: "Your Business Name", example: "Global Logistics LLC" },
  { key: "{{total_amount}}", label: "Total Amount", example: "AED 5,250.00" },
  { key: "{{balance_due}}", label: "Remaining Balance Due", example: "AED 5,250.00" },
  { key: "{{document_date}}", label: "Issue Date", example: "15 Oct 2026" },
  { key: "{{due_date}}", label: "Due / Valid Until Date", example: "14 Nov 2026" },
  { key: "{{currency}}", label: "Currency Code", example: "AED" },
];

export const DEFAULT_TEMPLATES: Record<string, { subject: string; body: string }> = {
  "sales-invoice": {
    subject: "Invoice {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find your sales invoice {{document_number}} for {{total_amount}} attached. Payment is due by {{due_date}}.

Remaining Balance Due: {{balance_due}}

Thank you for your business!`,
  },
  "sales-quote": {
    subject: "Sales Quote {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Thank you for your inquiry. Please find our formal sales quotation {{document_number}} for {{total_amount}} attached. This quote is valid until {{due_date}}.

Please let us know if you have any questions or require modifications.`,
  },
  "sales-order": {
    subject: "Sales Order {{document_number}} Confirmation - {{business_name}}",
    body: `Hello {{customer_name}},

Your sales order {{document_number}} has been received and confirmed for a total of {{total_amount}}.

We will keep you updated on dispatch and fulfillment progress.`,
  },
  "sales-proforma": {
    subject: "Pro Forma Invoice {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find our pro forma invoice {{document_number}} attached, for the amount of {{total_amount}}.

This is not a tax invoice: the tax invoice follows once payment is received or the supply is made.`,
  },
  "sales-credit-note": {
    subject: "Credit Note {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find credit note {{document_number}} for {{total_amount}} attached.

Let us know if you have any questions.`,
  },
  "purchase-quote": {
    subject: "Quote request {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find our quote request {{document_number}} attached. We would appreciate your best price and delivery time.`,
  },
  "purchase-proforma": {
    subject: "Your pro forma {{document_number}} - {{business_name}}",
    body: `Hello {{customer_name}},

Please find attached your pro forma {{document_number}} for {{total_amount}}, as recorded by us.

Let us know if anything needs correcting.`,
  },
  "debit-note": {
    subject: "Debit Note {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find debit note {{document_number}} for {{total_amount}} attached.

Let us know if you have any questions.`,
  },
  "delivery-note": {
    subject: "Delivery Note {{document_number}} for {{customer_name}}",
    body: `Hello {{customer_name}},

Please find delivery note {{document_number}} for your recent order attached. 

Kindly inspect the delivered items upon arrival and let us know if anything requires attention.`,
  },
  "purchase-order": {
    subject: "Purchase Order {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Please find attached our official Purchase Order {{document_number}} for {{total_amount}}.

Kindly confirm receipt and provide estimated delivery schedule.`,
  },
  "customer-statement": {
    subject: "Account Statement from {{business_name}}",
    body: `Hello {{customer_name}},

Please find attached your statement of account from {{business_name}} as of {{document_date}}.

Current outstanding balance: {{balance_due}}

Thank you for your continued partnership.`,
  },
  "supplier-statement": {
    subject: "Account Statement from {{business_name}}",
    body: `Hello {{customer_name}},

Please find attached your account in our books as of {{document_date}}.

Balance: {{balance_due}}

Please let us know if it differs from yours.`,
  },
  receipt: {
    subject: "Receipt {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

We have successfully received your payment of {{total_amount}} referenced under receipt {{document_number}}.

Your updated account balance is {{balance_due}}. Thank you for your prompt payment!`,
  },
  "supplier-payment": {
    subject: "Payment {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

We have paid you {{total_amount}}. Please find the details of payment {{document_number}} attached.`,
  },
};

/**
 * Replaces {{customer_name}}, {{document_number}}, etc. with concrete values.
 */
export function interpolateEmailTemplate(
  template: { subject: string; body: string },
  variables: Record<string, string | null | undefined>
): { subject: string; body: string } {
  // Normalize variable map: support both snake_case and camelCase
  const lookup: Record<string, string> = {
    customer_name: variables.customerName || variables.customer_name || "Customer",
    customername: variables.customerName || variables.customer_name || "Customer",
    document_number: variables.documentNumber || variables.document_number || "",
    documentnumber: variables.documentNumber || variables.document_number || "",
    business_name: variables.businessName || variables.business_name || "Company",
    businessname: variables.businessName || variables.business_name || "Company",
    total_amount: variables.total || variables.total_amount || "",
    total: variables.total || variables.total_amount || "",
    balance_due: variables.balance || variables.balance_due || variables.total || "",
    balance: variables.balance || variables.balance_due || variables.total || "",
    document_date: variables.documentDate || variables.document_date || "",
    documentdate: variables.documentDate || variables.document_date || "",
    due_date: variables.dueDate || variables.due_date || "",
    duedate: variables.dueDate || variables.due_date || "",
    currency: variables.currency || "",
  };

  const replace = (text: string) => {
    return text.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
      const normalized = key.toLowerCase();
      return lookup[normalized] !== undefined ? lookup[normalized] : `{{${key}}}`;
    });
  };

  return {
    subject: replace(template.subject),
    body: replace(template.body),
  };
}
