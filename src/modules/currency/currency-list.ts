/** The currencies in use today (ISO 4217), one of which can be added to a business. */
const CODES = (
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK " +
  "DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY " +
  "KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD " +
  "OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS " +
  "UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG"
).split(" ");

const DECIMALS: Record<string, number> = {
  ...Object.fromEntries("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ").map((code) => [code, 0])),
  ...Object.fromEntries("BHD IQD JOD KWD LYD OMR TND".split(" ").map((code) => [code, 3])),
};
const SYMBOLS: Record<string, string> = { AED: "د.إ", USD: "$", EUR: "€", GBP: "£", JPY: "¥", KWD: "د.ك", INR: "₹" };

const NAMES = new Intl.DisplayNames("en", { type: "currency" });

export type ListedCurrency = { code: string; name: string; symbol: string; minorUnit: number };

/** All of them, named in English. Read on the server: a browser may name them differently. */
export function currencyList(): ListedCurrency[] {
  return CODES.map((code) => {
    const name = NAMES.of(code);
    return { code, name: code === "AED" ? "UAE Dirham" : !name || name === code ? (code === "ZWG" ? "Zimbabwe Gold" : code) : name, symbol: SYMBOLS[code] ?? "", minorUnit: DECIMALS[code] ?? 2 };
  });
}
export const isListedCurrency = (code: string) => CODES.includes(code);
