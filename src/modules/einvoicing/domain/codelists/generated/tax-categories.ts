// GENERATED FILE — do not edit by hand.
// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
// Source: OpenPeppol PINT AE 1.0.4 resources.zip (sha256 1e8b0bd595c672ac9d6fc886ddd0eb8027cb39a1d26bebdcb1ada37b7eee491f)
// File: trn-invoice/codelist/Aligned-TaxCategoryCodes.gc
export const TAX_CATEGORY_CODES = [
  {"code":"S","name":"Standard rate"},
  {"code":"E","name":"Exempt from tax"},
  {"code":"O","name":"Services outside scope of tax / Not subject to tax"},
  {"code":"AE","name":"VAT Reverse Charge"},
  {"code":"Z","name":"Zero rated"},
  {"code":"N","name":"Standard rate additional VAT"},
] as const satisfies readonly { code: string; name: string }[];
