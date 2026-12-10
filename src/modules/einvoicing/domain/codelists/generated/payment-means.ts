// GENERATED FILE — do not edit by hand.
// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
// Source: OpenPeppol PINT AE 1.0.5 resources.zip (sha256 93197ec3f64e644a71ca0753e830a99f859054797d149556970e1e1c1741fbb9)
// File: trn-invoice/codelist/UNCL4461.gc
export const PAYMENT_MEANS_CODES = [
  {"code":"1","name":"Instrument not defined"},
  {"code":"10","name":"In cash"},
  {"code":"20","name":"Cheque"},
  {"code":"21","name":"Banker's draft"},
  {"code":"30","name":"Credit transfer"},
  {"code":"49","name":"Direct debit"},
  {"code":"54","name":"Credit card"},
  {"code":"55","name":"Debit card"},
  {"code":"68","name":"Online payment service"},
] as const satisfies readonly { code: string; name: string }[];
