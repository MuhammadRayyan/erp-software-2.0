/**
 * A purchase quote is the offer a supplier made; without any price it is our
 * request for one ("Request for prices" on its form). Typing the prices he
 * answers with makes it his offer. Pure.
 */
export const isPriceRequest = (quote: { totalMinor: number }) => quote.totalMinor === 0;

/** The word for its status: an offer is recorded, a request goes out. Undefined: as every document. */
export const purchaseQuoteStatusLabel = (status: string, quote: { totalMinor: number }) => (status === "sent" ? (isPriceRequest(quote) ? "Issued" : "Recorded") : undefined);

type Priced = { documentDiscountType?: unknown; documentDiscountValue?: unknown; lines: readonly object[] };

/** The form's values without the prices it no longer shows. */
export const withoutPrices = <Values extends Priced>(values: Values): Values => ({
  ...values,
  documentDiscountType: "none",
  documentDiscountValue: "0",
  lines: values.lines.map((line) => ({ ...line, unitPrice: "0.00", discountType: "none", discountValue: "0" })),
});
