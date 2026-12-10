import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-pdf-custom-")),
  BETTER_AUTH_SECRET: "pdf-customization-secret-key",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { renderDocumentPdf } = await import("../../src/modules/document-templates/template-registry");
const { saveTemplateSettings, getTemplateSettings } = await import("../../src/modules/document-templates/template-service");
const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");

test("PDF Customization & Letterhead Studio Suite", async (t) => {
  const seed = await seedDemoData();
  const businessId = seed.business.id;
  const userId = seed.admin.id;
  const { sqlite } = getBusinessDb(businessId, userId);

  const incomeAccount = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string };
  const standardVat = sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' LIMIT 1").get() as { id: string };

  const customerId = createCustomer(businessId, userId, {
    name: "Emirates Corporate Holdings PJSC",
    email: "finance@emiratescorp.example",
  });

  const invoiceId = createInvoice(
    businessId,
    userId,
    {
      customerId,
      invoiceDate: "2026-10-18",
      dueDate: "2026-11-17",
      currencyCode: "AED",
      lines: [
        {
          description: "Enterprise Architecture Consulting",
          quantity: "20",
          unitPrice: "450",
          salesAccountId: incomeAccount.id,
          taxCodeId: standardVat.id,
        },
      ],
    },
    "post",
  );

  await t.test("1. Pre-printed Letterhead Mode with Top & Bottom Margin Offsets", async () => {
    // Configure template settings for Pre-printed Stationery
    saveTemplateSettings(businessId, userId, "sales-invoice", {
      templateType: "modern",
      letterheadMode: "preprinted",
      hideDigitalHeader: true,
      hideDigitalFooter: true,
      marginTop: 125, // 125pt (~44mm offset for pre-printed letterhead)
      marginBottom: 85,
      marginLeft: 40,
      marginRight: 40,
      customDocumentTitle: "COMMERCIAL TAX INVOICE",
      customPartyLabel: "BILL TO CLIENT",
      customDescriptionLabel: "Scope of Services",
      customQuantityLabel: "Billed Hours",
      customUnitPriceLabel: "Hourly Rate",
      customAmountLabel: "Line Amount",
      customTotalLabel: "Total Amount Payable",
    });

    const settings = getTemplateSettings(businessId, userId, "sales-invoice");
    assert.equal(settings.letterheadMode, "preprinted");
    assert.equal(settings.hideDigitalHeader, true);
    assert.equal(settings.marginTop, 125);
    assert.equal(settings.customDocumentTitle, "COMMERCIAL TAX INVOICE");
    assert.equal(settings.customQuantityLabel, "Billed Hours");

    // Generate PDF with preprinted stationery settings
    const result = await generateDocumentPdf(
      businessId,
      userId,
      "Apex Group LLC",
      "AED",
      "sales-invoice",
      invoiceId,
    );

    assert.ok(result.pdf.byteLength > 1000, "PDF buffer must be valid size");
    assert.equal(result.pdf.subarray(0, 4).toString(), "%PDF", "Must be a valid PDF format");
  });

  await t.test("2. Full-Page Background Letterhead Artwork Mode", async () => {
    // 1x1 transparent PNG data URL for test
    const dummyA4Background = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    saveTemplateSettings(businessId, userId, "sales-invoice", {
      templateType: "classic",
      letterheadMode: "background",
      letterheadBackgroundUrl: dummyA4Background,
      marginTop: 80,
      marginBottom: 60,
      marginLeft: 45,
      marginRight: 45,
    });

    const settings = getTemplateSettings(businessId, userId, "sales-invoice");
    assert.equal(settings.letterheadMode, "background");
    assert.equal(settings.letterheadBackgroundUrl, dummyA4Background);

    const result = await generateDocumentPdf(
      businessId,
      userId,
      "Apex Group LLC",
      "AED",
      "sales-invoice",
      invoiceId,
    );

    assert.ok(result.pdf.byteLength > 1000);
    assert.equal(result.pdf.subarray(0, 4).toString(), "%PDF");
  });

  await t.test("3. Dual signatures; bank details come from the system bank account, never the template", async () => {
    const dummySignature = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
    const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
    const { sqlite } = getBusinessDb(businessId, userId);

    // Typed bank details on a template are dropped; only the switch and the note are kept.
    saveTemplateSettings(businessId, userId, "sales-invoice", {
      templateType: "minimal",
      letterheadMode: "digital",
      showPaymentInstructions: true,
      bankName: "Typed Bank",
      bankIban: "AE000000000000000000000",
      paymentInstructions: "Please reference invoice number in all wire remittances.",
      showSignatureBlock: true,
      signatureLayout: "dual",
      secondarySignatureLabel: "Prepared By: Accounts Dept",
      secondarySignatureImageUrl: dummySignature,
      signatureLabel: "Authorized Signatory: Managing Director",
      signatureImageUrl: dummySignature,
    } as never);
    const settings = getTemplateSettings(businessId, userId, "sales-invoice");
    assert.equal(settings.signatureLayout, "dual");
    assert.equal("bankIban" in settings, false);
    assert.equal(settings.paymentInstructions, "Please reference invoice number in all wire remittances.");

    // The invoice's payment bank account prints, with the business's legal name as the account holder.
    const bankId = saveBankAccount(businessId, userId, {
      name: "FAB current", bankName: "First Abu Dhabi Bank", accountNumberMasked: "1098765432100",
      iban: "AE070331234567890123456", swiftBic: "fabaaead", currencyCode: "AED",
    });
    sqlite.prepare("UPDATE sales_invoices SET payment_bank_account_id = ? WHERE id = ?").run(bankId, invoiceId);
    const view = getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId);
    assert.equal(view.data.bank?.bankName, "First Abu Dhabi Bank");
    assert.equal(view.data.bank?.iban, "AE07 0331 2345 6789 0123 456");
    assert.equal(view.data.bank?.swiftBic, "FABAAEAD");
    assert.equal(view.data.bank?.accountNumber, "1098765432100");
    assert.ok(view.data.bank?.accountName);

    // Without a payment bank account on the invoice, the default payment bank account (e-invoicing settings) prints.
    sqlite.prepare("UPDATE sales_invoices SET payment_bank_account_id = NULL WHERE id = ?").run(invoiceId);
    sqlite.prepare("INSERT INTO business_einvoice_settings (id, default_payment_bank_account_id, created_at, updated_at) VALUES ('default', ?, datetime('now'), datetime('now')) ON CONFLICT(id) DO UPDATE SET default_payment_bank_account_id = excluded.default_payment_bank_account_id").run(bankId);
    assert.equal(getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId).data.bank?.bankName, "First Abu Dhabi Bank");

    // Edge cases the owner tests with real (partial) data; each must print, never fail.
    const { printedBankDetails } = await import("../../src/modules/document-templates/bank-details");
    const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
    const bankOf = () => getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId).data.bank;
    const pdfOk = async () => {
      const made = await generateDocumentPdf(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId);
      assert.equal(made.pdf.subarray(0, 4).toString(), "%PDF");
    };
    const setDefault = (id: string | null) => sqlite.prepare("UPDATE business_einvoice_settings SET default_payment_bank_account_id = ? WHERE id = 'default'").run(id);

    // No e-invoicing default either: the bank account on the main bank ledger prints.
    setDefault(null);
    const MAIN_IBAN = "AE460260001015333439101";
    const MAIN_SHOWN = "AE46 0260 0010 1533 3439 101";
    const mainLedger = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings WHERE id = 'default'").get() as { id: string }).id;
    let mainId = (sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").get(mainLedger) as { id: string } | undefined)?.id;
    if (!mainId) {
      sqlite.prepare("UPDATE bank_accounts SET ledger_account_id = ? WHERE id = ?").run(mainLedger, bankId);
      mainId = bankId;
    }
    sqlite.prepare("UPDATE bank_accounts SET iban = ?, is_cash_account = 0, is_active = 1 WHERE id = ?").run(MAIN_IBAN, mainId);
    if (mainId !== bankId) sqlite.prepare("UPDATE bank_accounts SET iban = NULL WHERE id = ?").run(bankId);
    assert.equal(bankOf()?.iban, MAIN_SHOWN, "main bank account is the last fallback");

    // No bank name, no SWIFT, no account number: IBAN and account name still print.
    sqlite.prepare("UPDATE bank_accounts SET bank_name = NULL, swift_bic = NULL, account_number_masked = NULL WHERE id = ?").run(mainId);
    const partial = bankOf();
    assert.deepEqual(Object.entries(partial ?? {}).filter(([, value]) => value !== undefined).map(([key]) => key).sort(), ["accountName", "iban"]);
    await pdfOk();

    // The invoice's payment bank account has no IBAN: the next account with one prints.
    const noIbanId = saveBankAccount(businessId, userId, { name: "No IBAN account", bankName: "Some Bank", currencyCode: "AED" });
    sqlite.prepare("UPDATE sales_invoices SET payment_bank_account_id = ? WHERE id = ?").run(noIbanId, invoiceId);
    assert.equal(bankOf()?.iban, MAIN_SHOWN, "an account without an IBAN is skipped");

    // A cash account never prints as bank details.
    sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456', is_cash_account = 1 WHERE id = ?").run(noIbanId);
    assert.equal(bankOf()?.iban, MAIN_SHOWN, "a cash account is skipped");
    sqlite.prepare("UPDATE bank_accounts SET is_cash_account = 0, iban = NULL WHERE id = ?").run(noIbanId);

    // No bank account with an IBAN anywhere: no bank details, and the PDF still prints.
    sqlite.prepare("UPDATE bank_accounts SET iban = NULL WHERE id = ?").run(mainId);
    assert.equal(bankOf(), undefined);
    await pdfOk();

    // Only sales invoices, quotes and orders print where to pay.
    sqlite.prepare("UPDATE bank_accounts SET iban = ? WHERE id = ?").run(MAIN_IBAN, mainId);
    for (const type of ["sales-credit-note", "purchase-invoice", "purchase-order", "debit-note", "delivery-note", "goods-receipt", "customer-receipt"]) {
      assert.equal(printedBankDetails(sqlite, type, null, "X"), undefined, type);
    }
    for (const type of ["sales-invoice", "sales-quote", "sales-order"]) assert.equal(printedBankDetails(sqlite, type, null, "X")?.iban, MAIN_SHOWN, type);

    // Blocks/Designer: no bank and no note → a placeholder that never prints; a note alone prints.
    const current = getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId);
    const page = (bank: typeof current.data.bank, note: string) =>
      renderLayoutDocument({ root: { props: {} }, content: [{ type: "BankDetails", props: { id: "b" } }] }, { data: { ...current.data, bank }, variant: current.variant, settings: { ...current.settings, paymentInstructions: note } });
    assert.match(page(undefined, ""), /class="l-empty">Bank details/);
    assert.ok(page(undefined, "Quote the invoice number").includes("Quote the invoice number"));
    assert.ok(!page(undefined, "Quote the invoice number").includes("IBAN"));
    assert.ok(page(current.data.bank, "").includes(MAIN_SHOWN));

    const result = await generateDocumentPdf(businessId, userId, "Apex Group LLC", "AED", "sales-invoice", invoiceId);
    assert.ok(result.pdf.byteLength > 1000);
    assert.equal(result.pdf.subarray(0, 4).toString(), "%PDF");
  });

  await t.test("4. Direct renderDocumentPdf with Partial Override Settings", async () => {
    // Verify renderDocumentPdf cleanly handles partial override settings without throwing
    const sampleData = {
      companyName: "Test Company",
      invoiceTitle: "INVOICE",
      invoiceNumber: "INV-9999",
      invoiceDate: "2026-10-18",
      customerName: "Client Org",
      lines: [{ description: "Consulting", quantity: "1", unitPrice: "100.00", amount: "100.00" }],
      subtotal: "100.00",
      tax: "5.00",
      total: "105.00",
    };

    // Passing only custom labels and margins as a partial
    const buffer = await renderDocumentPdf(businessId, userId, "sales-invoice", sampleData, {
      customDocumentTitle: "PROFORMA INVOICE",
      customDescriptionLabel: "Service Details",
      marginTop: 65,
    });

    assert.ok(buffer.byteLength > 500);
    assert.equal(buffer.subarray(0, 4).toString(), "%PDF");
  });
});
