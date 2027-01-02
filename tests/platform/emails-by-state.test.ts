import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

// Emails say what is true of the paper on the day they leave: no field stands
// in them as typed, nobody is asked to pay a void, paid or draft invoice, and
// what was cancelled doesn't go out at all.

for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "SMTP_SECURE"]) delete process.env[key];
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { lastEmailOf, sendEmail } = await import("../../src/modules/email/email-service");
const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
const { buildDocumentEmailContext, buildDocumentEmailDefaults } = await import("../../src/modules/email/email-defaults");
const templates = await import("../../src/modules/email/email-template-service");
const { emailHtmlToText } = await import("../../src/modules/email/email-html");
const EmailActions = await import("../../src/modules/email/actions");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Palm Court LLC", email: "accounts@palm.example", isActive: true });
const silentId = createCustomer(b, u, { name: "No Address LLC", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Jebel Electric LLC", email: "sales@jebel.example" } as never));
const line = { description: "Work", quantity: "1", unitPrice: "1000", discountType: "none", discountValue: "0", taxCodeId: VAT, projectId: "" };
const invoice = (intent: "draft" | "post", extra: object = {}) =>
  invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: addDaysIso(today, 30), currencyCode: "AED", lines: [{ ...line, salesAccountId: "acct-sales-4000" }], ...extra } as never, intent);
const receipt = (invoiceId: string, amount: string) => createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId, amount }] } as never);
const context = { userId: u, userEmail: "me@demo.example", businessName: "Demo", businessCurrency: "AED" };
const send = (type: string, id: string, input: object = {}) => sendDocumentEmail(context, b, type, id, "typed by the page", { to: "accounts@palm.example", subject: "Hello", messageHtml: "<p>Hello</p>", attachPdf: false, ...input });
/** The text the window opens with, for an invoice. */
const textOf = (id: string) => {
  const record = invoices.getInvoice(b, u, id)!;
  const source = { currencyCode: "AED", documentNumber: record.invoice.invoiceNumber, documentDate: record.invoice.invoiceDate, dueDate: record.invoice.dueDate, partyName: record.customer.name, totalMinor: record.invoice.totalMinor, documentStatus: record.invoice.documentStatus, balanceMinor: record.balanceMinor };
  return emailHtmlToText(buildDocumentEmailDefaults(buildDocumentEmailContext("Demo", "Invoice", source, ""), "", { businessId: b, userId: u, templateType: "sales-invoice" }).messageHtml).replace(/\u00a0/g, " ");
};
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: u, name: "Owner", email: "me@demo.example", status: "active" }, session: { id: "s", userId: u } });
const asOwner = <T>(work: () => Promise<T>): Promise<T> => workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false } as never, () =>
  workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers({ origin: getTrustedOrigins()[0] ?? "http://localhost:3000" }) } as never, work));

test("every stored and every built-in template is filled in without a field left over", () => {
  const filled = { customerName: "Jebel Electric LLC", documentNumber: "PO-1", businessName: "Demo", total: "AED 1.00", balance: "AED 1.00", documentDate: "1 Jan 2027", dueDate: "2 Jan 2027", paymentStatus: "It is open.", currency: "AED" };
  const stored = sqlite.prepare("SELECT document_type AS type, subject, body FROM email_templates").all() as { type: string; subject: string; body: string }[];
  assert.ok(stored.some((row) => row.body.includes("{{supplier_name}}")), "the purchase order template every business starts with");
  for (const template of [...stored, ...Object.values(templates.DEFAULT_TEMPLATES)]) {
    const { subject, body } = templates.interpolateEmailTemplate(template, filled);
    assert.equal(templates.leftoverField(`${subject}\n${body}`), null, body);
  }
  const order = templates.getEmailTemplate(b, u, "purchase-order")!;
  assert.match(templates.interpolateEmailTemplate(order, filled).body, /^Dear Jebel Electric LLC,/);
  assert.equal(templates.interpolateEmailTemplate({ subject: "{{ Customer-Name }}", body: "{{SUPPLIERNAME}}" }, filled).subject, "Jebel Electric LLC", "spaces, capitals and hyphens don't matter");
});

