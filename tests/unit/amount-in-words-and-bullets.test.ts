import assert from "node:assert/strict";
import test from "node:test";
import { amountInWords, integerToWords } from "../../src/lib/amount-in-words";
import { plainTextToRichDoc, richDocToPlainText, sanitizeRichDoc } from "../../src/modules/document-sections/rich-text";
import { attachmentRejection, formatFileSize } from "../../src/modules/email/attachment-rules";

test("whole numbers in words", () => {
  assert.equal(integerToWords(0), "Zero");
  assert.equal(integerToWords(15), "Fifteen");
  assert.equal(integerToWords(40), "Forty");
  assert.equal(integerToWords(99), "Ninety-Nine");
  assert.equal(integerToWords(100), "One Hundred");
  assert.equal(integerToWords(1005), "One Thousand Five");
  assert.equal(integerToWords(12_345), "Twelve Thousand Three Hundred Forty-Five");
  assert.equal(integerToWords(1_000_000), "One Million");
  assert.equal(integerToWords(2_100_000_015), "Two Billion One Hundred Million Fifteen");
});

test("amounts in words with the currency's units", () => {
  assert.equal(amountInWords(105_000, "AED", 2), "AED One Thousand Fifty Only");
  assert.equal(amountInWords(262_550, "AED", 2), "AED Two Thousand Six Hundred Twenty-Five and Fifty Fils Only");
  assert.equal(amountInWords(1, "AED", 2), "AED Zero and One Fils Only");
  assert.equal(amountInWords(12_345, "OMR", 3), "OMR Twelve and Three Hundred Forty-Five Baisa Only");
  assert.equal(amountInWords(-5_000, "USD", 2), "USD Minus Fifty Only");
  assert.equal(amountInWords(500, "JPY", 0), "JPY Five Hundred Only");
  // Unknown minor unit: the fraction as a number.
  assert.equal(amountInWords(1_050, "XYZ", 2), "XYZ Ten and 50/100 Only");
});

test("bullet styles are kept, the default is not stored, and unknown styles are dropped", () => {
  const doc = (attrs: unknown) => sanitizeRichDoc({ type: "doc", content: [{ type: "bulletList", attrs, content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Advance" }] }] }] }] });
  assert.deepEqual(doc({ bulletStyle: "arrow" })!.content[0], { type: "bulletList", attrs: { bulletStyle: "arrow" }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Advance" }] }] }] });
  assert.equal("attrs" in doc({ bulletStyle: "disc" })!.content[0], false);
  assert.equal("attrs" in doc({ bulletStyle: "<script>" })!.content[0], false);
  assert.equal(richDocToPlainText(doc({ bulletStyle: "arrow" })), "➢ Advance");
  assert.equal(richDocToPlainText(doc({ bulletStyle: "square" })), "▪ Advance");
  assert.equal(richDocToPlainText(doc({ bulletStyle: "dash" })), "– Advance");
  assert.equal(richDocToPlainText(doc(undefined)), "• Advance");
});

test("plain text bullets come back in their own style (terms carried as text round-trip)", () => {
  const rich = plainTextToRichDoc("➢ 50% advance\n➢ 50% on delivery\n▪ Warranty\n• Note");
  assert.equal(rich!.content.length, 3);
  assert.equal(richDocToPlainText(rich), "➢ 50% advance\n➢ 50% on delivery\n▪ Warranty\n• Note");
});

test("attachment rules: programs are refused, sizes read well", () => {
  assert.match(attachmentRejection("setup.EXE", 10)!, /blocked/);
  assert.match(attachmentRejection("run.ps1", 10)!, /blocked/);
  assert.equal(attachmentRejection("drawings.zip", 4_000_000), null);
  assert.equal(attachmentRejection("README", 10), null);
  assert.match(attachmentRejection("empty.pdf", 0)!, /empty/);
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(86_000), "84 KB");
  assert.equal(formatFileSize(4_300_000), "4.1 MB");
  assert.equal(formatFileSize(25 * 1024 * 1024), "25 MB");
});

test("a typed hyphen stays an ordinary round bullet", () => {
  assert.equal(richDocToPlainText(plainTextToRichDoc("- one\n- two")), "• one\n• two");
  assert.equal(richDocToPlainText(plainTextToRichDoc("– one")), "– one");
});

test("zips are opened: a program inside is refused, documents pass, non-zips are left to the provider", async () => {
  const yazl = (await import("yazl")).default;
  const zip = (entries: string[]) => new Promise<Buffer>((resolve) => {
    const file = new yazl.ZipFile();
    for (const name of entries) file.addBuffer(Buffer.from("x"), name);
    const chunks: Buffer[] = [];
    file.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => resolve(Buffer.concat(chunks)));
    file.end();
  });
  const { archiveRejection, readZipEntries } = await import("../../src/modules/email/attachment-rules");
  const app = await zip(["DS4Windows/readme.txt", "DS4Windows/DS4Windows.exe"]);
  assert.deepEqual(readZipEntries(app), { names: ["DS4Windows/readme.txt", "DS4Windows/DS4Windows.exe"], encrypted: false });
  assert.match(archiveRejection("DS4Windows.zip", app)!, /contains a program or script \(DS4Windows\.exe\)/);
  assert.equal(archiveRejection("drawings.zip", await zip(["plan.pdf", "site/photo.jpg"])), null);
  assert.equal(archiveRejection("fake.zip", Buffer.from("not a zip at all")), null);
  // A password-protected entry (general-purpose flag bit 0) is refused.
  const locked = await zip(["secret.pdf"]);
  const central = locked.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  locked.writeUInt16LE(locked.readUInt16LE(central + 8) | 1, central + 8);
  assert.match(archiveRejection("locked.zip", locked)!, /password-protected/);
});

test("Gmail's blocked-attachment reply is explained in plain words", async () => {
  const { describeSendFailure } = await import("../../src/modules/email/smtp-errors");
  const reason = describeSendFailure("Message failed: 552-5.7.0 This message was blocked because its content presents a potential 552-5.7.0 security issue.", { host: "smtp.gmail.com", port: 587, secure: false });
  assert.match(reason, /attachment looks unsafe/);
  assert.match(describeSendFailure("552-5.3.4 Your message exceeded Google's message size limits.", { host: "smtp.gmail.com", port: 587, secure: false }), /larger than the mail server accepts/);
});
