import type { DocumentTypeCode } from "./canonical";

/** 480 / 81: a commercial (out of scope of VAT) invoice or credit note. */
export function isOutOfScopeType(typeCode: string | null | undefined) {
  return typeCode === "480" || typeCode === "81";
}

/** Exempt (E) or out of scope (O): the categories without a VAT rate, which a commercial document (480 / 81) consists of. */
export function isExemptOrOutOfScope(category: string | null | undefined) {
  return category === "E" || category === "O";
}

/**
 * IBT-003 from the VAT categories of the lines: a tax invoice / credit note
 * (380 / 381) may not consist of exempt and out-of-scope lines only
 * (ibr-151-ae), and a commercial one (480 / 81) takes nothing else (ibr-122-ae).
 * MoF Guidelines V2.1 §18.3.1: the VAT treatment decides, not who the seller is.
 */
export function documentTypeCode(kind: "invoice" | "credit_note", categories: readonly string[]): DocumentTypeCode {
  const outOfScope = categories.length > 0 && categories.every(isExemptOrOutOfScope);
  if (kind === "invoice") return outOfScope ? "480" : "380";
  return outOfScope ? "81" : "381";
}