test("a mistyped field is refused when the template is saved, and nothing with one is sent", async () => {
  const save = (body: string, subject = "Quote") => templates.saveEmailTemplate(b, u, "sales-quote", { subject, body });
  assert.throws(() => save("quote {{document_nummer}}"), /\{\{document_nummer\}\} is not a field/);
  assert.throws(() => save("Hello", "{{nr}}"), /\{\{nr\}\} is not a field/);
  assert.throws(() => save("Hello {{customer_name}, bye"), /\{\{customer_name\}/);
  assert.throws(() => save("Hello {customer_name}"), /^Error: \{customer_name\} would be sent as it stands\. A field has two braces on each side: \{\{customer_name\}\}\.$/);
  assert.throws(() => save("Hello { Customer Name }}"), /two braces/);
  assert.equal(templates.leftoverField("Hi {customer_name}"), "{customer_name}");
  assert.equal(templates.leftoverField("Sizes {2 m} and {red}, see {}"), null, "braces of the writer's own");
  save("Hello {{ customer_name }}, {{supplier_name}} {red}");
  templates.resetEmailTemplate(b, u, "sales-quote");

  // A template stored before this was checked.
  sqlite.prepare("UPDATE email_templates SET body = 'quote {{document_nummer}}' WHERE document_type = 'sales_quote'").run();
  const quoteId = quotes.saveSalesQuote(b, u, { customerId, date: today, lines: [line] } as never, "issue");
  const defaults = buildDocumentEmailDefaults(buildDocumentEmailContext("Demo", "Sales Quote", { currencyCode: "AED", documentNumber: "SQ", documentDate: today, dueDate: "-", partyName: "Palm", totalMinor: 1 }, ""), "", { businessId: b, userId: u });
  const refused = await send("sales-quote", quoteId, { messageHtml: defaults.messageHtml });
  assert.match(refused.error!, /\{\{document_nummer\}\} would be sent as it stands/);
  assert.ok(refused.fieldErrors?.messageHtml);
  assert.match((await send("sales-quote", quoteId, { subject: "Your {{x}}" })).error!, /\{\{x\}\}/);
  // Split by formatting it still reads as a field.
  assert.match((await send("sales-quote", quoteId, { messageHtml: "<p>{<strong>{total</strong>}}</p>" })).error!, /\{\{total\}\}/);
  await assert.rejects(sendEmail(b, u, { from: { email: "a@b.example" }, to: [{ email: "c@d.example" }], subject: "Hi", bodyHtml: "<p>{{name}}</p>", relatedEntityType: "sales_quote" }), /\{\{name\}\}/);
  assert.equal(lastEmailOf(b, u, "sales-quote", quoteId), null, "nothing left");
  templates.resetEmailTemplate(b, u, "sales-quote");
});

test("the text says what is open, that it is paid, or that it is a draft", () => {
  const open = invoice("post");
  const due = formatDate(addDaysIso(today, 30));
  assert.match(textOf(open), /for AED 1,050\.00\. AED 1,050\.00 is open, due /);
  receipt(open, "250");
  assert.match(textOf(open), /for AED 1,050\.00\. AED 800\.00 is open, due /, "what is left, not the total");
  assert.ok(due);
  receipt(open, "800");
  assert.match(textOf(open), /It is paid, thank you\.$/);
  assert.doesNotMatch(textOf(open), /\bdue\b|is open/);
  const draft = textOf(invoice("draft"));
  assert.match(draft, /It is a draft: nothing is due yet\./);
  const late = invoice("post", { invoiceDate: addDaysIso(today, -20), dueDate: addDaysIso(today, -1) });
  assert.match(textOf(late), /is open, it was due /);
  assert.match(textOf(invoice("post", { dueDate: today })), /is open, due /, "today is not late yet");
});

test("a text of one's own that asks for money goes with open invoices only; one that doesn't goes with all", () => {
  const open = invoice("post");
  const paid = invoice("post");
  receipt(paid, "1050");
  templates.saveEmailTemplate(b, u, "sales-invoice", { subject: "Our {{document_number}}", body: "Salam,\n\nplease pay {{balance_due}}." });
  assert.match(textOf(open), /^Salam,/);
  assert.match(textOf(paid), /It is paid, thank you\.$/);
  templates.saveEmailTemplate(b, u, "sales-invoice", { subject: "Our {{document_number}}", body: "Salam,\n\nyour invoice. {{payment_status}}" });
  assert.match(textOf(paid), /^Salam,\n\nyour invoice\. It is paid, thank you\.$/);
  templates.saveEmailTemplate(b, u, "sales-invoice", { subject: "Our {{document_number}}", body: "Salam,\n\nyour invoice is attached." });
  assert.match(textOf(paid), /^Salam,\n\nyour invoice is attached\.$/);
  templates.resetEmailTemplate(b, u, "sales-invoice");
});

test("void and cancelled documents are refused on the server; the number is the document's own", async () => {
  const voided = invoice("post");
  invoices.voidInvoice(b, u, voided);
  assert.match((await send("sales-invoice", voided)).error!, /^INV-\d+ is cancelled, so it can't be emailed\.$/);
  const credited = invoice("post");
  cancelOrCorrectInvoice(b, u, "sales", credited, { choice: "cancel", way: "note", reason: "Not needed" });
  assert.match((await send("sales-invoice", credited)).error!, /^INV-\d+ is cancelled with credit note CN-\d+\. Email CN-\d+ instead\.$/);
  const note = pluck<string>("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ?", credited);
  assert.equal((await send("sales-credit-note", note)).status, "sent");
  const quoteId = quotes.saveSalesQuote(b, u, { customerId, date: today, lines: [line] } as never, "issue");
  quotes.cancelSalesQuote(b, u, quoteId);
  assert.match((await send("sales-quote", quoteId)).error!, /is cancelled/);
  const orderId = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, lines: [{ ...line, taxCodeId: "tax-uae-vat-5-purchases" }] } as never, "issue"));
  assert.equal((await send("purchase-order", orderId)).status, "sent");
  purchaseOrders.cancelPurchaseOrder(b, u, orderId);
  assert.match((await send("purchase-order", orderId)).error!, /is cancelled/);
  const draft = receipt(invoice("post"), "10");
  sqlite.prepare("UPDATE receipts SET document_status = 'draft' WHERE id = ?").run(draft.id);
  assert.match((await send("sales-receipt", draft.id)).error!, /isn't posted yet/);
  sqlite.prepare("UPDATE receipts SET document_status = 'posted' WHERE id = ?").run(draft.id);
  assert.match((await send("sales-invoice", "gone")).error!, /no longer exists/);

  const good = invoice("post");
  const sent = await send("sales-invoice", good);
  assert.equal(pluck("SELECT related_document_number FROM sent_emails WHERE id = ?", sent.emailId), pluck("SELECT invoice_number FROM sales_invoices WHERE id = ?", good));
});

