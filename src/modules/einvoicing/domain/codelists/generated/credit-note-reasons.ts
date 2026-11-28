// GENERATED FILE — do not edit by hand.
// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
// Source: OpenPeppol PINT AE 1.0.4 resources.zip (sha256 1e8b0bd595c672ac9d6fc886ddd0eb8027cb39a1d26bebdcb1ada37b7eee491f)
// File: trn-creditnote/codelist/CreditReason.gc
export const CREDIT_NOTE_REASON_CODES = [
  {"code":"DL8.61.1.A","name":"If the supply was cancelled."},
  {"code":"DL8.61.1.B","name":"If the tax treatment of the supply has changed due to a change in the nature of the supply."},
  {"code":"DL8.61.1.C","name":"If the previously agreed consideration for the supply was altered for any reason (i.e. bad debt relief)."},
  {"code":"DL8.61.1.D","name":"If the recipient of goods or recipient of services returned them to the registrant in full or in part and the Consideration was returned in full or in part."},
  {"code":"DL8.61.1.E","name":"If the tax was charged or tax treatment was applied in error."},
  {"code":"VD","name":"Volume Discount."},
] as const satisfies readonly { code: string; name: string }[];
