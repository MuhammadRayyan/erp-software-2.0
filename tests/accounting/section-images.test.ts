import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Pictures in the sections of a document: what is stored, how they share rows,
// that copies and other documents keep them, what prints, and that a file goes
// only when no document names it any more.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-section-images-")),
  BETTER_AUTH_SECRET: "section-images-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const prefill = await import("../../src/modules/documents/engine/document-prefill");
const images = await import("../../src/modules/document-images/document-image-service");
const S = await import("../../src/modules/document-sections/sections");
const I = await import("../../src/modules/document-sections/section-images");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { renderLayoutDocument, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const parts = await import("../../src/modules/document-templates/layout/parts");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite, paths } = getBusinessDb(businessId, userId);
const customerId = createCustomer(businessId, userId, { name: "Picture Customer", isActive: true } as never) as unknown as string;
const VAT = "tax-uae-vat-5";
const DAY = 86_400_000;

/** The start of a PNG (or JPEG) of this size: all the service reads. */
const png = (width: number, height: number) => {
  const data = Buffer.alloc(64);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
};
const jpeg = (width: number, height: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const file = (data: Buffer, name = "photo.jpg") => new File([new Uint8Array(data)], name);
const upload = (data = jpeg(800, 600), name?: string) => images.uploadDocumentImage(businessId, userId, file(data, name));
const onDisk = (id: string) => existsSync(path.join(paths.attachments, "document-images", id));
const section = (id: string, list: object[], extra: object = {}) => ({ id, kind: "text", placement: "below", title: "", body: null, showAsTable: false, numberRows: false, showOnPdf: true, images: list, ...extra });
const saveQuote = (contentSections: object[], id?: string) =>
  quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-27", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-27", exchangeRateSource: "Base", contentSections, lines: [{ itemId: "", description: "Reception counter, see Image 2", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: VAT, projectId: "" }] } as never, "issue", id);
const printed = (type: "sales-quote" | "sales-order", id: string) => {
  const { data } = buildDocumentTemplateData(businessId, userId, "Pictures", "AED", type, id);
  const look = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: parts.presetPage("modern") } as never);
  return renderLayoutDocument(parts.expandPage(parseLayout(look.layout)), { data, variant: resolveDocumentVariant(type, look, data), settings: look });
};

test("every picture has its own size; they follow each other and share a row where they fit", () => {
  type Shape = [number, number];
  const landscape: Shape = [1600, 1200];
  const portrait: Shape = [1200, 1600];
  const of = (size: "large" | "medium" | "small", [width, height]: Shape, newRow?: boolean) => ({ size, width, height, newRow });
  const shape = (rows: ReturnType<typeof I.imageRows>) => rows.map((row) => row.images.map(({ index }) => index));
  /** Each picture as it prints: width × height in mm. */
  const printedAs = (rows: ReturnType<typeof I.imageRows>) => rows.map((row) => row.images.map(({ image, width, fill }) => `${Math.round(width * fill)}×${Math.round((width * fill * image.height) / image.width)}`));

  // The owner's quote: an invoice and a letterhead to read, a logo beside it.
  const [invoice, letterhead, logo]: Shape[] = [[1230, 1084], [1711, 2400], [720, 360]];
  const asked = I.imageRows([of("large", invoice), of("large", letterhead), of("small", logo)]);
  assert.deepEqual(printedAs(asked), [["180×159"], ["114×160", "57×29"]]);
  assert.deepEqual(shape(I.imageRows([of("large", letterhead), of("small", logo, true)])), [[0], [1]], "on a row of its own when asked");
  assert.deepEqual(shape(I.imageRows([of("small", logo, true), of("small", logo)])), [[0, 1]], "the first starts one anyway");

  // One, two and three beside each other; a last row that isn't full doesn't blow its pictures up.
  assert.deepEqual(shape(I.imageRows([landscape, landscape].map((one) => of("large", one)))), [[0], [1]]);
  assert.deepEqual(shape(I.imageRows([landscape, portrait, landscape].map((one) => of("medium", one)))), [[0, 1], [2]]);
  assert.deepEqual(printedAs(I.imageRows(Array(4).fill(of("small", landscape)))), [["57×43", "57×43", "57×43"], ["57×43"]]);
  assert.deepEqual(shape(I.imageRows([of("medium", landscape), of("small", landscape), of("small", landscape)])), [[0, 1], [2]]);
  // Whatever stands beside it, a picture keeps its size; nothing is cropped, wider than the page or taller than its size.
  const all = [landscape, portrait, [3000, 750] as Shape, [1080, 2340] as Shape, [64, 64] as Shape];
  for (const [size, limit] of [["large", 160], ["medium", 100], ["small", 60]] as const) {
    for (const first of all) for (const second of all) for (const other of ["large", "medium", "small"] as const) {
      const [[alone]] = printedAs(I.imageRows([of(size, first)]));
      const rows = I.imageRows([of(other, second), of(size, first), of(size, second)]);
      assert.ok(printedAs(rows).flat()[1] === alone && Number(alone.split("×")[1]) <= limit && rows.every((row) => row.width <= 180.01), `${size} ${first} ${second} ${other}`);
    }
  }
  // A phone's screenshot keeps room for its name.
  const [{ images: [screenshot] }] = I.imageRows([of("small", [300, 1600])]);
  assert.deepEqual([screenshot.width, Math.round(screenshot.width * screenshot.fill)], [35, 11]);
  assert.deepEqual(I.imageRows([]), []);
  // A new picture is as large as the others when those are alike.
  assert.deepEqual([I.nextImageSize([]), I.nextImageSize([{ size: "small" }, { size: "small" }]), I.nextImageSize([{ size: "small" }, { size: "large" }])], ["medium", "small", "medium"]);
});

