import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import type { RateSnapshot } from "@/modules/currency/validation";

const AED_DECIMALS = 2;

type AedLine = {
  net_amount_minor: number; tax_amount_minor: number; gross_amount_minor: number;
  document_discount_net_minor: number | null; document_discount_tax_minor: number | null; document_discount_gross_minor: number | null;
};

/**
 * AED amounts of a foreign-currency document, from the ledger: each line is
 * converted the way posting converted it (convertDocumentLinesToBase), so the
 * lines add up to the posted base amounts; any difference left (a document
 * posted under older rounding) goes to the last line. `discount*` is what the
 * discount on the total took off the line, converted the same way, because the
 * e-invoice shows lines before that discount. The printed tax invoice shows
 * the same figures under its amounts.
 */
export function aedLineAmounts(header: { currency_code: string; exchange_rate_to_base: string; base_subtotal_minor: number; base_tax_minor: number }, rows: readonly AedLine[], decimals: number) {
  const rate: RateSnapshot = {
    currencyCode: header.currency_code, currencyMinorUnit: decimals, baseCurrencyCode: "AED", baseMinorUnit: AED_DECIMALS,
    exchangeRateToBase: header.exchange_rate_to_base, exchangeRateDate: "", exchangeRateSource: "Manual",
  };
  const convert = (lines: { netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }[]) => convertDocumentLinesToBase(lines, rate).lines;
  const posted = convert(rows.map((row) => ({ netAmountMinor: row.net_amount_minor, taxAmountMinor: row.tax_amount_minor, grossAmountMinor: row.gross_amount_minor })));
  const discount = convert(rows.map((row) => ({ netAmountMinor: row.document_discount_net_minor ?? 0, taxAmountMinor: row.document_discount_tax_minor ?? 0, grossAmountMinor: row.document_discount_gross_minor ?? 0 })));
  const lines = posted.map((line, index) => ({
    net: line.baseNetAmountMinor + discount[index].baseNetAmountMinor,
    tax: line.baseTaxAmountMinor + discount[index].baseTaxAmountMinor,
  }));
  const last = lines.at(-1);
  if (last) {
    const netGap = header.base_subtotal_minor - posted.reduce((sum, line) => sum + line.baseNetAmountMinor, 0);
    const taxGap = header.base_tax_minor - posted.reduce((sum, line) => sum + line.baseTaxAmountMinor, 0);
    if (last.net + netGap >= 0) last.net += netGap;
    if (last.tax + taxGap >= 0) last.tax += taxGap;
  }
  return lines;
}
