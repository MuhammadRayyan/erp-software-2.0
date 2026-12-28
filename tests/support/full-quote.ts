/** A quote as full as they get: 50 formatted lines, five sections with a table of 40 rows and 24 pictures between them, and formatted terms. */
export async function fullQuote(businessId: string, userId: string) {
  const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
  const { uploadDocumentImage } = await import("../../src/modules/document-images/document-image-service");
  const { getBusinessDb } = await import("../../src/core/db/business");
  // The start of a JPEG of 1600 × 1200, which is all that is read of it here.
  const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 4, 176, 6, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])], "photo.jpg");
  const paragraph = (text: string, bold = false) => ({ type: "paragraph", content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] });
  const row = (type: string, cells: string[]) => ({ type: "tableRow", content: cells.map((cell) => ({ type, content: [paragraph(cell)] })) });
  const contentSections = [];
  for (let section = 0; section < 5; section += 1) {
    const images = [];
    for (let image = 0; image < (section ? 5 : 4); image += 1) images.push({ ...(await uploadDocumentImage(businessId, userId, jpeg)), name: `Photo ${section + 1}.${image + 1}`, size: image % 2 ? "small" : "medium" });
    contentSections.push({
      id: `full-${section}`, kind: "text", placement: section % 2 ? "below" : "above", title: `Section ${section + 1}`, showAsTable: section === 2, showOnPdf: true, images,
      body: { type: "doc", content: [paragraph("What is included:", true), { type: "table", content: [row("tableHeader", ["Item", "Unit", "Quantity", "Remark"]), ...Array.from({ length: 40 }, (_, index) => row("tableCell", [`Part ${index + 1}`, "pcs", String(index + 2), "Painted"]))] }] },
    });
  }
  const customer = getBusinessDb(businessId, userId).sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").pluck().get();
  const lines = Array.from({ length: 50 }, (_, index) => ({
    itemId: "", description: `Valve ${index + 1}\n• Ductile iron body\n• EPDM seat`, quantity: "2", unitPrice: "150", discountType: "none", discountValue: "", taxCodeId: "tax-uae-vat-5", projectId: "",
    descriptionRich: { type: "doc", content: [paragraph(`Valve ${index + 1}`, true), { type: "bulletList", content: ["Ductile iron body", "EPDM seat"].map((text) => ({ type: "listItem", content: [paragraph(text)] })) }] },
  }));
  const termsSections = [{ id: "terms", sourceId: null, title: "Payment", body: { type: "doc", content: [paragraph("50% with the order", true)] } }];
  return saveSalesQuote(businessId, userId, { customerId: customer, date: "2026-12-01", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-01", exchangeRateSource: "Base", contentSections, termsSections, lines } as never, "issue");
}
