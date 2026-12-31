/** What a form holds, by field name. */
type Values = Record<string, unknown>;
type Section = { id?: string; sourceId?: string | null };

/** What a chosen order or quote decides: its links, party, prices and lines. Everything else that was typed stays. */
const FROM_SOURCE = new Set([
  "lines", "known", "version", "customerId", "supplierId", "salesOrderId", "quoteId", "salesQuoteId", "salesInvoiceId", "salesProformaId", "deliveryNoteId",
  "purchaseOrderId", "purchaseQuoteId", "purchaseInvoiceId", "purchaseProformaId", "goodsReceiptId", "billScanId", "amountsIncludeTax", "documentDiscountType", "documentDiscountValue",
]);
const RATE = ["currencyCode", "exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"];
/** Added to what the source brings, never instead of it. */
const SECTIONS = ["contentSections", "termsSections"];

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
const says = (value: unknown) => !(value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length));

/**
 * Whether work of the person's own stands in the lines (or a discount on the
 * total, which is part of the price): a chosen order is then only a link.
 */
export function pricedByHand(values: Values, started: Values): boolean {
  if (Number(values.documentDiscountValue || 0) && !same(values.documentDiscountValue, started.documentDiscountValue)) return true;
  // The account and tax code follow the item, the date and the party by themselves.
  const typed = (lines: unknown) => ((lines ?? []) as Values[]).map((line) => ({ ...line, ...Object.fromEntries(Object.keys(line).filter((key) => /(AccountId|taxCodeId)$/.test(key)).map((key) => [key, ""])) }));
  const blank = (line: Values) => !line.itemId && !String(line.description ?? "").trim() && !Number(line.unitPrice || line.unitCost || 0) && !line.projectId && !Number(line.discountValue || 0)
    && (!says(line.quantity) || Number(line.quantity) === 1) && !Object.values((line.customFields ?? {}) as Values).some((value) => says(value) && value !== "false");
  const lines = typed(values.lines);
  return !lines.every(blank) && !same(lines, typed(started.lines));
}

/** What was typed in the form since it opened, apart from what a chosen order or quote decides. */
export function typedSince(values: Values, started: Values): Values {
  const typed: Values = {};
  for (const [name, value] of Object.entries(values)) {
    if (FROM_SOURCE.has(name) || RATE.includes(name) || !says(value) || same(value, started[name])) continue;
    typed[name] = SECTIONS.includes(name) ? (value as Section[]).filter((section) => !((started[name] ?? []) as Section[]).some((before) => same(before, section))) : value;
    if (!says(typed[name])) delete typed[name];
  }
  // A rate typed by hand goes with its currency.
  if (values.exchangeRateSource === "Manual" && !same(values.exchangeRateToBase, started.exchangeRateToBase)) for (const name of RATE) typed[name] = values[name];
  return typed;
}

/** What of it goes into the form as the source filled it in. */
export function withTyped(typed: Values, filled: Values): Values {
  const sameCurrency = typed.currencyCode === filled.currencyCode;
  return Object.fromEntries(Object.entries(typed).flatMap(([name, value]) => {
    if (RATE.includes(name)) return sameCurrency ? [[name, value]] : [];
    if (!SECTIONS.includes(name)) return [[name, value]];
    const own = value as Section[];
    // A section from Settings that was reworded stands for the same one of the source.
    const replaced = (section: Section) => own.some((mine) => mine.id === section.id || (mine.sourceId && mine.sourceId === section.sourceId));
    return [[name, [...((filled[name] ?? []) as Section[]).filter((section) => !replaced(section)), ...own]]];
  }));
}
