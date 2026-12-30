import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// E-invoicing says everything that is missing at once, lets through what the official check lets through,
// is done with a refused invoice once it is cancelled, has no deadlines in practice mode and leaves nothing
// behind when it is switched off. One company name. Payloads are checked against the official PINT AE 1.0.5 Schematron.

const { seedDemoData } = await import("../../src/core/db/seed");
const { businesses, users } = await import("../../src/core/db/system-schema");
const { getSystemDb } = await import("../../src/core/db/system");
const { eq } = await import("drizzle-orm");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness, renameBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessProfile, updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const { createCustomer, getCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, updateInvoice, getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { createUnitOfMeasure, listUnitsOfMeasure, setUnitUneceCode, toggleUnitOfMeasure } = await import("../../src/modules/units-of-measure/uom-service");
const { updateTaxSettings } = await import("../../src/modules/tax/tax-settings-service");
const { trnWarning } = await import("../../src/modules/tax/trn-validation");
const { eInvoicingOn, saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, parseValidation } = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleRefreshJob } = await import("../../src/modules/einvoicing/outbox/refresh");
const { countUnsentEInvoices } = await import("../../src/modules/einvoicing/outbox/unsent");
const service = await import("../../src/modules/einvoicing/einvoice-service");
const { whatIsMissing } = await import("../../src/modules/einvoicing/readiness/missing");
const { fixHref } = await import("../../src/modules/einvoicing/ui/fix-href");
const { parseCanonical } = await import("../../src/modules/einvoicing/domain/canonical");
const { pintArtefactsAvailable, validatePintAe } = await import("../../src/modules/einvoicing/pint-ae/validator");
const { getVisibleSettingsGroups } = await import("../../src/modules/settings/settings-registry");

