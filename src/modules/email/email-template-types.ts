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

/** The fields a template can hold, by the name people see; `types`: only offered there. */
const TEMPLATE_FIELDS: { key: string; label: string; types?: string[] }[] = [
  { key: "customer_name", label: "Name" },
  { key: "document_number", label: "Number" },
  { key: "document_date", label: "Date" },
  { key: "due_date", label: "Due or valid until" },
  { key: "total_amount", label: "Total" },
  { key: "balance_due", label: "Balance" },
  { key: "payment_status", label: "Open or paid", types: ["sales-invoice"] },
  { key: "currency", label: "Currency" },
  { key: "business_name", label: "Your business" },
];

/** What to offer in the template of one document type. */
export function templateFieldsFor(type: string): { key: string; label: string }[] {
  return TEMPLATE_FIELDS.filter((field) => !field.types || field.types.includes(type)).map(({ key, label }) => ({ key: `{{${key}}}`, label }));
}

export const DEFAULT_TEMPLATES: Record<string, { subject: string; body: string }> = {
  "sales-invoice": {
    subject: "Invoice {{document_number}} from {{business_name}}",
    body: `Dear {{customer_name}},

Please find attached invoice {{document_number}} for {{total_amount}}. {{payment_status}}`,
  },
  "sales-quote": {
    subject: "Sales Quote {{document_number}} from {{business_name}}",
    body: `Hello {{customer_name}},

Thank you for your inquiry. Please find our formal sales quotation {{document_number}} for {{total_amount}} attached.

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

Balance: {{balance_due}}`,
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

/** Where an invoice (or a statement's balance) stands when it is emailed. */
export type PaymentState = "open" | "paid" | "draft";

/** What {{payment_status}} says, each sentence written here once. */
export const PAYMENT_TEXT = {
  open: (balance: string, dueDate: string, overdue: boolean) => `${balance} is open${dueDate ? `, ${overdue ? "it was due" : "due"} ${dueDate}` : ""}.`,
  paid: "It is paid, thank you.",
  draft: "It is a draft: nothing is due yet.",
};

/** The invoice texts every business started with. They asked for the whole total whatever was paid, so whoever never changed them gets today's text. */
const OLD_INVOICE_TEXTS = new Set([
  "Dear {{customer_name}},\n\nPlease find attached invoice {{document_number}} for {{total_amount}}, due on {{due_date}}.\n\nThank you for your business.\n\nBest regards,\n{{business_name}}",
  "Hello {{customer_name}},\n\nPlease find your sales invoice {{document_number}} for {{total_amount}} attached. Payment is due by {{due_date}}.\n\nRemaining Balance Due: {{balance_due}}\n\nThank you for your business!",
]);
export const isOldInvoiceText = (type: string, body: string) => type === "sales-invoice" && OLD_INVOICE_TEXTS.has(body.replace(/\r\n/g, "\n").trim());

const ASKS_FOR_MONEY = /\{\{\s*due_?date\s*\}\}|\b(pay|payable|payment|due|overdue|settle|settlement|remit|remittance|outstanding|transfer)\b|دفع|سداد|مستحق|استحقاق/i;

/**
 * The template for a document in this state. One that asks for money and
 * doesn't say {{payment_status}} fits an open invoice only: a paid one or a
 * draft gets the built-in text.
 */
export function templateForState<T extends { subject: string; body: string }>(type: string, template: T, state: PaymentState | undefined): { subject: string; body: string } {
  if (!state || state === "open" || !DEFAULT_TEMPLATES[type]) return template;
  const text = `${template.subject}\n${template.body}`;
  return ASKS_FOR_MONEY.test(text.replace(/\{\{\s*(payment_?status|balance(_?due)?)\s*\}\}/gi, "")) ? DEFAULT_TEMPLATES[type] : template;
}

const FIELD = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** "supplier_name" is another word for the same name; a field may be typed with a space, a hyphen or none. */
const plainKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
const KNOWN_FIELDS = new Set(["suppliername", "total", "balance", ...TEMPLATE_FIELDS.map((field) => plainKey(field.key))]);

/** A field in single braces ("{customer_name}"), which nothing fills in. Other words in braces are the writer's own. */
const singleBraces = (text: string): string | null => {
  for (const [whole, key] of text.matchAll(/\{\s*([^{}\n]*?)\s*\}/g)) if (KNOWN_FIELDS.has(plainKey(key))) return whole;
  return null;
};

/** The first field in a text that nothing fills in ("{{document_nummer}}"), or null. A text that still has one is never saved or sent. */
export function unknownTemplateField(text: string): string | null {
  for (const [whole, key] of text.matchAll(FIELD)) if (!KNOWN_FIELDS.has(plainKey(key))) return whole;
  const rest = text.replace(FIELD, "");
  return rest.includes("{{") ? rest.slice(rest.indexOf("{{")).split(/\s/, 1)[0] : singleBraces(rest);
}

/** What is left of a field in a text that is about to be sent, or null. */
export const leftoverField = (text: string): string | null => /\{\{[^{}\n]*\}\}|\{\{\S*/.exec(text)?.[0] ?? singleBraces(text);

export const leftoverMessage = (field: string) => `${field} would be sent as it stands. Write it out, or take it away.`;

/** Replaces {{customer_name}}, {{document_number}}, etc. with concrete values. */
export function interpolateEmailTemplate(
  template: { subject: string; body: string },
  variables: Record<string, string | null | undefined>
): { subject: string; body: string } {
  const name = variables.customerName || variables.customer_name || "Customer";
  const total = variables.total || variables.total_amount || "";
  const balance = variables.balance || variables.balance_due || total;
  const lookup: Record<string, string> = {
    customername: name,
    suppliername: name,
    documentnumber: variables.documentNumber || variables.document_number || "",
    businessname: variables.businessName || variables.business_name || "Company",
    totalamount: total,
    total,
    balancedue: balance,
    balance,
    paymentstatus: variables.paymentStatus || variables.payment_status || "",
    documentdate: variables.documentDate || variables.document_date || "",
    duedate: variables.dueDate || variables.due_date || "",
    currency: variables.currency || "",
  };
  const replace = (text: string) => text.replace(FIELD, (whole, key: string) => lookup[plainKey(key)] ?? whole);
  return { subject: replace(template.subject), body: replace(template.body).replace(/[ \t]+$/gm, "") };
}
