// GENERATED FILE — do not edit by hand.
// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
// Source: OpenPeppol PINT AE 1.0.5 resources.zip (sha256 93197ec3f64e644a71ca0753e830a99f859054797d149556970e1e1c1741fbb9)
// File: trn-invoice/codelist/Aligned-TaxCategoryCodes.gc
export const TAX_CATEGORY_CODES = [
  {"code":"S","name":"Standard rate"},
  {"code":"E","name":"Exempt from tax"},
  {"code":"O","name":"Services outside scope of tax / Not subject to tax"},
  {"code":"AE","name":"VAT Reverse Charge"},
  {"code":"Z","name":"Zero rated"},
  {"code":"N","name":"Standard rate additional VAT"},
] as const satisfies readonly { code: string; name: string }[];