test("names come from files that have one", () => {
  for (const [name, expected] of [
    ["Reception counter.jpg", "Reception counter"], ["reception_counter-final.png", "reception counter-final"], ["Valve DN100 - side view.JPEG", "Valve DN100 - side view"], ["صورة الموقع.jpg", "صورة الموقع"],
    ["Letterhead-04.png", "Letterhead 04"], ["DN100.jpg", "DN100"], ["360_F_24487944_nxBNrSS0tJjzuCOF4gaULZ3xdR0ef5tJ.jpg", ""], ["IMG_1234.JPG", ""], ["DSC00012.jpg", ""], ["PXL_20261227_101010.jpg", ""], ["WhatsApp Image 2026-12-27 at 10.12.33 AM.jpeg", ""], ["Screenshot 2026-12-27 101112.png", ""], ["image (3).png", ""], ["3f2b8c1e-1111-4222-8333-444455556666.jpg", ""], ["20261227_101112.jpg", ""],
  ]) assert.equal(I.imageNameFromFile(name), expected, name);
});

test("only a JPG or PNG of a sensible size is stored, and only by people who make or change documents", async () => {
  const stored = await upload(png(640, 480), "drawing.png");
  assert.deepEqual([stored.width, stored.height], [640, 480]);
  assert.ok(onDisk(stored.id));
  assert.equal(images.readDocumentImage(businessId, userId, stored.id)!.mimeType, "image/png");
  const before = readdirSync(path.join(paths.attachments, "document-images")).length;
  await assert.rejects(upload(Buffer.from("<svg onload=alert(1)>"), "photo.jpg"), /isn't a JPG or PNG/);
  await assert.rejects(upload(png(30_000, 30_000)), /too large/);
  await assert.rejects(upload(Buffer.concat([jpeg(10, 10), Buffer.alloc(I.IMAGE_LIMITS.bytes)])), /2 MB or smaller/);
  await assert.rejects(images.uploadDocumentImage(businessId, "someone-else", file(jpeg(10, 10))));
  assert.equal(readdirSync(path.join(paths.attachments, "document-images")).length, before, "nothing is left behind");
  assert.equal(images.readDocumentImage(businessId, userId, "11111111-1111-4111-8111-111111111111"), null);
});

test("a quote's pictures print with their names, follow into its copies and orders, and are put in the PDF as files", async () => {
  const [one, two, three] = [await upload(jpeg(1600, 1200)), await upload(jpeg(900, 1600)), await upload(jpeg(120, 90))];
  const list = [{ ...one, name: "Counter <front>", size: "large" }, { ...two, name: "", size: "small", newRow: true }];
  const id = saveQuote([section("p", list, { title: "Past works" }), section("q", [{ ...three, name: "الشعار" }], { placement: "above" })]);
  const stored = S.parseContentSections(quotes.getSalesQuote(businessId, userId, id)!.quote.contentSections);
  assert.deepEqual((stored[0] as { images: unknown }).images, list.map(({ id: image, name, size, width, height, ...more }) => ({ id: image, name, size, ...more, width, height })));
  const html = printed("sales-quote", id);
  const names = Array.from(html.matchAll(/<div class="l-image-name" dir="auto">(.*?)<\/div>/g), (match) => match[1]);
  assert.deepEqual(names, ["الشعار", "Counter &lt;front&gt;"], "only the names given; one without a name has none");
  assert.match(html, new RegExp(`<img src="/api/businesses/${businessId}/document-images/${three.id}"[^>]*style="width:min\\(100%,120px\\)"`), "a small picture is not blown up");
  // The printer has no network: every address becomes the file; one that is gone leaves its place.
  const forPrint = images.embedDocumentImages(html, businessId);
  assert.ok(!forPrint.includes("/document-images/"));
  assert.equal(forPrint.match(/src="data:image\/jpeg;base64,/g)!.length, 3);
  assert.match(images.embedDocumentImages(`<img src="/api/businesses/${businessId}/document-images/11111111-1111-4111-8111-111111111111">`, businessId), /src="data:image\/gif/);
  // Only this business's files, whatever the page says.
  const stranger = `<img src="/api/businesses/22222222-2222-4222-8222-222222222222/document-images/${one.id}">`;
  assert.match(images.embedDocumentImages(stranger, businessId), /data:image\/jpeg/, "read from the business that prints");

  const quote = quotes.getSalesQuote(businessId, userId, id)!;
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-27", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-27", exchangeRateSource: "Base", ...S.documentSectionsInputOf(quote.quote), lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, VAT) } as never, "issue");
  assert.equal(printed("sales-order", orderId).match(/class="l-image"/g)!.length, 3);
  // Shown as a table, the pictures are a row of the same frame. One left off the PDF prints nothing.
  const framed = printed("sales-quote", saveQuote([section("p", list, { showAsTable: true, title: "Works" }), section("h", [{ ...three, name: "" }], { placement: "above", showOnPdf: false })]));
  assert.match(framed, /l-merged-title">[\s\S]*Works[\s\S]*<td><div class="l-images">/);
  assert.ok(!framed.includes(three.id));
});

test("a custom HTML template can put in the sections, their pictures, the terms and the formatted lines", async () => {
  const { composeHtmlTemplate } = await import("../../src/modules/document-templates/html-templates/render");
  const one = await upload(jpeg(800, 600));
  const rich = { type: "doc", content: [{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Oak <top>", marks: [{ type: "bold" }] }] }] }] }] };
  const id = quotes.saveSalesQuote(businessId, userId, {
    customerId, date: "2026-12-27", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-27", exchangeRateSource: "Base",
    contentSections: [section("p", [{ ...one, name: "Counter" }], { placement: "above", title: "Past works" }), section("t", [], { title: "Scope", body: rich })],
    termsSections: [{ id: "x", sourceId: null, title: "Payment", body: rich }],
    lines: [{ itemId: "", description: "• Oak <top>", descriptionRich: rich, quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", salesAccountId: "", taxCodeId: VAT, projectId: "" }],
  } as never, "draft" as never) as unknown as string;
  const { data } = buildDocumentTemplateData(businessId, userId, "Pictures", "AED", "sales-quote", id);
  const settings = { ...defaultSettings, templateType: "custom-html" } as never;
  const html = composeHtmlTemplate("<html><head><title>T</title></head><body>{{sectionsAbove}}|{{#each lines}}{{this.formattedDescription}}{{/each}}|{{sectionsBelow}}|{{formattedTerms}}|{{terms}}</body></html>", data, settings);
  const [above, lines, below, terms, plain] = html.slice(html.indexOf("<body>")).split("|");
  assert.match(above, /Past works[\s\S]*<img src="\/api\/businesses\/[\s\S]*Counter/);
  for (const part of [lines, below, terms]) assert.match(part, /<strong>Oak &lt;top&gt;<\/strong>|<b>Oak &lt;top&gt;<\/b>/);
  assert.match(html, /<head><style>[\s\S]*\.l-image-row/);
  assert.match(plain, /Oak &lt;top&gt;/);
  assert.match(images.embedDocumentImages(html, businessId), /src="data:image\/jpeg;base64,/);
  // Without a <head> the styles go after the doctype, or the page would be read as one without; any way of naming a part counts.
  assert.match(composeHtmlTemplate("<!doctype html><html><body><header></header>{{#unless sectionsAbove}}NONE{{/unless}}{{~sectionsAbove~}}</body></html>", data, settings), /^<!doctype html><html><title>Sales quote DRAFT-SQ-0001<\/title><style>[\s\S]*<header><\/header><div class="l-page"/);
  // A template that doesn't ask for them only gets the title of its PDF, and a document without them prints nothing in their place.
  assert.equal(composeHtmlTemplate("<p>{{invoiceNumber}}</p>", data, settings), `<title>Sales quote ${data.invoiceNumber}</title><p>${data.invoiceNumber}</p>`);
  assert.match(composeHtmlTemplate("[{{sectionsAbove}}{{sectionsBelow}}]", { ...data, contentSections: [] }, settings), /\[\]$/);
});

test("on a page with little room between its margins a large picture is made to fit", () => {
  const settings = (margins: object) => ({ ...defaultSettings, templateType: "layout", layout: parts.presetPage("modern"), ...margins }) as never;
  const rowWidth = (margins: object) => {
    const data = { companyName: "X", invoiceNumber: "1", invoiceDate: "", customerName: "", lines: [], subtotal: "", tax: "", total: "", imagesPath: "/i/", contentSections: [section("p", [{ id: "a", name: "", size: "large", width: 1200, height: 1600 }])] } as never;
    const html = renderLayoutDocument(parts.expandPage(parseLayout(parts.presetPage("modern"))), { data, variant: resolveDocumentVariant("sales-quote", settings(margins), data), settings: settings(margins) });
    return Number(/max-width:([\d.]+)mm/.exec(html)![1]);
  };
  assert.equal(rowWidth({}), 120);
  // 841.89 pt less 230 and 180 is 145 mm; its height and its name fit in that.
  assert.ok(Math.abs(rowWidth({ marginTop: 230, marginBottom: 180 }) / 0.75 + 14 - 152.4) < 1.5, String(rowWidth({ marginTop: 230, marginBottom: 180 })));
});

test("a business made from a backup prints the pictures of its documents", async () => {
  const { exportBusinessBackup, importBusinessBackup } = await import("../../src/core/businesses/backup-service");
  const one = await upload(jpeg(321, 123));
  const id = saveQuote([section("p", [{ ...one, name: "Kept" }])]);
  const copyId = await importBusinessBackup(Buffer.from(await exportBusinessBackup(businessId, userId)), userId);
  const { data } = buildDocumentTemplateData(copyId, userId, "Copy", "AED", "sales-quote", id);
  assert.ok(data.imagesPath!.includes(copyId));
  assert.match(images.embedDocumentImages(`<img src="${data.imagesPath}${one.id}">`, copyId), /data:image\/jpeg/);
});

test("too many pictures are refused; a damaged entry never takes the text with it", async () => {
  const image = { ...(await upload()), name: "" };
  assert.throws(() => saveQuote([section("a", Array(13).fill(image)), section("b", Array(12).fill(image))]), /up to 24 images/);
  saveQuote([section("a", Array(12).fill(image)), section("b", Array(12).fill(image))]);
});

test("a stored picture goes only when no document has named it for a week", async () => {
  const [kept, dropped, shared, back] = [await upload(), await upload(), await upload(), await upload()];
  const id = saveQuote([section("a", [{ ...kept, name: "" }, { ...dropped, name: "" }])]);
  const copy = saveQuote([section("a", [{ ...shared, name: "" }])]);
  const other = saveQuote([section("a", [{ ...shared, name: "" }])]);
  const clean = (days: number) => images.removeUnusedDocumentImages(sqlite, paths.attachments, Date.now() + days * DAY);
  saveQuote([section("a", [{ ...kept, name: "" }])], id);
  quotes.cancelSalesQuote(businessId, userId, copy);
  clean(1);
  const unusedSince = (imageId: string) => sqlite.prepare("SELECT unused_since FROM document_images WHERE id = ?").pluck().get(imageId);
  assert.ok(unusedSince(back.id) && unusedSince(dropped.id) && !unusedSince(kept.id));
  // Named again (a draft that came back): in use again.
  saveQuote([section("a", [{ ...back, name: "" }])]);
  clean(5);
  assert.equal(unusedSince(back.id), null);
  assert.ok(onDisk(dropped.id), "an open tab or an unsaved draft may still have it");
  clean(9);
  assert.ok(!onDisk(dropped.id));
  assert.equal(images.readDocumentImage(businessId, userId, dropped.id), null);
  assert.ok(onDisk(kept.id) && onDisk(shared.id) && onDisk(back.id));
  assert.ok(other);
  // Marked while its quote was not saved yet; saved, it is in use, so taking it out later starts a new week.
  const late = await upload();
  sqlite.prepare("UPDATE document_images SET unused_since = ? WHERE id = ?").run(new Date(Date.now() - 30 * DAY).toISOString(), late.id);
  const lateQuote = saveQuote([section("a", [{ ...late, name: "" }])]);
  assert.equal(unusedSince(late.id), null);
  saveQuote([], lateQuote);
  clean(40);
  assert.ok(onDisk(late.id));
  // Every document that can have sections is looked at, or its pictures would be lost.
  const tables = (sqlite.prepare("SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'content_sections')").pluck().all() as string[]).sort();
  assert.deepEqual([...images.TABLES_WITH_SECTIONS].sort(), tables);
  // A file lost from the disk is not an error.
  unlinkSync(path.join(paths.attachments, "document-images", kept.id));
  assert.equal(images.readDocumentImage(businessId, userId, kept.id), null);
});