const { admin, standard } = await seedDemoData();
const u = admin.id;
const { id: b } = createBusiness({ name: "Marina Cooling LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u);
const { sqlite } = getBusinessDb(b, u);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const vat5 = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction = 'both' AND is_active = 1 LIMIT 1").id;
const exempt = one<{ id: string; name: string }>("SELECT id, name FROM tax_codes WHERE vat_category = 'exempt' LIMIT 1");
const accounts = one<{ sales: string; asset: string; cogs: string }>("SELECT default_sales_account_id AS sales, default_inventory_asset_account_id AS asset, default_cost_of_sales_account_id AS cogs FROM business_accounting_settings");
const DAY = "2026-12-21";
const TRN = "135790246801003";

const settings = (extra: Record<string, unknown> = {}) => saveEInvoiceSettings(b, u, { enabled: true, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10", ...extra } as never);
const off = () => settings({ enabled: false, aspEnvironment: "disabled" });
const address = { countryCode: "AE", addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi" };
const customer = (name: string, extra: Record<string, unknown> = {}) => createCustomer(b, u, { name, ...extra } as never);
type Line = { description?: string; quantity?: string; unitPrice?: string; taxCodeId?: string; itemId?: string };
const input = (customerId: string, lines: Line[] = [{}], extra: Record<string, unknown> = {}) => ({
  customerId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", ...extra,
  lines: lines.map((line) => ({ description: "Service", quantity: "1", unitPrice: "100.00", salesAccountId: accounts.sales, taxCodeId: vat5, discountType: "none", discountValue: "0", ...line })),
}) as never;
const post = (customerId: string, lines?: Line[], extra?: Record<string, unknown>) => createInvoice(b, u, input(customerId, lines, extra), "post");
const doc = (id: string, type: "sales_invoice" | "sales_credit_note" = "sales_invoice") => getEInvoiceDocumentBySource(sqlite, type, id)!;
const panel = (id: string) => service.getEInvoicePanel(b, u, "sales_invoice", id);
const said = (issues: Parameters<typeof whatIsMissing>[0]) => whatIsMissing(issues).flatMap((entry) => entry.sentences);
const hint = (customerId: string, lines: { itemId?: string; taxCodeId?: string }[] = [{ taxCodeId: vat5 }], extra: Record<string, unknown> = {}) => said(service.draftEInvoiceIssues(b, u, { customerId, invoiceDate: DAY, lines, ...extra }));
function assertOfficiallyValid(id: string) {
  assert.equal(doc(id).status, "Ready", JSON.stringify(parseValidation(doc(id).validation_json).readiness));
  if (!pintArtefactsAvailable("1.0.5")) return;
  assert.deepEqual(validatePintAe("1.0.5", doc(id).xml_payload!).issues.filter((issue) => issue.flag === "fatal").map((issue) => issue.ruleId), []);
}
const mark = (id: string, status: string, stage: string | null, environment = "mock") =>
  sqlite.prepare("UPDATE einvoice_documents SET status = ?, rejection_stage = ?, environment = ?, last_error = 'Refused.' WHERE id = ?").run(status, stage, environment, doc(id).id);

test("while it is off: a unit needs no code, and nothing on the forms asks for anything", () => {
  assert.equal(eInvoicingOn(b, u), false);
  createUnitOfMeasure(b, u, "visit", "Visits", "");
  const visit = listUnitsOfMeasure(b, u).find((unit) => unit.code === "visit")!;
  assert.deepEqual([visit.uneceCode, visit.isActive], [null, true]);
  toggleUnitOfMeasure(b, u, visit.id, false);
  toggleUnitOfMeasure(b, u, visit.id, true);
  assert.throws(() => createUnitOfMeasure(b, u, "trip", "Trips", "NOPE"), /not a unit code/);
  setUnitUneceCode(b, u, visit.id, "e48");
  assert.equal(listUnitsOfMeasure(b, u).find((unit) => unit.code === "visit")!.uneceCode, "E48");
  setUnitUneceCode(b, u, visit.id, "");
  assert.equal(service.eInvoiceHintsActive(b, u), false);
  assert.deepEqual(hint(customer("Nobody Yet")), []);
});

test("everything missing is named at once: the business, its customer and the tax code", () => {
  settings({ legalRegistrationAuthority: "", defaultPaymentMeansCode: "" });
  updateTaxSettings(b, u, { vatRegistered: true, trn: TRN, vatRegistrationEffectiveDate: "2026-01-01", vatDeregistrationDate: "", defaultSupplyEmirate: "dubai" } as never);
  const bare = customer("Bare Buyer", { countryCode: "AE" });
  // The legal name is there from the start; number and authority come together, before a number was typed.
  assert.deepEqual(hint(bare), [
    "Your company's trade licence number is missing.",
    "Your company's issuing authority is missing.",
    "Your company's address is missing.",
    "The customer's TRN and address are missing.",
    "The payment method is missing.",
  ]);
  const overview = service.getEInvoiceSettingsOverview(b, u);
  assert.deepEqual(overview.sellerIssues.map((issue) => issue.ruleId), ["SELLER_REGISTRATION", "SELLER_REGISTRATION_AUTHORITY", "SELLER_ADDRESS_LINE", "SELLER_ADDRESS_CITY", "SELLER_EMIRATE"]);
  assert.equal(overview.seller.legalName, "Marina Cooling LLC");

  updateBusinessProfile(b, u, { legalName: "Marina Cooling LLC", tradingName: "Marina Cooling LLC", companyRegistrationNumber: "112345", addressLine1: "1 Sheikh Zayed Road", city: "Dubai", stateOrEmirate: "Dubai", country: "United Arab Emirates", countryCode: "AE" } as never);
  settings();
  assert.deepEqual(hint(bare), ["The customer's TRN and address are missing."]);
  assert.deepEqual(hint(customer("Half There", { ...address, countrySubdivision: "", trn: "100234567800003" })), ["The customer's emirate is missing."]);
  // An invoice without VAT asks for the customer's licence: number, type and authority in one sentence.
  const noVat = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND is_active = 1 LIMIT 1").id;
  assert.deepEqual(hint(customer("No Licence LLC", { ...address, trn: "100234567800003" }), [{ taxCodeId: noVat }]), ["The customer's trade licence number, registration type and issuing authority are missing."]);
  assert.deepEqual(hint(customer("Numbered LLC", { ...address, trn: "100234567800003", legalRegistrationIdentifier: "CN-1" })), ["The customer's registration type and issuing authority are missing."]);
  // A wrong TRN is said to be wrong, not missing as well.
  const wrong = customer("Wrong TRN LLC", { ...address, trn: "100200300400010" });
  assert.deepEqual(hint(wrong), ["Customer TRN must be 15 digits, start with 1 and end with 03."]);
  // Which tax code, by name, and the link that opens it.
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = NULL WHERE id = ?").run(exempt.id);
  const [missing] = whatIsMissing(service.draftEInvoiceIssues(b, u, { customerId: customer("Tenant LLC", { ...address, trn: "100234567800003" }), lines: [{ taxCodeId: exempt.id }, { taxCodeId: vat5 }, { taxCodeId: exempt.id }] }));
  assert.deepEqual(missing.sentences, [`Choose why the tax code ${exempt.name} is exempt.`]);
  assert.equal(fixHref(b, missing.fix, "", missing.ruleId), `/b/${b}/settings/tax?tab=codes&code=${exempt.id}&field=exemption-reason`);
  assert.equal(fixHref(b, { target: "business-profile", tab: "contact" }, "", "SELLER_ADDRESS_LINE"), `/b/${b}/settings/business-profile?tab=contact&field=addressLine1`);
  // A bank transfer without any IBAN is said on the form already; a credit note names no payment method.
  const known = customer("Known Buyer LLC", { ...address, trn: "100234567800003" });
  assert.deepEqual(hint(known, undefined, { paymentMeansCode: "30" }), ["Bank transfer needs a bank account with an IBAN."]);
  assert.deepEqual(hint(known, undefined, { paymentMeansCode: "30", kind: "credit_note" }), []);
  // The same sentence stands above Post invoice on a draft, and goes with it.
  const draft = createInvoice(b, u, input(bare), "draft");
  assert.deepEqual(service.missingOnDraft(b, u, "sales_invoice", draft).flatMap((entry) => entry.sentences), ["The customer's TRN and address are missing."]);
  assert.deepEqual(service.missingOnDraft(b, standard.id, "sales_invoice", draft), [], "said only to people who may see e-invoices");
  updateInvoice(b, u, draft, input(bare), "post");
  assert.deepEqual(service.missingOnDraft(b, u, "sales_invoice", draft), []);
  assert.deepEqual(panel(draft).document!.missing.flatMap((entry) => entry.sentences), ["The customer's TRN and address are missing."]);
  assert.equal(service.listEInvoiceRegister(b, u, { q: getInvoice(b, u, draft)!.invoice.invoiceNumber }).rows[0].issue, "The customer's TRN and address are missing.");
});

const buyer = customer("Gulf Buyer LLC", { ...address, trn: "100234567800003" });

test("goods without an HS code and a unit without a code go through the official check", () => {
  const visit = listUnitsOfMeasure(b, u).find((unit) => unit.code === "visit")!;
  const item = (name: string, itemType: string, extra: Record<string, unknown> = {}) => {
    const saved = saveInventoryItem(b, u, { name, sku: randomUUID().slice(0, 8), unitId: visit.id, itemType, hsCode: "", serviceAccountingCode: "", salesAccountId: accounts.sales, inventoryAssetAccountId: accounts.asset, costOfSalesAccountId: accounts.cogs, isActive: true, ...extra } as never);
    return typeof saved === "string" ? saved : (saved as { id: string }).id;
  };
  const id = post(buyer, [
    { itemId: item("AC filter", "G"), description: "AC filter", quantity: "0.5" },
    { itemId: item("AC filter and fitting", "B", { serviceAccountingCode: "998713" }), description: "Fitted filter" },
    { itemId: item("Compressor", "G", { hsCode: "841430" }), description: "Compressor" },
    { itemId: item("Cleaning", "S"), description: "Cleaning" },
  ]);
  assertOfficiallyValid(id);
  const xml = doc(id).xml_payload!;
  assert.deepEqual([...xml.matchAll(/<cbc:CommodityCode>(\w)</g)].map((match) => match[1]), ["G", "S"], "the kind is sent only where it asks for nothing more");
});

test("a private customer needs no e-invoice; and becoming a business again brings it back", () => {
  const person = customer("Omar Example", { countryCode: "AE" });
  const id = post(person);
  const other = post(person);
  assert.equal(doc(id).status, "NeedsData");
  assert.equal(panel(id).document!.missing[0].mayBePrivate, true);
  assert.throws(() => service.customerIsPrivate(b, standard.id, person, null), /PERMISSION_DENIED|ACCESS/);
  service.customerIsPrivate(b, u, person, { type: "sales_invoice", id });
  assert.deepEqual([doc(id).status, doc(id).not_applicable_code], ["NotApplicable", "consumer"], "at once on the invoice it was said on");
  handleRefreshJob(sqlite, b);
  assert.equal(doc(other).not_applicable_code, "consumer", "the others follow in the background");
  assert.deepEqual(service.eInvoiceStatusesForList(b, u, "sales_invoice", [id]), {});
  assert.deepEqual(hint(person), []);
  assert.match(one<{ summary: string }>("SELECT summary FROM activity_logs WHERE entity_type = 'customer' AND entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", person).summary, /private person/);
  sqlite.prepare("UPDATE customers SET einvoice_party_kind = 'business' WHERE id = ?").run(person);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(id).status, doc(other).status], ["NeedsData", "NeedsData"]);
  // The document he was marked on is never one of another kind of right: only the customer changed.
  assert.equal(getCustomer(b, u, person)!.einvoicePartyKind, "business");
});

test("a customer who becomes a private person, or joins the tax group, takes his unsent e-invoices off the list", () => {
  const make = (name: string) => { const id = customer(name, { ...address, trn: "100234567800003" }); return { id, invoice: post(id), tried: post(id), queued: post(id) }; };
  const palm = make("Palm Good LLC");
  const group = make("Group Sister LLC");
  for (const { invoice, tried, queued } of [palm, group]) {
    assert.deepEqual([doc(invoice).status, doc(tried).status], ["Ready", "Ready"]);
    // Tried once: the provider may have it, so nothing changes it by itself.
    sqlite.prepare("UPDATE einvoice_documents SET attempt_count = 1 WHERE id = ?").run(doc(tried).id);
    service.submitEInvoice(b, u, doc(queued).id);
  }
  service.customerIsPrivate(b, u, palm.id, null);
  sqlite.prepare("UPDATE customers SET einvoice_same_tax_group = 1 WHERE id = ?").run(group.id);
  const others = one<{ n: number }>("SELECT COUNT(*) AS n FROM einvoice_documents WHERE status = 'Ready'").n;
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(palm.invoice).status, doc(palm.invoice).not_applicable_code], ["NotApplicable", "consumer"]);
  assert.deepEqual([doc(group.invoice).status, doc(group.invoice).not_applicable_code], ["NotApplicable", "excluded"]);
  assert.throws(() => service.submitEInvoice(b, u, doc(palm.invoice).id), /can't be sent/);
  for (const { tried, queued } of [palm, group]) assert.deepEqual([doc(tried).status, doc(queued).status], ["Ready", "Queued"], "one tried before, and one on its way, are left alone");
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM einvoice_documents WHERE status = 'Ready'").n, others - 2, "nobody else's");
  for (const { queued } of [palm, group]) service.cancelQueuedEInvoice(b, u, doc(queued).id);
  handleRefreshJob(sqlite, b);
  assert.equal(doc(palm.queued).not_applicable_code, "consumer", "taken off the queue, it follows too");
});

test("\"Private person\" settles no document of another customer", () => {
  const person = customer("Somebody Else", { countryCode: "AE" });
  const theirs = post(buyer);
  mark(theirs, "Rejected", "provider");
  service.customerIsPrivate(b, u, person, { type: "sales_invoice", id: theirs });
  assert.equal(getCustomer(b, u, person)!.einvoicePartyKind, "consumer");
  assert.equal(doc(theirs).status, "Rejected");
  mark(theirs, "Ready", null);
});

test("a refused invoice that was cancelled is done with, whatever refused it", () => {
  const count = () => service.countEInvoicesToDo(b, u);
  const id = post(buyer);
  mark(id, "Rejected", "exchange", "production");
  sqlite.prepare("UPDATE einvoice_documents SET report_due_date = '2026-01-01' WHERE id = ?").run(doc(id).id);
  const waiting = count();
  assert.deepEqual([panel(id).document!.overdue, panel(id).document!.practice], [true, false]);
  assert.equal(service.listEInvoiceRegister(b, u, { status: "overdue" }).total, 1);
  const { noteId } = cancelOrCorrectInvoice(b, u, "sales", id, { choice: "copy", way: "note", reason: "Wrong address" } as never) as { noteId: string };
  const number = one<{ n: string }>("SELECT credit_note_number AS n FROM sales_credit_notes WHERE id = ?", noteId).n;
  assert.deepEqual(panel(id).document!.cancelledBy, [{ id: noteId, number }]);
  assert.equal(panel(id).document!.overdue, false);
  assert.deepEqual(service.eInvoiceStatusesForList(b, u, "sales_invoice", [id]), { [id]: "Cancelled" });
  const register = service.listEInvoiceRegister(b, u, { status: "cancelled" });
  assert.deepEqual(register.rows.map((row) => [row.sourceId, row.issue, row.overdue]), [[id, `Cancelled with credit note ${number}`, false]]);
  assert.deepEqual([register.counts.cancelled, register.counts.Rejected ?? 0, register.counts.overdue], [1, 0, 0]);
  for (const status of ["attention", "open", "Rejected", "overdue"] as const) assert.ok(!service.listEInvoiceRegister(b, u, { status, pageSize: 200 }).rows.some((row) => row.sourceId === id), status);
  assert.equal(count(), waiting - 1 + (doc(noteId, "sales_credit_note").status === "Ready" ? 1 : 0), "only its credit note is left to send");

  // Credited in part it still waits; a voided or draft credit note cancels nothing.
  const part = post(buyer);
  mark(part, "Rejected", "exchange");
  sqlite.prepare("UPDATE sales_credit_notes SET source_invoice_id = ?, total_minor = total_minor - 1 WHERE id = ?").run(part, noteId);
  assert.equal(service.eInvoiceStatusesForList(b, u, "sales_invoice", [part])![part], "Rejected");
  sqlite.prepare("UPDATE sales_credit_notes SET total_minor = total_minor + 1, document_status = 'void' WHERE id = ?").run(noteId);
  assert.equal(service.eInvoiceStatusesForList(b, u, "sales_invoice", [part])![part], "Rejected");
  sqlite.prepare("UPDATE sales_credit_notes SET document_status = 'posted', source_invoice_id = ? WHERE id = ?").run(id, noteId);
  mark(part, "Ready", null);
});

test("practice has no deadlines; switched off, it leaves nothing behind, and switched on again it goes on", () => {
  const id = post(buyer);
  sqlite.prepare("UPDATE einvoice_documents SET report_due_date = '2026-01-01' WHERE id = ?").run(doc(id).id);
  assert.deepEqual([panel(id).document!.practice, panel(id).document!.overdue], [true, false]);
  assert.equal(service.listEInvoiceRegister(b, u, { status: "overdue" }).total, 0);
  assert.equal(countUnsentEInvoices(sqlite), 0, "practice e-invoices are never waiting to be sent");
  const real = one<{ source_id: string }>("SELECT source_id FROM einvoice_documents WHERE environment = 'production'").source_id;
  mark(post(buyer), "Held", null);

  off();
  assert.equal(panel(id).document, null);
  assert.equal(service.missingOnDraft(b, u, "sales_invoice", id).length, 0);
  assert.equal(service.countEInvoicesToDo(b, u), 0);
  const left = service.listEInvoiceRegister(b, u, { pageSize: 200 });
  assert.deepEqual([left.rows.map((row) => row.sourceId), left.counts.all], [[real], 1], "one a provider has stays to be seen");
  assert.equal(service.listEInvoiceRegisterCustomers(b, u).length, 1);
  assert.deepEqual(Object.keys(service.eInvoiceStatusesForList(b, u, "sales_invoice", [id, real])!), [real]);
  sqlite.prepare("UPDATE einvoice_documents SET environment = 'disabled' WHERE source_id = ?").run(real);
  assert.equal(service.eInvoiceStatusesForList(b, u, "sales_invoice", [id, real]), null, "no column at all");

  // Edited while it was off: checked again once it is on.
  updateInvoice(b, u, id, input(buyer, [{ unitPrice: "120.00" }]), "post");
  assert.equal(doc(id).not_applicable_code, "off");
  settings();
  handleRefreshJob(sqlite, b);
  assertOfficiallyValid(id);
  assert.equal(parseCanonical(doc(id).canonical_json)!.totals.payable, "126.00");
});

test("one company name: renaming reaches the papers, posted ones keep theirs, and an empty legal name is the business's name", () => {
  const nameInList = () => getSystemDb().select().from(businesses).where(eq(businesses.id, b)).get()!.name;
  const sellerOf = (id: string) => parseCanonical(doc(id).canonical_json)!.seller.legalName;
  const names = () => [nameInList(), getBusinessProfile(b, u).tradingName, getBusinessProfile(b, u).legalName];
  const before = post(buyer);
  renameBusiness(b, u, "Marina Climate LLC");
  assert.deepEqual(names(), Array(3).fill("Marina Climate LLC"));
  // Saving something else there no longer brings the old name back.
  updateBusinessProfile(b, u, { ...getBusinessProfile(b, u), phone: "04 000 0000" } as never);
  assert.deepEqual(names(), Array(3).fill("Marina Climate LLC"));
  service.recheckEInvoice(b, u, "sales_invoice", before);
  assert.equal(getInvoice(b, u, before)!.invoice.sellerLegalName, "Marina Cooling LLC");
  assert.equal(sellerOf(before), "Marina Cooling LLC", "paper and e-invoice name the seller they were posted with");
  assertOfficiallyValid(before);
  assert.deepEqual(panel(before).document!.nameChanged, { on: "Marina Cooling LLC", now: "Marina Climate LLC" }, "the tab says so while it isn't sent");
  mark(before, "Accepted", null);
  assert.equal(panel(before).document!.nameChanged, null);
  mark(before, "Ready", null);
  const renamed = post(buyer);
  assert.equal(sellerOf(renamed), "Marina Climate LLC");
  assert.equal(panel(renamed).document!.nameChanged, null);

  // A legal name of its own stays; the trading name in the profile reaches the list of businesses.
  updateBusinessProfile(b, u, { ...getBusinessProfile(b, u), legalName: "Marina Climate Trading LLC", tradingName: "Marina Climate" } as never);
  assert.equal(nameInList(), "Marina Climate");
  renameBusiness(b, u, "Marina Air");
  assert.deepEqual(names(), ["Marina Air", "Marina Air", "Marina Climate Trading LLC"]);
  // An imported copy keeps its own name in the list until the name itself is changed.
  getSystemDb().update(businesses).set({ name: "Marina Air (Imported)" }).where(eq(businesses.id, b)).run();
  updateBusinessProfile(b, u, { ...getBusinessProfile(b, u), phone: "04 111 1111" } as never);
  assert.equal(nameInList(), "Marina Air (Imported)");

  // A business from before: the profile never had a name.
  sqlite.prepare("UPDATE business_profile SET legal_name = NULL, trading_name = NULL").run();
  assert.equal(service.getEInvoiceSettingsOverview(b, u).seller.legalName, "Marina Air (Imported)");
  const nameless = post(buyer);
  assert.equal(sellerOf(nameless), "Marina Air (Imported)");
  assertOfficiallyValid(nameless);
});

test("switched off for the whole account by the platform, no form asks for e-invoice details", () => {
  assert.equal(eInvoicingOn(b, u), true);
  const owner = getSystemDb().select().from(businesses).where(eq(businesses.id, b)).get()!.ownerUserId;
  // The platform admin's own businesses always keep it: another owner, whose account lacks the module.
  getSystemDb().update(users).set({ allowedModulesJson: JSON.stringify(["sales", "settings"]) }).where(eq(users.id, standard.id)).run();
  getSystemDb().update(businesses).set({ ownerUserId: standard.id }).where(eq(businesses.id, b)).run();
  assert.equal(eInvoicingOn(b, u), false);
  getSystemDb().update(businesses).set({ ownerUserId: owner }).where(eq(businesses.id, b)).run();
  assert.equal(eInvoicingOn(b, u), true);
});

test("a TRN the e-invoice refuses is marked, not refused; the settings list the tab only to those who have it", () => {
  assert.equal(trnWarning("100200300400010"), "A UAE TRN ends with 03. E-invoices refuse this one.");
  assert.deepEqual([trnWarning("100 2003 0040 0003"), trnWarning(""), trnWarning("12345"), trnWarning(null)], [null, null, null, null]);
  assert.ok(customer("Saved Anyway LLC", { ...address, trn: "100200300400010" }));
  const listed = (modules: string[]) => getVisibleSettingsGroups({ businessId: b, isAdmin: false, modules: modules as never }).flatMap((group) => group.searchItems).some((entry) => entry.id === "einvoicing");
  assert.deepEqual([listed(["settings"]), listed(["settings", "einvoicing"])], [false, true]);
});

test("the customer's missing details are filled in on the E-invoice tab, and the e-invoice is checked at once", () => {
  settings();
  const id = customer("Bare Name Trading LLC", { countryCode: "AE" });
  const invoice = post(id);
  const missing = panel(invoice).document!.missing.find((entry) => entry.fix.target === "customer")!;
  assert.deepEqual([missing.wrong, missing.mayBePrivate], [false, true]);
  for (const rule of ["BUYER_ADDRESS_LINE", "BUYER_ADDRESS_CITY", "BUYER_EMIRATE"]) assert.ok(missing.empty.includes(rule), rule);
  const complete = (details: object, who = u) => service.completeCustomer(b, who, id, details, { type: "sales_invoice", id: invoice });
  assert.throws(() => complete({ trn: "123" }), "the customer form's own rules");
  complete({ city: "Abu Dhabi" });
  assert.ok(!panel(invoice).document!.missing[0].empty.includes("BUYER_ADDRESS_CITY"));
  complete({ trn: TRN, addressLine1: "22 Corniche Road", city: "Elsewhere", countrySubdivision: "abu_dhabi" });
  assert.deepEqual(one("SELECT trn, address_line_1 AS line, city, country_subdivision AS emirate FROM customers WHERE id = ?", id), { trn: TRN, line: "22 Corniche Road", city: "Abu Dhabi", emirate: "abu_dhabi" }, "what is there already stays");
  assertOfficiallyValid(invoice);
  assert.throws(() => complete({ addressLine1: "x" }, standard.id));
});
