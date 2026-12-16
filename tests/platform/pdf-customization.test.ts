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

const { deflateSync } = await import("node:zlib");

// A solid PNG of any size, built here (no image files in the repo).
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
const png = (w: number, h: number) => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 120)]);
  return `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
};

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

  await t.test("5. Designer/Blocks data: second date labels, notes, foreign currency, reverse charge, watermarks, sample data", async () => {
    const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
    const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
    const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
    const { standardDueText } = await import("../../src/modules/document-templates/due-date");
    const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
    const { saveSalesOrder } = await import("../../src/modules/sales-orders/sales-order-service");
    const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
    const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
    const { getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
    const view = (type: string, id: string) => getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", type, id);
    const page = (v: ReturnType<typeof view>, content: unknown[], settings: Record<string, unknown> = {}) =>
      renderLayoutDocument({ content: content as never }, { data: v.data, variant: v.variant, settings: { ...v.settings, templateType: "layout", ...settings } as never });
    const details = [{ type: "DocumentDetails", props: { dueLabel: "" } }];
    const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    // Quote: "Valid until : date", never "Due date : Valid Until: date"; Standard designs keep "Valid Until: date".
    const quoteId = saveSalesQuote(businessId, userId, { customerId, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-10-18", exchangeRateSource: "Base", date: "2026-10-18", expectedDate: "2026-12-21", lines: [{ description: "Survey", quantity: "1", unitPrice: "100.00", taxCodeId: standardVat.id }] } as never, "draft");
    const quote = view("sales-quote", quoteId);
    assert.equal(quote.data.dueLabel, "Valid until");
    assert.equal(quote.data.dueDate, "21 Dec 2026");
    assert.equal(standardDueText(quote.data), "Valid Until: 21 Dec 2026");
    assert.match(plain(page(quote, details)), /Valid until : 21 Dec 2026/);
    assert.doesNotMatch(page(quote, details), /Due date/);
    // A label typed on the block wins; "Due date" (the old default) defers to the document's own label.
    assert.match(plain(page(quote, [{ type: "DocumentDetails", props: { dueLabel: "Expires" } }])), /Expires : 21 Dec 2026/);
    assert.match(plain(page(quote, [{ type: "DocumentDetails", props: { dueLabel: "Due date" } }])), /Valid until : 21 Dec 2026/);
    // A draft quote prints DRAFT; the template's own watermark text prints on a final one.
    assert.match(page(quote, []), /data-watermark[^>]*>.*DRAFT/s);

    // Sales order: delivery date.
    const orderId = saveSalesOrder(businessId, userId, { customerId, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-10-18", exchangeRateSource: "Base", date: "2026-10-18", expectedDate: "2026-11-02", lines: [{ description: "Supply", quantity: "1", unitPrice: "100.00", taxCodeId: standardVat.id }] } as never, "draft");
    const order = view("sales-order", orderId);
    assert.deepEqual([order.data.dueLabel, order.data.dueDate], ["Delivery date", "02 Nov 2026"]);
    assert.match(plain(page(order, details)), /Delivery date : 02 Nov 2026/);

    // Invoice: due date; posted, so the template's watermark text prints (no state watermark).
    const invoice = view("sales-invoice", invoiceId);
    assert.deepEqual([invoice.data.dueLabel, invoice.data.dueDate], ["Due date", "17 Nov 2026"]);
    assert.equal(standardDueText(invoice.data), "Due: 17 Nov 2026");
    assert.match(page(invoice, [], { watermarkText: "COPY" }), /data-watermark[^>]*>.*COPY/s);
    assert.doesNotMatch(page(invoice, []), /data-watermark/);

    // Credit note: the invoice it corrects and the reason.
    const invoiceNumber = getInvoice(businessId, userId, invoiceId)!.invoice.invoiceNumber;
    const saved: unknown = saveCreditNote(businessId, userId, { customerId, sourceInvoiceId: invoiceId, date: "2026-10-20", reason: "Hours over-billed", lines: [{ description: "Credit", quantity: "1", unitPrice: "450.00", salesAccountId: incomeAccount.id, taxCodeId: standardVat.id }] } as never, "post");
    const creditId = typeof saved === "string" ? saved : (saved as { id: string }).id;
    assert.ok(creditId);
    const credit = view("sales-credit-note", creditId);
    assert.equal(credit.data.dueLabel, "Invoice");
    assert.match(credit.data.dueDate ?? "", new RegExp(`^${invoiceNumber} \\(`));
    assert.match(plain(page(credit, [...details, { type: "Subject", props: {} }])), new RegExp(`Invoice : ${invoiceNumber}.*Reason: Hours over-billed`));

    // Notes block: the document's notes, escaped; nothing printed when there are none.
    sqlite.prepare("UPDATE sales_invoices SET notes = ? WHERE id = ?").run("Deliver to <gate 3>", invoiceId);
    const withNotes = view("sales-invoice", invoiceId);
    if (withNotes.data.notes) {
      assert.match(page(withNotes, [{ type: "Notes", props: {} }]), /Notes<\/div><div>Deliver to &lt;gate 3&gt;/);
      assert.doesNotMatch(page(withNotes, [{ type: "Notes", props: { title: "" } }]), /class="l-heading"/);
    }
    assert.match(page(quote, [{ type: "Notes", props: {} }]), /class="l-empty">Notes/);

    // Foreign currency: rate and AED totals under the totals (switchable), also when totals sit in the table.
    saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2026-10-18", rateToBase: "3.672500", source: "CBUAE", sourceReference: "pdf test" });
    const usdInvoiceId = createInvoice(businessId, userId, { customerId, invoiceDate: "2026-10-18", dueDate: "2026-11-17", currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2026-10-18", exchangeRateSource: "CBUAE", lines: [{ description: "Consulting", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount.id, taxCodeId: standardVat.id }] } as never, "post");
    const usd = view("sales-invoice", usdInvoiceId);
    assert.match(usd.data.foreignDetail ?? "", /Rate: 1 USD = 3\.6725.*Base VAT/);
    assert.ok(page(usd, [{ type: "Totals", props: {} }]).includes("l-total-note"));
    assert.ok(page(usd, [{ type: "Totals", props: { inTable: true } }]).includes("Base VAT"));
    assert.ok(!page(usd, [{ type: "Totals", props: { showForeign: false } }]).includes("Base VAT"));

    // Reverse charge: tax codes refuse it on sales today, so this simulates an old code left on a line.
    const now = new Date().toISOString();
    sqlite.prepare(`INSERT OR IGNORE INTO tax_codes (id, name, rate_basis_points, direction, vat_category, is_recoverable, is_active, created_at, updated_at) VALUES ('tax-pdf-rc', 'RC', 0, 'both', 'reverse_charge', 0, 1, ?, ?)`).run(now, now);
    sqlite.prepare("UPDATE sales_invoice_lines SET tax_code_id = 'tax-pdf-rc' WHERE invoice_id = ?").run(usdInvoiceId);
    const rc = view("sales-invoice", usdInvoiceId);
    assert.match(rc.data.reverseChargeNote ?? "", /recipient is required to account for the VAT.*Article 48/);
    assert.ok(page(rc, [{ type: "Totals", props: {} }]).includes("Article 48"));
    assert.ok(!page(rc, [{ type: "Totals", props: { showReverseCharge: false } }]).includes("Article 48"));
    assert.equal(invoice.data.reverseChargeNote, undefined, "a standard-rated invoice has no reverse-charge statement");

    // Line columns: the block's own switches (print fields) decide; the template's flat column ticks (receipts' Standard layout) do not. A project column shows line projects.
    const lineData = { ...invoice, data: { ...invoice.data, lines: [{ description: "A", quantity: "1", unitPrice: "1", amount: "1", tax: "VAT 5%", discount: "5%", project: "Fit-out" }] } };
    const head = (props: Record<string, unknown>, settings: Record<string, unknown> = {}) => [...page(lineData, [{ type: "LineItems", props }], settings).matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    assert.ok(head({}).includes("Tax") && head({}).includes("Discount") && !head({}).includes("Project"));
    assert.ok(head({}, { showTaxColumn: false, showDiscountColumn: false }).includes("Tax"));
    assert.ok(head({ showTax: true, showDiscount: true }, { showTaxColumn: false, showDiscountColumn: false }).includes("Tax"));
    assert.ok(!head({ showTax: false, showDiscount: false }).includes("Discount"));
    assert.ok(head({ showProject: true }).includes("Project"));

    // Signature without the company image (a customer's line); company details switched one by one.
    const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    assert.ok(page(invoice, [{ type: "Signature", props: {} }], { signatureImageUrl: pixel }).includes(pixel));
    assert.ok(!page(invoice, [{ type: "Signature", props: { showImage: false } }], { signatureImageUrl: pixel }).includes(pixel));
    const company = { ...invoice, data: { ...invoice.data, companyPhone: "+971 4 000 0000", companyEmail: "a@b.example", companyWebsite: "b.example" } };
    const cd = (props: Record<string, unknown>) => plain(page(company, [{ type: "CompanyDetails", props }]));
    assert.match(cd({ showContact: true }), /\+971 4 000 0000 · a@b\.example · b\.example/);
    assert.doesNotMatch(cd({ showContact: true, showEmail: false, showWebsite: false }), /a@b|b\.example/);
    assert.match(cd({ showContact: false, showWebsite: true, tagline: "Quality <first>" }), /Quality &lt;first&gt;.*b\.example/);
    assert.doesNotMatch(cd({ showContact: false, showWebsite: true }), /\+971/);

    // Sample data follows the document type and never invents the company's contact details.
    const bare = { tradingName: "Bare Co", legalName: "Bare Co LLC", addressLine1: "", addressLine2: "", city: "", stateOrEmirate: "", country: "", taxId: "", logoUrl: "", email: "", phone: "", website: "" } as never;
    const sample = (type: string) => getSampleData(type, "Bare", bare);
    for (const type of ["sales-invoice", "sales-quote", "sales-credit-note", "delivery-note"]) {
      const data = sample(type);
      assert.equal(data.companyEmail, undefined, type);
      assert.equal(data.companyPhone, undefined, type);
      assert.equal(data.sellerTrn, undefined, type);
      assert.equal(data.companyAddress, undefined, type);
    }
    assert.equal(sample("sales-invoice").invoiceTitle, "INVOICE");
    assert.equal(sample("sales-invoice").companyName, "Bare Co LLC", "tax documents use the legal name");
    assert.equal(sample("sales-quote").companyName, "Bare Co");
    assert.deepEqual([sample("sales-quote").dueLabel, sample("sales-order").dueLabel, sample("sales-credit-note").dueLabel, sample("delivery-note").dueLabel], ["Valid until", "Delivery date", "Invoice", "Location"]);
    assert.equal(sample("sales-credit-note").subjectLabel, "Reason");
    assert.equal(sample("delivery-note").totalInWords, undefined);
    assert.equal(getSampleData("sales-invoice", "X", { ...(bare as object), taxId: "100000000000003" } as never).invoiceTitle, "TAX INVOICE");
  });

  await t.test("6. Designer/Blocks pages print their letterhead, page numbers and fonts", async () => {
    const { renderLayoutDocument, pageFrame, placeLastPageFooter, printedPageHeightPt } = await import("../../src/modules/document-templates/layout/layout-html");
    const { renderHtmlPage, pdfPageCount, embedPdfFonts } = await import("../../src/modules/document-templates/html-templates/render");
    const { imageSize } = await import("../../src/modules/document-templates/layout/image-size");
    const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");

    const header = png(1600, 200);
    const footer = png(1600, 120);

    // Image sizes from the file header: PNG, GIF, WebP, JPEG, SVG; anything unreadable is null.
    assert.deepEqual(imageSize(header), { width: 1600, height: 200 });
    assert.deepEqual(imageSize("data:image/gif;base64,R0lGODlhCgAFAIAAAP///wAAACH5BAEAAAAALAAAAAAKAAUAAAIGhI+py+0FADs="), { width: 10, height: 5 });
    const webp = Buffer.alloc(30); webp.write("RIFF", 0); webp.write("WEBP", 8); webp.write("VP8X", 12); webp.writeUIntLE(299, 24, 3); webp.writeUIntLE(99, 27, 3);
    assert.deepEqual(imageSize(`data:image/webp;base64,${webp.toString("base64")}`), { width: 300, height: 100 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x32, 0x00, 0x64, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    assert.deepEqual(imageSize(`data:image/jpeg;base64,${jpeg.toString("base64")}`), { width: 100, height: 50 });
    assert.deepEqual(imageSize(`data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"></svg>').toString("base64")}`), { width: 400, height: 100 });
    for (const bad of ["data:image/png;base64,AAAAAAAAAAAA", "data:image/jpeg;base64,/9j/AAAA", "data:image/png;base64,!!", "https://x.example/a.png", "", null, 42]) {
      assert.equal(imageSize(bad), null, String(bad));
    }

    // "None" with images still stored prints no images (older Standard / Designer templates are converted to "images" on reading).
    assert.equal(pageFrame({ ...defaultSettings, letterheadMode: "digital", headerImageUrl: header }).header, null);
    assert.equal(pageFrame({ ...defaultSettings, letterheadMode: "images", headerImageUrl: "data:image/png;base64,AAAA" }).header, null, "a corrupt image is skipped");
    // Margins and images never squeeze the page below room for the document.
    const tight = pageFrame({ ...defaultSettings, letterheadMode: "images", headerImageUrl: png(10, 1000), footerImageUrl: png(10, 1000), marginTop: 300, marginBottom: 300, showPageNumbers: true });
    assert.ok(841.89 - 16 - (tight.top + tight.bottom + tight.header!.heightPt + tight.footer!.heightPt) >= 143.9);

    const line = (i: number) => ({ description: `Line ${i} with a description long enough to wrap in the column`, quantity: "1", unitPrice: "AED 100.00", amount: "AED 100.00" });
    const variant = { title: "INVOICE", partyLabel: "BILL TO", showDueDate: true, showBuyerTrn: true, totalLabel: "Total", showTax: true, showBank: true };
    const content = [{ type: "Text", props: { text: "Start" } }, { type: "LineItems", props: {} }, { type: "Totals", props: {} }, { type: "Text", props: { text: "End" } }];
    const build = (lines: number, settings: Record<string, unknown>) => renderLayoutDocument({ content } as never, {
      data: { companyName: "Frame Co", invoiceTitle: "INVOICE", invoiceNumber: "F-1", invoiceDate: "1 Dec 2026", customerName: "C", lines: Array.from({ length: lines }, (_, i) => line(i + 1)), subtotal: "1", tax: "0", total: "1" },
      variant, settings: { ...defaultSettings, templateType: "layout", ...settings } as never,
    });

    const modes: Record<string, Record<string, unknown>> = {
      digital: { letterheadMode: "digital" },
      images: { letterheadMode: "images", headerImageUrl: header, footerImageUrl: footer },
      headerOnly: { letterheadMode: "images", headerImageUrl: header },
      background: { letterheadMode: "background", letterheadBackgroundUrl: png(124, 175) },
      preprinted: { letterheadMode: "preprinted", headerImageUrl: header, marginTop: 160 },
    };
    const pagesSeen = new Set<number>();
    for (const [name, mode] of Object.entries(modes)) {
      for (const imagesRepeat of ["every-page", "first-last"]) {
        for (const lines of [3, 24, 45]) {
          const settings = { ...mode, imagesRepeat, showPageNumbers: lines !== 24 };
          const html = build(lines, settings);
          const pdf = await renderHtmlPage(html);
          const pages = pdfPageCount(pdf);
          pagesSeen.add(pages);
          const label = `${name} ${imagesRepeat} ${lines} lines`;
          assert.equal(pdf.subarray(0, 4).toString(), "%PDF", label);
          if (lines === 3) assert.equal(pages, 1, label);
          // What each mode draws.
          const imgs = (html.match(/<img /g) ?? []).length;
          assert.equal(imgs, name === "images" ? 2 : name === "headerOnly" ? 1 : 0, label);
          assert.equal(html.includes("@page{size:A4;margin:"), true, label);
          assert.equal(/@page\{[^}]*background:url/.test(html), name === "background", label);
          assert.equal(html.includes("counter(pages)"), lines !== 24, label);
          assert.equal(html.includes(`class="l-fixed-head"`), name !== "digital" && name !== "background" && name !== "preprinted" && imagesRepeat === "every-page", label);
          if (name === "images" && imagesRepeat === "first-last") {
            // The footer goes on the last page: placed from the first print's page count, at the page bottom.
            const placed = placeLastPageFooter(html, pages, printedPageHeightPt(html));
            const top = Number(/top:([\d.]+)pt">/.exec(placed)?.[1]);
            assert.ok(Math.abs(top - (pages * printedPageHeightPt(html) - 44.65 - 0.5)) < 0.02, `${label}: ${top}`);
          }
        }
      }
    }
    assert.ok(pagesSeen.has(1) && pagesSeen.has(2) && pagesSeen.has(3), `1, 2 and 3 page documents printed (${[...pagesSeen]})`);

    // Fonts: the chosen family's regular and bold are embedded in the PDF (no fallback font).
    for (const [fontName, pdfName] of [["Inter", "Inter"], ["Roboto", "Roboto"], ["Open Sans", "OpenSans"], ["Lato", "Lato"]]) {
      const html = build(3, { fontName, showPageNumbers: true });
      assert.ok(html.includes(`url("/fonts/pdf/`), "the browser loads the fonts from /fonts/pdf/");
      assert.ok(!embedPdfFonts(html).includes("/fonts/pdf/"), "the PDF gets them inline");
      const text = (await renderHtmlPage(html)).toString("latin1");
      assert.ok(text.includes(`+${pdfName}-Regular`) && text.includes(`+${pdfName}-Bold`), fontName);
      assert.ok(!/DejaVu|Liberation/.test(text), `${fontName}: no fallback font`);
    }

    // Margins 0 and maximum print; a corrupt image prints the page without it.
    for (const margins of [{ marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 }, { marginTop: 300, marginBottom: 300, marginLeft: 150, marginRight: 150 }]) {
      const pdf = await renderHtmlPage(build(10, { ...modes.images, ...margins, showPageNumbers: true }));
      assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
    }
    const corrupt = build(3, { letterheadMode: "images", headerImageUrl: "data:image/png;base64,AAAAAAAA", footerImageUrl: "data:image/jpeg;base64,/9j/AA==" });
    assert.ok(!corrupt.includes("<img "));
    assert.equal(pdfPageCount(await renderHtmlPage(corrupt)), 1);

    // On screen: one sheet with the header at the top, the footer at the bottom, the background repeating.
    const screen = renderLayoutDocument({ content } as never, { data: { companyName: "S", invoiceTitle: "I", invoiceNumber: "1", invoiceDate: "1", customerName: "C", lines: [], subtotal: "1", tax: "0", total: "1", status: "void" }, variant, settings: { ...defaultSettings, templateType: "layout", ...modes.images } as never }, { pagePadding: true });
    assert.ok(screen.includes('class="l-sheet-head"') && screen.includes('class="l-sheet-foot"') && !screen.includes("@page"));
    assert.match(screen, /data-watermark[^>]*>.*VOID/s);
    const screenBg = renderLayoutDocument({ content } as never, { data: { companyName: "S", invoiceTitle: "I", invoiceNumber: "1", invoiceDate: "1", customerName: "C", lines: [], subtotal: "1", tax: "0", total: "1" }, variant, settings: { ...defaultSettings, templateType: "layout", ...modes.background } as never }, { pagePadding: true });
    assert.match(screenBg, /background:url\("data:image\/png;base64,[^"]+"\) center top\/100% 297mm repeat-y/);

    // Header and footer images: text keeps clear of them ("reserve"), or runs over them with the images behind ("overlap").
    const imageHeight = Math.round((595.28 * 200) / 1600 * 100) / 100; // the 1600×200 header at full width: 74.41pt
    const reserveFrame = pageFrame({ ...defaultSettings, ...modes.images, imagesSpace: "reserve" } as never);
    const overlapFrame = pageFrame({ ...defaultSettings, ...modes.images, imagesSpace: "overlap" } as never);
    assert.deepEqual([reserveFrame.overlap, reserveFrame.headerSpace, reserveFrame.footerSpace], [false, imageHeight, 44.65]);
    assert.deepEqual([overlapFrame.overlap, overlapFrame.headerSpace, overlapFrame.footerSpace], [true, 0, 0]);
    assert.equal(overlapFrame.header?.heightPt, imageHeight, "the image keeps its size behind the text");
    // Overlap never squeezes the margins for the images.
    const tallOverlap = pageFrame({ ...defaultSettings, letterheadMode: "images", headerImageUrl: png(10, 1000), footerImageUrl: png(10, 1000), marginTop: 60, marginBottom: 60, imagesSpace: "overlap" } as never);
    assert.deepEqual([tallOverlap.top, tallOverlap.bottom], [60, 60]);

    const pdfText = async (html: string) => {
      const { existsSync, writeFileSync } = await import("node:fs");
      const { execFileSync } = await import("node:child_process");
      if (!existsSync("/usr/bin/pdftotext")) return null;
      const file = path.join(process.env.ERP_DATA_DIR!, `space-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
      writeFileSync(file, await renderHtmlPage(html));
      return execFileSync("pdftotext", ["-bbox", file, "-"]).toString();
    };
    /** Where "Start" (the first block) sits on page 1, in points from the top. */
    const startTop = (bbox: string) => Number(/<word xMin="[\d.]+" yMin="([\d.]+)"[^>]*>Start<\/word>/.exec(bbox)?.[1]);
    for (const imagesRepeat of ["every-page", "first-last"] as const) {
      for (const imagesSpace of ["reserve", "overlap"] as const) {
        const label = `${imagesRepeat} ${imagesSpace}`;
        const settings = { ...modes.images, imagesRepeat, imagesSpace };
        const html = build(30, settings);
        const padTop = Number(/\.l-frame\{position:relative;z-index:1;padding:([\d.]+)pt/.exec(html)?.[1]);
        const padBottom = Number(/\.l-frame\{[^}]*padding:[\d.]+pt [\d.]+pt ([\d.]+)pt/.exec(html)?.[1]);
        if (imagesRepeat === "every-page") {
          assert.equal(padTop, imagesSpace === "reserve" ? 40 + imageHeight : 40, `${label}: room kept at the top of every page`);
          assert.equal(padBottom, imagesSpace === "reserve" ? Math.round((40 + 44.65) * 100) / 100 : 40, `${label}: room kept at the bottom of every page`);
          assert.ok(html.includes('class="l-fixed-head"') && html.includes('class="l-fixed-foot"'), label);
        } else {
          assert.equal(padTop, 40, label);
          assert.equal(html.includes('class="l-first-head"'), imagesSpace === "reserve", `${label}: page 1's header takes room in the flow`);
          assert.equal(html.includes('class="l-first-head-behind"'), imagesSpace === "overlap", `${label}: page 1's header sits behind the text`);
          assert.ok(html.includes(`.l-last-spacer{height:${imagesSpace === "reserve" ? 44.65 : 0}pt}`), `${label}: room before the last-page footer`);
          assert.equal(/\.l-last-foot\{[^}]*z-index:-1/.test(html), imagesSpace === "overlap", `${label}: the last-page footer behind the text`);
        }
        const pdf = await renderHtmlPage(html);
        assert.equal(pdf.subarray(0, 4).toString(), "%PDF", label);
        assert.ok(pdfPageCount(pdf) >= 2, `${label}: 30 lines run onto a second page`);
        const bbox = await pdfText(html);
        if (bbox) {
          const top = startTop(bbox);
          if (imagesSpace === "reserve") assert.ok(top >= 40 + imageHeight - 1, `${label}: text starts under the header image (${top})`);
          else assert.ok(top >= 39 && top < 40 + imageHeight - 10, `${label}: text starts at the top margin, over the image (${top})`);
        }

        // On screen (the paper view): the same choice.
        const sheet = renderLayoutDocument({ content } as never, { data: { companyName: "S", invoiceTitle: "I", invoiceNumber: "1", invoiceDate: "1", customerName: "C", lines: [], subtotal: "1", tax: "0", total: "1" }, variant, settings: { ...defaultSettings, templateType: "layout", ...settings } as never }, { pagePadding: true });
        assert.equal(/\.l-sheet-head\{height:[\d.]+pt;position:absolute/.test(sheet), imagesSpace === "overlap", `${label}: screen header behind the text`);
        assert.ok(sheet.includes(`padding:40pt 40pt ${imagesSpace === "reserve" ? Math.round((40 + 44.65) * 100) / 100 : 40}pt 40pt`), `${label}: screen room at the bottom`);
      }
    }

    // The editors' sheet (Simple canvas and Advanced) follows the same choice and watermark as print.
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { PageSheet } = await import("../../src/modules/document-templates/layout/page-sheet");
    const sheetHtml = (settings: Record<string, unknown>, data?: { status?: string; trial?: boolean }) =>
      renderToStaticMarkup(createElement(PageSheet, { settings: { ...defaultSettings, templateType: "layout", ...settings } as never, data, children: createElement("p", null, "Body") }));
    const overlapSheet = sheetHtml({ ...modes.images, imagesSpace: "overlap" });
    const reserveSheet = sheetHtml({ ...modes.images, imagesSpace: "reserve" });
    assert.match(overlapSheet, new RegExp(`height:${imageHeight}pt;position:absolute`), "editor: header image behind the text");
    assert.doesNotMatch(reserveSheet, new RegExp(`height:${imageHeight}pt;position:absolute`), "editor: header image takes room");
    assert.match(reserveSheet, /padding:40pt 40pt 84.65pt 40pt/);
    assert.match(overlapSheet, /padding:40pt 40pt 40pt 40pt/);
    // Watermark: the document's state, else the template's text, in the template font at weight 700.
    assert.match(sheetHtml({ watermarkText: "COPY", fontName: "Lato" }, { status: "draft" }), /font:700 88px\/1.1 [^"]*Lato[^>]*>DRAFT</);
    assert.match(sheetHtml({ watermarkText: "COPY" }, { status: "posted" }), />COPY</);
    assert.match(sheetHtml({}, { status: "posted", trial: true }), />TRIAL</);
    assert.doesNotMatch(sheetHtml({}, { status: "posted" }), /88px/);
  });

  await t.test("7. Receipts, payments, payslips and statements print what the template's page shows", async () => {
    const templates = await import("../../src/modules/document-templates/template-service");
    const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
    const { standardLookFromPage, partProps } = await import("../../src/modules/document-templates/layout/parts");
    const view = await import("../../src/modules/document-templates/layout/parts-view");
    const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
    const { existsSync, writeFileSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const receipt = sqlite.prepare("SELECT id FROM receipts WHERE document_status = 'posted' LIMIT 1").get() as { id: string };
    assert.ok(receipt, "the demo data has a posted receipt");
    const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    const id = templates.createDocumentTemplate(businessId, userId, { name: "Receipts follow the page", preset: "modern" });
    const page = templates.getDocumentTemplate(businessId, userId, id)!.settings;
    type PageItem = { type: string; props: Record<string, unknown> };
    const stored = page.layout as unknown as { root: unknown; content: PageItem[] };
    const headerId = String(stored.content.find((item) => item.type === "HeaderPart")!.props.id);
    // Your details in the header (a block in its zones) changed, as the Header panel does.
    const withHeader = (company: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      templates.saveDocumentTemplateSettings(businessId, userId, id, {
        ...page,
        ...extra,
        layout: { ...stored, content: view.patchTargets(stored.content as never, headerId, "CompanyDetails", company) },
      });
    };
    templates.setTemplateDefault(businessId, userId, "*", id);
    templates.setTemplateDefault(businessId, userId, "sales-invoice", null);
    const receiptSettings = () => templates.getDocumentTemplateSettings(businessId, userId, "sales-receipt", receipt.id);
    const receiptText = async () => {
      const { pdf } = await generateDocumentPdf(businessId, userId, "Apex Group LLC", "AED", "sales-receipt", receipt.id);
      assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
      if (!existsSync("/usr/bin/pdftotext")) return { pdf, text: null };
      const file = path.join(process.env.ERP_DATA_DIR!, `receipt-${Date.now()}.pdf`);
      writeFileSync(file, pdf);
      return { pdf, text: execFileSync("pdftotext", ["-layout", file, "-"]).toString() };
    };
    const trn = getDocumentViewData(businessId, userId, "Apex Group LLC", "AED", "sales-receipt", receipt.id).data.sellerTrn;
    assert.ok(trn, "the demo business has a TRN");

    withHeader({ showTrn: true });
    assert.equal(receiptSettings().templateType, "modern");
    assert.equal(receiptSettings().showCompanyTrn, true);
    const shown = await receiptText();
    if (shown.text) assert.ok(shown.text.includes(trn), "the receipt prints the TRN");
    // TRN switched off in the Header part: gone from the receipt.
    withHeader({ showTrn: false });
    assert.equal(receiptSettings().showCompanyTrn, false);
    const hidden = await receiptText();
    if (hidden.text) assert.ok(!hidden.text.includes(trn), "the receipt no longer prints the TRN");

    // A background-mode template that still holds an old header image: only the background prints.
    const images = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Subtype\s*\/Image/g) ?? []).length;
    // Three different images (the PDF stores each distinct image once).
    const [backdrop, top, bottom] = [png(60, 80), png(300, 40), png(300, 30)];
    withHeader({}, { letterheadMode: "background", letterheadBackgroundUrl: backdrop, headerImageUrl: top, footerImageUrl: bottom });
    assert.deepEqual([receiptSettings().letterheadBackgroundUrl, receiptSettings().headerImageUrl, receiptSettings().footerImageUrl], [backdrop, null, null]);
    const background = await receiptText();
    withHeader({}, { letterheadMode: "images", letterheadBackgroundUrl: backdrop, headerImageUrl: top, footerImageUrl: bottom });
    assert.deepEqual([receiptSettings().letterheadBackgroundUrl, receiptSettings().headerImageUrl, receiptSettings().footerImageUrl], [null, top, bottom]);
    const headerFooter = await receiptText();
    // The background alone, against the header and footer: one image fewer (the logo, if any, prints in both).
    assert.equal(images(headerFooter.pdf) - images(background.pdf), 1, `background ${images(background.pdf)}, header and footer ${images(headerFooter.pdf)}`);

    // The mapping, part by part (payslips and statements read the same), set as the Simple panels set them.
    const layoutOf = (overrides: Record<string, Record<string, unknown>>) => {
      let content = stored.content as never as PageItem[];
      const idOf = (type: string) => String(content.find((item) => item.type === type)!.props.id);
      const h = overrides.HeaderPart ?? {};
      if (h.hidden) content = content.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
      if (h.logoPosition) content = view.moveElement(content as never, "logo", h.logoPosition as never) as PageItem[];
      if (h.logoSize) content = view.patchTargets(content as never, idOf("HeaderPart"), "Logo", { size: h.logoSize }) as PageItem[];
      if ("showAddress" in h || "tagline" in h) content = view.patchTargets(content as never, idOf("HeaderPart"), "CompanyDetails", { ...("showAddress" in h ? { showAddress: h.showAddress } : {}), ...("tagline" in h ? { tagline: h.tagline } : {}) }) as PageItem[];
      const p = overrides.PartiesPart ?? {};
      if ("showTrn" in p) content = view.patchTargets(content as never, idOf("PartiesPart"), "Party", { showTrn: p.showTrn }) as PageItem[];
      if ("showCustomFields" in p) content = view.setBlockShown(content as never, idOf("PartiesPart"), "CustomFields", p.showCustomFields === true) as PageItem[];
      const f = overrides.FooterPart ?? {};
      if (f.hidden) content = content.map((item) => (item.type === "FooterPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
      if (f.arrangement) content = view.applyFooterArrangement(content as never, f.arrangement as never) as PageItem[];
      if ("text" in f) content = view.setFooterText(content as never, idOf("FooterPart"), { text: f.text }) as PageItem[];
      if ("signatureLabel" in f || "showSignatureImage" in f) content = view.patchTargets(content as never, idOf("FooterPart"), "Signature", { label: f.signatureLabel, showImage: f.showSignatureImage }) as PageItem[];
      if ("customerLabel" in f) content = view.patchTargets(content as never, idOf("FooterPart"), "Signature:customer", { label: f.customerLabel }) as PageItem[];
      // Option parts: their props are their options.
      content = content.map((item) => (["LinesPart", "BankPart", "NotesPart"].includes(item.type) ? { ...item, props: { ...item.props, ...(overrides[item.type] ?? {}) } } : item));
      return { root: { props: { model: 2 } }, content };
    };
    assert.equal(partProps("BankPart", { color: "#123456" }).color, "#123456", "the bank heading has its own colour");
    const look = standardLookFromPage({
      ...defaultSettings,
      templateType: "layout",
      letterheadMode: "preprinted",
      headerImageUrl: pixel,
      showPageNumbers: undefined,
      signatureImageUrl: pixel,
      layout: layoutOf({
        HeaderPart: { logoPosition: "right", logoSize: "xlarge", showAddress: false, tagline: "Since 1999" },
        PartiesPart: { showTrn: false, showCustomFields: false },
        LinesPart: { showTax: false, showDiscount: false, showProject: true },
        BankPart: { hidden: false },
        NotesPart: { hidden: true },
        FooterPart: { arrangement: "two-signatures", text: "With thanks", signatureLabel: "Manager", customerLabel: "Received by", showSignatureImage: false },
      }) as never,
    });
    assert.deepEqual(
      [look.templateType, look.logoPosition, look.logoSize, look.showCompanyAddress, look.showCompanyTrn, look.headerText, look.showCustomerTrn, look.showCustomFields, look.showTaxColumn, look.showDiscountColumn, look.showProjectColumn, look.showPaymentInstructions, look.showNotes, look.showPaymentTerms],
      ["modern", "right", "large", false, true, "Since 1999", false, false, false, false, true, true, false, true],
    );
    assert.deepEqual([look.footerText, look.showSignatureBlock, look.signatureLayout, look.signatureLabel, look.secondarySignatureLabel, look.secondarySignatureImageUrl, look.signatureImageUrl], ["With thanks", true, "dual", "Manager", "Received by", null, null]);
    assert.deepEqual([look.hideDigitalHeader, look.hideDigitalFooter, look.headerImageUrl, look.showPageNumbers], [true, true, null, false], "pre-printed paper: nothing drawn, no stale image, page numbers explicit");
    const hiddenParts = standardLookFromPage({ ...defaultSettings, templateType: "layout", showPageNumbers: true, layout: layoutOf({ HeaderPart: { hidden: true }, FooterPart: { hidden: true } }) as never });
    assert.deepEqual([hiddenParts.hideDigitalHeader, hiddenParts.hideDigitalFooter, hiddenParts.showSignatureBlock, hiddenParts.footerText, hiddenParts.showPageNumbers], [true, true, false, "", true]);
    const customHtml = { ...defaultSettings, templateType: "custom-html" as const, customHtml: "<p>x</p>" };
    assert.equal(standardLookFromPage(customHtml), customHtml, "custom HTML is left as it is");
    assert.equal(templates.getTemplateSettings(businessId, userId, "payslip").templateType, "modern");

    templates.setTemplateDefault(businessId, userId, "*", templates.BUILTIN_TEMPLATE_ID);
    templates.deleteDocumentTemplate(businessId, userId, id);
  });
});
