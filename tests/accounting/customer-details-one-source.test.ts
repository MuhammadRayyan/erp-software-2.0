import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getBusinessTodayIso } from "../../src/core/format";

// One invoice names one customer: the paper and the e-invoice take his name,
// TRN and address from the same place. What was wrong is replaced only when a
// person asks for it; what was missing is filled in on both at once.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, updateInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource } = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleRefreshJob } = await import("../../src/modules/einvoicing/outbox/refresh");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { recheckEInvoice } = await import("../../src/modules/einvoicing/einvoice-service");
const { customerDetailsChanged, takeCustomerDetails } = await import("../../src/modules/documents/buyer-details-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const income = one<{ id: string }>("SELECT default_sales_account_id AS id FROM business_accounting_settings").id;
const vat = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").id;
sqlite.prepare("UPDATE business_profile SET legal_name = 'Northstar', company_registration_number = '1234567', address_line_1 = '1 SZR', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'").run();
saveEInvoiceSettings(b, u, { enabled: true, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10" } as never);

const today = getBusinessTodayIso();
const OLD = "100222222200003";
const NEW = "100234567800003";
const complete = { countryCode: "AE", addressLine1: "22 Corniche", city: "Al Ain", countrySubdivision: "abu_dhabi", trn: NEW, isActive: true };
const input = (customerId: string) => ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Service call", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat }] }) as never;
const make = (details: object) => {
  const customerId = createCustomer(b, u, { name: `Buyer ${randomUUID().slice(0, 6)}`, countryCode: "AE", isActive: true, ...details } as never);
  return { customerId, id: createInvoice(b, u, input(customerId), "post") };
};
const status = (id: string) => getEInvoiceDocumentBySource(sqlite, "sales_invoice", id)!.status;
/** The customer on the paper, and on the e-invoice. */
const named = (id: string) => {
  const { customerName, customerTrn, customerAddress } = getDocumentViewData(b, u, "Northstar", "AED", "sales-invoice", id).data as unknown as Record<string, string>;
  const { buyer } = JSON.parse(getEInvoiceDocumentBySource(sqlite, "sales_invoice", id)!.canonical_json!) as { buyer: { legalName: string; trn: string | null; address: { line1: string | null } } };
  return { paper: [customerName, customerTrn ?? null, customerAddress?.includes("22 Corniche") ?? false], eInvoice: [buyer.legalName, buyer.trn, buyer.address.line1 === "22 Corniche"] };
};
const same = (id: string, expected: unknown[]) => assert.deepEqual(named(id), { paper: expected, eInvoice: expected });

test("details that were missing come onto the paper and the e-invoice in one step, by themselves", () => {
  const { id, customerId } = make({});
  assert.equal(status(id), "NeedsData");
  updateCustomer(b, u, customerId, { name: "Bare Buyer", ...complete } as never);
  handleRefreshJob(sqlite, b);
  const name = named(id).paper[0];
  assert.notEqual(name, "Bare Buyer", "his name was there, so it stays until somebody asks");
  same(id, [name, NEW, true]);
  assert.deepEqual([status(id), customerDetailsChanged(b, u, "sales_invoice", id)], ["Ready", true]);
});

test("a wrong TRN stays on both until somebody asks: Check again, Use the new ones, or Edit and Save", () => {
  for (const ask of [
    (id: string) => recheckEInvoice(b, u, "sales_invoice", id),
    (id: string) => takeCustomerDetails(b, u, "sales_invoice", id),
    (id: string, customerId: string) => updateInvoice(b, u, id, input(customerId), "post"),
  ]) {
    for (const start of [{ trn: OLD }, { ...complete, trn: OLD }]) {
      const { id, customerId } = make(start);
      const name = named(id).paper[0];
      updateCustomer(b, u, customerId, { name: "Right Buyer LLC", ...complete } as never);
      handleRefreshJob(sqlite, b);
      same(id, [name, OLD, true]);
      assert.equal(status(id), "Ready");
      ask(id, customerId);
      same(id, ["Right Buyer LLC", NEW, true]);
      assert.deepEqual([status(id), customerDetailsChanged(b, u, "sales_invoice", id)], ["Ready", false], "and nothing was sent");
    }
  }
});

test("in a finalized VAT return the invoice keeps its customer, and an e-invoice made of it names the same one", () => {
  const { id, customerId } = make({ ...complete, trn: OLD });
  const name = named(id).paper[0];
  updateCustomer(b, u, customerId, { name: "Right Buyer LLC", ...complete } as never);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(today);
  recheckEInvoice(b, u, "sales_invoice", id);
  same(id, [name, OLD, true]);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run();
});

test("one that is on its way or was sent never changes", () => {
  const { id, customerId } = make({ ...complete, trn: OLD });
  updateCustomer(b, u, customerId, { name: "Right Buyer LLC", ...complete } as never);
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitted' WHERE source_id = ?").run(id);
  const before = named(id);
  handleRefreshJob(sqlite, b);
  assert.throws(() => takeCustomerDetails(b, u, "sales_invoice", id));
  assert.throws(() => recheckEInvoice(b, u, "sales_invoice", id));
  assert.deepEqual([named(id), customerDetailsChanged(b, u, "sales_invoice", id)], [before, false]);
});

const address = (id: string) => (JSON.parse(getEInvoiceDocumentBySource(sqlite, "sales_invoice", id)!.canonical_json!) as { buyer: { address: Record<string, string | null> } }).buyer.address;
const errors = (id: string) => (JSON.parse(getEInvoiceDocumentBySource(sqlite, "sales_invoice", id)!.validation_json!) as { readiness: { severity: string; message: string; fix: { target: string } }[] }).readiness.filter((issue) => issue.severity === "error").map((issue) => [issue.message, issue.fix.target]);
const CHANGED = "The customer's details have changed. Use the new ones.";
const IN_DUBAI = { ...complete, addressLine1: "Villa 8", city: "Dubai", countrySubdivision: "dubai" };

test("an old address is never sent with the customer's new city and emirate", () => {
  // Posted while e-invoicing was off, so nothing tells the parts of the old address apart.
  const { id, customerId } = make(IN_DUBAI);
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(id);
  updateCustomer(b, u, customerId, { name: "Moved Buyer", ...complete } as never);
  saveEInvoiceSettings(b, u, { enabled: true, startDate: today, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10" } as never);
  for (let pass = 0; pass < 2; pass += 1) {
    handleRefreshJob(sqlite, b);
    assert.deepEqual([status(id), errors(id)], ["NeedsData", [[CHANGED, "document"]]]);
    assert.deepEqual(address(id), { line1: "Villa 8, Dubai, United Arab Emirates", line2: null, city: null, subdivision: null, postalCode: null, countryCode: null });
  }
  takeCustomerDetails(b, u, "sales_invoice", id);
  assert.deepEqual([status(id), address(id).city, address(id).subdivision], ["Ready", "Al Ain", "AUH"]);

  // Its first e-invoice knows the parts: a TRN that was missing comes in, and the old address stays whole.
  const known = make({ ...IN_DUBAI, trn: "" });
  updateCustomer(b, u, known.customerId, { name: "Moved Buyer", ...complete } as never);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([status(known.id), address(known.id).line1, address(known.id).city, address(known.id).subdivision], ["Ready", "Villa 8", "Dubai", "DXB"]);

  // Wrong at the customer as well: then he is what has to be mended.
  const both = make({ ...complete, trn: "" });
  updateCustomer(b, u, both.customerId, { name: "Moved Buyer", ...complete, trn: "", addressLine1: "9 Corniche" } as never);
  handleRefreshJob(sqlite, b);
  assert.deepEqual(errors(both.id).map(([, target]) => target), ["customer"]);
});

test("office and floor changed places at the customer: the e-invoice keeps the address the paper prints", () => {
  const at = (addressLine1: string) => ({ ...IN_DUBAI, addressLine1, postalCode: "12345" });
  const { id, customerId } = make({ ...at("Office 12, Floor 5, Bay Tower"), trn: "" });
  updateCustomer(b, u, customerId, { name: "Swapped Buyer", ...at("Office 5, Floor 12, Bay Tower") } as never);
  handleRefreshJob(sqlite, b);
  const printed = () => (getDocumentViewData(b, u, "Northstar", "AED", "sales-invoice", id).data as unknown as Record<string, string>).customerAddress;
  assert.match(printed(), /^Office 12, Floor 5, Bay Tower/);
  assert.deepEqual([address(id).line1, customerDetailsChanged(b, u, "sales_invoice", id)], ["Office 12, Floor 5, Bay Tower", true]);
  takeCustomerDetails(b, u, "sales_invoice", id);
  assert.match(printed(), /^Office 5, Floor 12, Bay Tower/);
  assert.deepEqual([address(id).line1, customerDetailsChanged(b, u, "sales_invoice", id)], ["Office 5, Floor 12, Bay Tower", false]);
});

test("in a closed month nothing is filled in, by itself or on saving, and the e-invoice says why it waits", () => {
  const { id, customerId } = make({ ...complete, trn: "" });
  const name = named(id).paper[0];
  updateCustomer(b, u, customerId, { name, ...complete } as never);
  for (const [lock, open] of [
    [() => setFinancialLockDate(b, u, today), () => setFinancialLockDate(b, u, null)],
    [() => sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(today), () => sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run()],
  ]) {
    lock();
    handleRefreshJob(sqlite, b);
    updateInvoice(b, u, id, { ...(input(customerId) as object), reference: "LPO 3" } as never, "post");
    recheckEInvoice(b, u, "sales_invoice", id);
    same(id, [name, null, true]);
    assert.deepEqual([status(id), errors(id)], ["NeedsData", [["The customer's details have changed, but the month or VAT return of this document is closed. Reopen it, then use the new ones.", "document"]]]);
    open();
  }
  handleRefreshJob(sqlite, b);
  same(id, [name, NEW, true]);
});

test("new details on a posted invoice take the rights to edit and to post, whichever way they are asked for", async () => {
  const user = async (name: string, sales: string[]) => (await createAndAddBusinessUser(b, u, { name, email: `${name}@details.test`, password: "password123", role: "standard", capabilities: { sales, einvoicing: ["view", "submit"] } } as never)).userId;
  const [poster, editor, clerk] = [await user("poster", ["view", "post"]), await user("editor", ["view", "edit"]), await user("clerk", ["view", "edit", "post"])];
  const { id, customerId } = make({ ...complete, trn: OLD });
  const name = named(id).paper[0];
  updateCustomer(b, u, customerId, { name: "Right Buyer LLC", ...complete } as never);
  for (const person of [poster, editor]) {
    assert.throws(() => takeCustomerDetails(b, person, "sales_invoice", id), /PERMISSION_DENIED/);
    recheckEInvoice(b, person, "sales_invoice", id);
    same(id, [name, OLD, true]);
  }
  recheckEInvoice(b, clerk, "sales_invoice", id);
  same(id, ["Right Buyer LLC", NEW, true]);
});

test("the activity log says when Edit and Save changed the customer on a posted invoice, and only then", () => {
  const { id, customerId } = make({ ...complete, trn: OLD });
  const said = () => sqlite.prepare("SELECT COUNT(*) FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Took the customer''s present name%'").pluck().get(id);
  updateInvoice(b, u, id, input(customerId), "post");
  assert.equal(said(), 0);
  updateCustomer(b, u, customerId, { name: "Right Buyer LLC", ...complete } as never);
  updateInvoice(b, u, id, input(customerId), "post");
  updateInvoice(b, u, id, input(customerId), "post");
  assert.equal(said(), 1);
});
