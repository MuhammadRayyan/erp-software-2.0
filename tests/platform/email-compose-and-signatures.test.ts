import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getSystemDb } from "../../src/core/db/system";
import { users } from "../../src/core/db/system-schema";
import { createBusiness } from "../../src/core/businesses/business-service";
import { emailHtmlToText, isEmptyEmailHtml, sanitizeEmailHtml } from "../../src/modules/email/email-html";
import { renderEmailLayout, textToEmailHtml } from "../../src/modules/email/email-layout";
import {
  getEmailSignatures,
  resolveEmailSignature,
  saveBusinessSignature,
  savePersonalSignature,
} from "../../src/modules/email/email-signature-service";
import { buildDocumentEmailContext, buildDocumentEmailDefaults, resolveTemplateType } from "../../src/modules/email/email-defaults";
import { saveEmailTemplate } from "../../src/modules/email/email-template-service";
import { sendEmail, getSentEmail } from "../../src/modules/email/email-service";

test("sanitizeEmailHtml keeps editor formatting and removes anything unsafe", () => {
  const dirty =
    '<p onclick="x()">Hi <strong>there</strong> <script>alert(1)</script><a href="javascript:alert(1)">bad</a> ' +
    '<a href="https://example.com">site</a></p><img src="data:image/png;base64,AAA"><img src="https://x.test/logo.png" onerror="y()">' +
    '<style>p{}</style><iframe src="https://evil.test"></iframe><ul><li>one</li></ul>';
  const clean = sanitizeEmailHtml(dirty);
  assert.doesNotMatch(clean, /script|onclick|onerror|javascript:|data:image|<style|<iframe/i);
  assert.match(clean, /<strong>there<\/strong>/);
  assert.match(clean, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(clean, /<img src="https:\/\/x.test\/logo.png" \/>|<img src="https:\/\/x.test\/logo.png">/);
  assert.match(clean, /<ul><li>one<\/li><\/ul>/);
  assert.equal(isEmptyEmailHtml("<p></p><p> </p>"), true);
  assert.equal(isEmptyEmailHtml('<p><img src="https://x.test/a.png"></p>'), false);
});

test("email text helpers and layout", () => {
  assert.equal(textToEmailHtml("Hello <b>Ann</b>,\n\nLine 1\nLine 2"), "<p>Hello &lt;b&gt;Ann&lt;/b&gt;,</p><p>Line 1<br>Line 2</p>");
  assert.equal(
    emailHtmlToText('<p>Hi &amp; welcome</p><ul><li>One</li></ul><p><a href="https://x.test">site</a></p>'),
    "Hi & welcome\n\n• One\nsite (https://x.test)",
  );
  const html = renderEmailLayout({
    businessName: "Acme <LLC>",
    documentLabel: "Invoice",
    documentNumber: "INV-1",
    messageHtml: "<p>Hello</p>",
    attachmentName: "INV-1.pdf",
  });
  assert.match(html, /Acme &lt;LLC&gt;/);
  assert.match(html, /<p style="margin:0 0 14px;">Hello<\/p>/);
  assert.match(html, /INV-1\.pdf is attached/);
});

test("signatures: personal wins over business, business over the default sign-off", () => {
  const userId = `sig-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Sig User", email: `${userId}@example.com`, emailVerified: true, isTenantAdmin: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const business = createBusiness({ name: "Signature Test LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);

  assert.deepEqual(resolveEmailSignature(business.id, userId, "Signature Test LLC"), {
    html: "<p>Best regards,<br>Signature Test LLC</p>",
    source: "default",
  });

  saveBusinessSignature(business.id, userId, '<p>Accounts team<script>x</script></p>');
  assert.equal(resolveEmailSignature(business.id, userId, "x").source, "business");
  assert.equal(getEmailSignatures(business.id, userId).business, "<p>Accounts team</p>");

  savePersonalSignature(business.id, userId, "<p>Sara, Finance</p>");
  assert.deepEqual(resolveEmailSignature(business.id, userId, "x"), { html: "<p>Sara, Finance</p>", source: "personal" });

  // Saving an empty personal signature removes it again.
  assert.equal(savePersonalSignature(business.id, userId, "<p></p>"), null);
  assert.equal(resolveEmailSignature(business.id, userId, "x").source, "business");

  // Compose defaults use the saved template for the document type, plus the signature.
  saveEmailTemplate(business.id, userId, "sales-credit-note", {
    subject: "Credit {{document_number}}",
    body: "Dear {{customer_name}},\n\nCredit of {{total_amount}}.",
  });
  const ctx = buildDocumentEmailContext(
    "Signature Test LLC",
    "Sales Credit Note",
    { currencyCode: "AED", documentNumber: "CN-1", documentDate: "2026-12-01", dueDate: "-", partyName: "Ann & Co", totalMinor: 10000 },
    "ann@example.com",
  );
  const defaults = buildDocumentEmailDefaults(ctx, "ann@example.com", { businessId: business.id, userId });
  assert.equal(defaults.subject, "Credit CN-1");
  assert.match(defaults.messageHtml, /^<p>Dear Ann &amp; Co,<\/p><p>Credit of /);
  assert.equal(defaults.signatureHtml, "<p>Accounts team</p>");
  assert.equal(defaults.businessName, "Signature Test LLC");

  assert.equal(resolveTemplateType("Sales Credit Note"), "sales-credit-note");
  assert.equal(resolveTemplateType("Purchase Quote"), "purchase-quote");
  assert.equal(resolveTemplateType("Debit Note"), "debit-note");
  assert.equal(resolveTemplateType("Invoice"), "sales-invoice");
});

test("sent emails record Bcc recipients", async () => {
  const userId = `bcc-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Bcc User", email: `${userId}@example.com`, emailVerified: true, isTenantAdmin: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const business = createBusiness({ name: "Bcc Test LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);
  const result = await sendEmail(business.id, userId, {
    from: { name: "Bcc Test LLC", email: "no-reply@example.com" },
    to: [{ email: "to@example.com" }],
    bcc: [{ email: "hidden@example.com" }],
    subject: "Hello",
    bodyHtml: "<p>Hello</p>",
  });
  const row = getSentEmail(business.id, userId, result.id);
  assert.equal(row?.bccAddresses, "hidden@example.com");
});

