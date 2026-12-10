// GENERATED FILE — do not edit by hand.
// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
// Source: OpenPeppol PINT AE 1.0.5 resources.zip (sha256 93197ec3f64e644a71ca0753e830a99f859054797d149556970e1e1c1741fbb9)
// File: trn-invoice/codelist/transactiontype.gc
export const TRANSACTION_TYPE_FLAGS = [
  {"code":"1XXXXXXX","name":"Free trade zone (position 1)"},
  {"code":"X1XXXXXX","name":"Deemed supply (position 2)"},
  {"code":"XX1XXXXX","name":"Profit Margin Scheme (position 3)"},
  {"code":"XXX1XXXX","name":"Summary invoice (position 4)"},
  {"code":"XXXX1XXX","name":"Continuous Supply (position 5)"},
  {"code":"XXXXX1XX","name":"Agent billing (position 6)"},
  {"code":"XXXXXX1X","name":"Supply through E-commerce (position 7)"},
  {"code":"XXXXXXX1","name":"Exports (position 8)"},
] as const satisfies readonly { code: string; name: string }[];