test("the page says when it was last emailed, to whom and how often; a failed try doesn't count", async () => {
  const id = invoice("post");
  assert.equal(lastEmailOf(b, u, "sales-invoice", id), null);
  await send("sales-invoice", id);
  const second = await send("sales-invoice", id, { to: "second@palm.example" });
  sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, cc_addresses, subject, body_html, body_text, status, related_entity_type, related_entity_id, created_by, created_at) VALUES ('failed', 'x', 'a', 'third@palm.example', '', 's', 'b', '', 'failed', 'sales_invoice', ?, ?, '2099-01-01')").run(id, u);
  const last = lastEmailOf(b, u, "sales-invoice", id)!;
  assert.deepEqual([last.id, last.to, last.count], [second.emailId, "second@palm.example", 2]);
  const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM sent_emails WHERE related_entity_type = 'sales_invoice' AND related_entity_id = 'x'").all() as { detail: string }[];
  assert.match(plan[0].detail, /sent_emails_related_idx/);
});

test("a batch names what it leaves out and why, before sending and again on the server", async () => {
  const open = invoice("post");
  const draft = invoice("draft");
  const voided = invoice("post");
  invoices.voidInvoice(b, u, voided);
  const credited = invoice("post");
  cancelOrCorrectInvoice(b, u, "sales", credited, { choice: "cancel", way: "note", reason: "Not needed" });
  const silent = invoices.createInvoice(b, u, { customerId: silentId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line, salesAccountId: "acct-sales-4000" }] } as never, "post");
  const all = [open, draft, voided, credited, silent];
  const check = await asOwner(() => EmailActions.checkInvoiceEmailsAction(b, all));
  assert.deepEqual(check.leftOut, { [draft]: "a draft", [voided]: "void", [credited]: "cancelled with a credit note", [silent]: "no email address" });
  assert.equal(check.connected, true);
  const result = await asOwner(() => EmailActions.batchSendInvoiceEmailsAction(b, all, { attachPdf: false }));
  assert.equal(result.sentCount, 1);
  assert.deepEqual(result.notSent.map((entry) => entry.error), ["a draft", "void", "cancelled with a credit note", "no email address"]);
  assert.ok(result.notSent.every((entry) => /^(DRAFT-)?INV-/.test(entry.number)));
  assert.deepEqual(all.map((id) => lastEmailOf(b, u, "sales-invoice", id)?.count ?? 0), [1, 0, 0, 0, 0]);
});

test("without a mail server the window knows it beforehand and nothing is recorded as tried", async () => {
  const id = invoice("post");
  const before = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: "production" });
  try {
    const defaults = buildDocumentEmailDefaults(buildDocumentEmailContext("Demo", "Invoice", { currencyCode: "AED", documentNumber: "INV", documentDate: today, dueDate: today, partyName: "Palm", totalMinor: 1 }, ""), "", { businessId: b, userId: u });
    assert.deepEqual([defaults.connected, defaults.canConnect], [false, true]);
    assert.match((await send("sales-invoice", id)).error!, /Email isn't connected/);
  } finally {
    Object.assign(process.env, { NODE_ENV: before });
  }
  assert.equal(pluck("SELECT COUNT(*) FROM sent_emails WHERE related_entity_id = ?", id), 0);
});
