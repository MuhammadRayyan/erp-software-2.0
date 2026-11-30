import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Property test (plan 6.3): random invoices and credit notes go through the
// real posting path (calculator → snapshot → XML) and the official PINT AE
// 1.0.4 Schematron. EINVOICE_PROPERTY_COUNT raises the number of documents
// (default 30; the Phase 0 spike used 250).
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-property-")),
  BETTER_AUTH_SECRET: "einvoicing-property-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, parseValidation } = await import("../../src/modules/einvoicing/outbox/document-service");
const { validatePintAe104, pintAe104ArtefactsAvailable } = await import("../../src/modules/einvoicing/pint-ae/v1.0.4/validator");

const COUNT = Number(process.env.EINVOICE_PROPERTY_COUNT ?? 30);

test("random documents through the posting path pass the official Schematron", { skip: !pintAe104ArtefactsAvailable() && "PINT AE artefacts not fetched" }, async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  let seed = Number(process.env.EINVOICE_PROPERTY_SEED ?? 20261129);
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];

  const salesAccount = (sqlite.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const codes = Object.fromEntries(["standard", "zero_rated", "exempt", "out_of_scope"].map((category) => [category,
    (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = ? AND direction IN ('sales', 'both') AND is_active = 1 ORDER BY rate_basis_points DESC LIMIT 1").get(category) as { id: string }).id]));
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.2' WHERE id = ?").run(codes.exempt);
  sqlite.prepare(`UPDATE business_profile SET legal_name = 'Property Seller LLC', company_registration_number = 'TL-778899',
    address_line_1 = 'Office 1', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
  saveEInvoiceSettings(businessId, adminId, { enabled: true, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10" } as never);
  const customerId = createCustomer(businessId, adminId, {
    name: "Property Buyer", legalName: "Property Buyer LLC", trn: "100456789000003", countryCode: "AE", addressLine1: "Tower 2", city: "Ajman", countrySubdivision: "ajman",
    legalRegistrationIdentifier: "AJ-445566", legalRegistrationType: "TL", legalRegistrationAuthority: "Ajman DED",
  } as never);

  const failures: string[] = [];
  for (let n = 1; n <= COUNT; n++) {
    const size = random() < 0.6 ? 1 + Math.floor(random() * 5) : 6 + Math.floor(random() * 40);
    const categories = random() < 0.5 ? ["standard"] : ["standard", "zero_rated", "exempt", "out_of_scope"].filter(() => random() < 0.6);
    const usable = categories.length ? categories : ["exempt"];
    const amountsIncludeTax = random() < 0.3;
    const lines = Array.from({ length: size }, (_, index) => {
      const discountType = random() < 0.3 ? pick(["percentage", "fixed"] as const) : "none";
      return {
        description: `Line ${index + 1}`,
        quantity: random() < 0.4 ? (random() * 50 + 0.0001).toFixed(4) : String(1 + Math.floor(random() * 20)),
        unitPrice: Math.max(0.01, random() < 0.3 ? random() * 10 : random() * 2500).toFixed(2),
        discountType,
        discountValue: discountType === "percentage" ? (random() * 30).toFixed(2) : discountType === "fixed" ? (random() * 2).toFixed(2) : "0",
        salesAccountId: salesAccount,
        taxCodeId: codes[pick(usable)],
      };
    });
    const invoiceId = createInvoice(businessId, adminId, {
      customerId, invoiceDate: "2026-11-20", dueDate: "2026-12-20", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax, lines,
    } as never, "post");
    const checks: [string, string][] = [["invoice", invoiceId]];
    if (random() < 0.4) {
      const noteId = saveCreditNote(businessId, adminId, {
        customerId, sourceInvoiceId: invoiceId, date: "2026-11-21", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax,
        einvoiceReasonCode: pick(["DL8.61.1.A", "DL8.61.1.B", "DL8.61.1.C", "DL8.61.1.D", "DL8.61.1.E"]),
        lines: lines.slice(0, Math.max(1, Math.floor(lines.length / 2))).map((line) => ({ ...line, quantity: line.quantity })),
      } as never, "post");
      checks.push(["credit note", noteId]);
    }
    for (const [kind, id] of checks) {
      const row = getEInvoiceDocumentBySource(sqlite, kind === "invoice" ? "sales_invoice" : "sales_credit_note", id)!;
      if (row.status !== "Ready") {
        failures.push(`#${n} ${kind}: ${row.status} ${JSON.stringify(parseValidation(row.validation_json).readiness.filter((i) => i.severity === "error"))}`);
        continue;
      }
      const fatal = validatePintAe104(row.xml_payload!).issues.filter((issue) => issue.flag === "fatal");
      if (fatal.length) failures.push(`#${n} ${kind} (${size} lines, inclusive=${amountsIncludeTax}): ${fatal.slice(0, 3).map((i) => i.ruleId).join(", ")}`);
    }
  }
  assert.deepEqual(failures, []);
});