test("an old template's own sign-off is dropped because the signature follows", async () => {
  const { stripTemplateClosing } = await import("../../src/modules/email/email-defaults");
  assert.equal(stripTemplateClosing("Hello,\n\nPlease pay.\n\nBest regards,\nAcme LLC"), "Hello,\n\nPlease pay.");
  assert.equal(stripTemplateClosing("Hello,\n\nPlease pay.\n\nKind regards"), "Hello,\n\nPlease pay.");
  assert.equal(stripTemplateClosing("Hello,\n\nThank you for your business!"), "Hello,\n\nThank you for your business!");
  assert.equal(stripTemplateClosing("Hello,\r\n\r\nThanks,\r\nSara"), "Hello,");
});

test("uploaded images: limited in signatures, sent as inline (cid) attachments", async () => {
  const { extractInlineImages, EmailImageLimitError } = await import("../../src/modules/email/email-html");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const limits = { maxImages: 2, maxBytes: 1024 };

  // Without permission, embedded images are removed; with it they are kept.
  assert.doesNotMatch(sanitizeEmailHtml(`<p><img src="${png}"></p>`), /data:image/);
  assert.match(sanitizeEmailHtml(`<p><img src="${png}"></p>`, { embeddedImages: limits }), /data:image\/png/);
  // Non-image data is never kept.
  assert.doesNotMatch(
    sanitizeEmailHtml('<img src="data:text/html;base64,PHNjcmlwdD4=">', { embeddedImages: limits }),
    /data:text/,
  );
  assert.throws(() => sanitizeEmailHtml(`<img src="${png}"><img src="${png}"><img src="${png}">`, { embeddedImages: limits }), EmailImageLimitError);
  const big = `data:image/png;base64,${"A".repeat(4000)}`;
  assert.throws(() => sanitizeEmailHtml(`<img src="${big}">`, { embeddedImages: limits }), EmailImageLimitError);

  const { html, attachments } = extractInlineImages(`<p><img src="${png}"> and again <img src="${png}"></p>`);
  assert.equal(attachments.length, 1, "the same image is attached once");
  assert.equal(attachments[0].contentType, "image/png");
  assert.ok(attachments[0].cid);
  assert.equal(html.match(/src="cid:/g)?.length, 2);
  assert.doesNotMatch(html, /data:image/);
});

test("business profile logo accepts a web address or an uploaded image", async () => {
  const { businessProfileInputSchema } = await import("../../src/modules/business-profile/business-profile-input");
  const ok = (logoUrl: string) => businessProfileInputSchema.safeParse({ logoUrl }).success;
  assert.equal(ok(""), true);
  assert.equal(ok("https://example.com/logo.png"), true);
  assert.equal(ok("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(ok("javascript:alert(1)"), false);
  assert.equal(ok("data:text/html;base64,PHNjcmlwdD4="), false);
});

test("plain style looks like a normal email; branded keeps the frame; style is saved per business", async () => {
  const { renderEmail } = await import("../../src/modules/email/email-layout");
  const { getEmailStyle, saveEmailStyle } = await import("../../src/modules/email/email-signature-service");
  const input = { businessName: "Acme", documentLabel: "Invoice", documentNumber: "INV-7", messageHtml: "<p>Hi</p>", attachmentName: "INV-7.pdf" };

  const plain = renderEmail("plain", input);
  assert.match(plain, /<p style="margin:0 0 10px;">Hi<\/p>/);
  assert.doesNotMatch(plain, /INV-7|is attached|Sent by Acme|<table/, "no header, attachment note, footer or frame");

  const branded = renderEmail("branded", input);
  assert.match(branded, /INV-7/);
  assert.match(branded, /INV-7\.pdf is attached/);

  // Image sizes set in the editor survive cleaning and are never stretched.
  const sized = sanitizeEmailHtml('<p><img src="https://x.test/logo.png" width="120" height="40"></p>');
  assert.match(sized, /width="120"/);
  assert.match(renderEmail("plain", { ...input, messageHtml: sized }), /<img style="max-width:100%;height:auto;border:0;" src="https:\/\/x.test\/logo.png" width="120"/);

  const userId = `style-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Style User", email: `${userId}@example.com`, emailVerified: true, isTenantAdmin: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const business = createBusiness({ name: "Style Test LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);
  assert.equal(getEmailStyle(business.id, userId), "plain", "plain is the default");
  saveEmailStyle(business.id, userId, "branded");
  assert.equal(getEmailStyle(business.id, userId), "branded");
});
