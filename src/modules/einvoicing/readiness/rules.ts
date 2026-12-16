import Decimal from "decimal.js";
import { countries, creditNoteReasons, exemptionReasons, unitCodes } from "@/modules/einvoicing/domain/codelists";
import { EMIRATE_PINT_CODES } from "@/modules/einvoicing/domain/codelists/emirates";
import type { CanonicalDocument, CanonicalLine, CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import { isBlankText } from "@/modules/einvoicing/domain/text";
import { meetsPintAeTrnRule } from "@/modules/tax/trn-validation";

/**
 * Readiness rules (E-invoicing plan, Phase 1 step 2). Pure functions with
 * stable rule ids and field paths, shared by the forms (customer, item, tax
 * code, invoice), the mapper at posting and the register. Each rule names the
 * official Schematron rule it pre-empts, so a validator failure can be mapped
 * back to the same message. Rules follow PINT AE 1.0.5 (released
 * 2026-11-17).
 *
 * `error` issues make a document NeedsData. `warning` issues never block.
 */
type ReadinessSeverity = "error" | "warning";
export type ReadinessFixTarget = "business-profile" | "tax-settings" | "einvoice-settings" | "customer" | "item" | "tax-code" | "unit" | "bank-account" | "document";

export type ReadinessIssue = {
  ruleId: string;
  /** Path in the canonical document, e.g. `buyer.address.subdivision`, `lines[2].item.hsCode`. */
  field: string;
  severity: ReadinessSeverity;
  message: string;
  /** Official rule(s) this check pre-empts. */
  specRules: string[];
  fix: { target: ReadinessFixTarget; id?: string | null };
};

const AE_SUBDIVISIONS = new Set(Object.values(EMIRATE_PINT_CODES));
/** BTAE-15 / BTAE-16 (ibr-173-ae, ibr-183-ae). 1.0.5 no longer accepts the buyer-only `CL`. */
const REGISTRATION_TYPES = new Set(["TL", "EID", "PAS", "CD"]);
/** Predefined buyer endpoints Phase 1 supports: "buyer not on UAE e-invoicing". */
export const SUPPORTED_PREDEFINED_ENDPOINTS = new Set(["9900000098"]);
/** Predefined buyer endpoints on which 1.0.5 waives the registration type and authority (ibr-180/183/101-ae, Change 20). */
const REGISTRATION_TYPE_OPTIONAL_ENDPOINTS = new Set(["9900000098", "9900000099"]);

function issue(ruleId: string, field: string, message: string, specRules: string[], fix: ReadinessIssue["fix"], severity: ReadinessSeverity = "error"): ReadinessIssue {
  return { ruleId, field, severity, message, specRules, fix };
}

/** Empty, spaces, or only invisible characters (zero-width, bidi marks). */
const blank = (value: string | null | undefined) => isBlankText(value);

function addressIssues(party: CanonicalParty, role: "seller" | "buyer", fix: ReadinessIssue["fix"]): ReadinessIssue[] {
  const label = role === "seller" ? "Business" : "Customer";
  const prefix = role.toUpperCase();
  const spec = role === "seller" ? ["ibr-143-ae"] : ["ibr-144-ae"];
  const found: ReadinessIssue[] = [];
  const { address } = party;
  if (blank(address.line1)) found.push(issue(`${prefix}_ADDRESS_LINE`, `${role}.address.line1`, `${label} address line 1 is missing.`, spec, fix));
  if (blank(address.city)) found.push(issue(`${prefix}_ADDRESS_CITY`, `${role}.address.city`, `${label} city is missing.`, spec, fix));
  if (blank(address.countryCode) || !countries.has(address.countryCode)) {
    found.push(issue(`${prefix}_ADDRESS_COUNTRY`, `${role}.address.countryCode`, `${label} country is missing.`, spec, fix));
  }
  if (address.countryCode === "AE") {
    // 1.0.5 checks the emirate on the seller and buyer addresses too (ibr-128-ae, Change 2).
    if (blank(address.subdivision) || !AE_SUBDIVISIONS.has(address.subdivision!)) {
      found.push(issue(`${prefix}_EMIRATE`, `${role}.address.subdivision`, `${label} emirate is missing (required for UAE addresses).`, [...spec, "ibr-128-ae"], fix));
    }
  } else if (blank(address.subdivision)) {
    found.push(issue(`${prefix}_SUBDIVISION`, `${role}.address.subdivision`, `${label} state or region is missing (required on e-invoices).`, spec, fix));
  }
  return found;
}

function registrationIssues(party: CanonicalParty, role: "seller" | "buyer", fix: ReadinessIssue["fix"]): ReadinessIssue[] {
  const reg = party.legalRegistration;
  if (!reg) return [];
  const label = role === "seller" ? "Business" : "Customer";
  const prefix = role.toUpperCase();
  const found: ReadinessIssue[] = [];
  // A buyer on 9900000098/9900000099 may omit the type and the licensing authority (1.0.5, Change 20).
  const waived = role === "buyer" && party.endpoint !== null && REGISTRATION_TYPE_OPTIONAL_ENDPOINTS.has(party.endpoint.id);
  const typeSpec = role === "seller" ? ["ibr-181-ae", "ibr-173-ae"] : ["ibr-180-ae", "ibr-183-ae"];
  if (reg.type === "CL") {
    found.push(issue(`${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type "Commercial licence (CL)" is no longer accepted on e-invoices: choose Commercial / trade licence.`, typeSpec, fix));
  } else if (reg.type && !REGISTRATION_TYPES.has(reg.type)) {
    found.push(issue(`${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type "${reg.type}" is not valid (trade licence, Emirates ID, passport or cabinet decision).`, typeSpec, fix));
  } else if (!reg.type) {
    if (!waived) found.push(issue(`${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type is missing (trade licence, Emirates ID, passport or cabinet decision).`, typeSpec, fix));
  } else if (reg.type === "TL" && blank(reg.authority)) {
    if (!waived) found.push(issue(`${prefix}_REGISTRATION_AUTHORITY`, `${role}.legalRegistration.authority`, `${label} trade licence issuing authority is missing.`, role === "seller" ? ["ibr-172-ae"] : ["ibr-101-ae"], fix));
  } else if (reg.type === "PAS" && (blank(reg.authority) || !countries.has(reg.authority!.trim().toUpperCase()))) {
    // Still required on predefined endpoints (ibr-010-ae is not waived).
    found.push(issue(`${prefix}_PASSPORT_COUNTRY`, `${role}.legalRegistration.authority`, `${label} passport issuing country must be an ISO country code (for example AE, IN, GB).`, role === "seller" ? ["ibr-012-ae", "ibr-013-ae"] : ["ibr-010-ae", "ibr-011-ae"], fix));
  }
  return found;
}

/** Seller (business) checks: shown on the e-invoicing settings page and applied at posting. */
export function sellerIssues(seller: CanonicalParty): ReadinessIssue[] {
  const found: ReadinessIssue[] = [];
  if (blank(seller.legalName)) found.push(issue("SELLER_NAME", "seller.legalName", "Business legal name is missing.", ["ibr-006"], { target: "business-profile" }));
  // 1.0.5: a seller tax identifier on every document, out-of-scope (480/81) ones included (ibr-177-ae, Change 19).
  if (!meetsPintAeTrnRule(seller.trn)) {
    found.push(issue("SELLER_TRN", "seller.trn", "Business TRN must be 15 digits, start with 1 and end with 03.", ["ibr-132-ae", "ibr-134-ae", "ibr-177-ae"], { target: "tax-settings" }));
  }
  if (!seller.endpoint) found.push(issue("SELLER_ENDPOINT", "seller.endpoint", "Business electronic address could not be derived from the TRN.", ["ibr-150-ae"], { target: "tax-settings" }));
  if (!seller.legalRegistration || blank(seller.legalRegistration.id)) {
    found.push(issue("SELLER_REGISTRATION", "seller.legalRegistration.id", "Business registration (trade licence) number is missing.", ["ibr-150-ae"], { target: "business-profile" }));
  } else {
    found.push(...registrationIssues(seller, "seller", { target: "einvoice-settings" }));
  }
  found.push(...addressIssues(seller, "seller", { target: "business-profile" }));
  return found;
}

const NO_TRN_OR_TIN = "Customer has no TRN or TIN. Add the TRN, or the 10-digit TIN if the customer is not VAT registered.";

/** Customer checks: shown on the customer form and applied at posting. */
export function buyerIssues(buyer: CanonicalParty, options: { customerId?: string | null; outOfScope?: boolean } = {}): ReadinessIssue[] {
  const fix = { target: "customer" as const, id: options.customerId ?? null };
  const found: ReadinessIssue[] = [];
  if (blank(buyer.legalName)) found.push(issue("BUYER_NAME", "buyer.legalName", "Customer name is missing.", ["ibr-007"], fix));
  if (buyer.trn && !meetsPintAeTrnRule(buyer.trn)) {
    found.push(issue("BUYER_TRN", "buyer.trn", "Customer TRN must be 15 digits, start with 1 and end with 03.", ["ibr-132-ae"], fix));
  }
  const hasRegistration = Boolean(buyer.legalRegistration && !blank(buyer.legalRegistration.id));
  // A UAE buyer is identified by its TRN (IBT-048) or else its TIN (IBT-046); never by its
  // registration number (MoF Guidelines V2.1 §18.2.1), so a buyer with neither waits for data.
  if (!buyer.endpoint) {
    found.push(issue("BUYER_ENDPOINT", "buyer.endpoint", NO_TRN_OR_TIN, ["ibt-049"], fix));
  } else if (!(buyer.endpoint.scheme === "0235" && /^1\d{9}$/.test(buyer.endpoint.id)) && !buyer.trn && blank(buyer.identifier)) {
    // Only a UAE TIN address (0235 + 1XXXXXXXXX) identifies the buyer by itself; a Peppol ID of another scheme does not.
    found.push(issue("BUYER_IDENTIFIER", "buyer.identifier", NO_TRN_OR_TIN, ["ibr-135-ae"], fix));
  }
  if (!blank(buyer.identifier) && buyer.identifierScheme === "0235" && !/^1\d{9}$/.test(buyer.identifier!)) {
    found.push(issue("BUYER_TIN", "buyer.identifier", "Customer TIN must be 10 digits starting with 1.", ["ibt-046"], fix));
  }
  if (options.outOfScope && !hasRegistration) {
    found.push(issue("BUYER_REGISTRATION", "buyer.legalRegistration.id", "Out-of-scope documents need the customer's registration (trade licence) number.", ["ibr-136-ae"], fix));
  } else if (buyer.endpoint?.scheme === "0235" && !/^[19]\d{9}$/.test(buyer.endpoint.id) && !hasRegistration) {
    // 1.0.5 tests IBT-047 itself and only exempts ten-digit addresses (ibr-149-ae, Change 3).
    found.push(issue("BUYER_REGISTRATION", "buyer.legalRegistration.id", "Customer's electronic address is not a UAE TIN: add the customer's registration (trade licence) number.", ["ibr-149-ae"], fix));
  }
  found.push(...registrationIssues(buyer, "buyer", fix));
  found.push(...addressIssues(buyer, "buyer", fix));
  return found;
}

/** Item-level checks for one line (also used by the item form with a synthetic line). */
export function lineIssues(line: Pick<CanonicalLine, "id" | "unitCode" | "unitLabel" | "item" | "vat">, index: number): ReadinessIssue[] {
  const at = `lines[${index}]`;
  const lineLabel = `Line ${line.id}`;
  const itemFix = { target: "item" as const, id: line.item.itemId };
  const found: ReadinessIssue[] = [];
  if (blank(line.item.name) || blank(line.item.description)) {
    found.push(issue("LINE_DESCRIPTION", `${at}.item.description`, `${lineLabel} has no description.`, ["ibr-125-ae"], { target: "document" }));
  }
  if (!line.unitCode) {
    found.push(issue("LINE_UNIT_CODE", `${at}.unitCode`, `${lineLabel}: unit "${line.unitLabel ?? "?"}" has no e-invoice (UN/ECE) code.`, ["ibt-130"], { target: "unit" }));
  } else if (!unitCodes.has(line.unitCode)) {
    found.push(issue("LINE_UNIT_CODE", `${at}.unitCode`, `${lineLabel}: unit "${line.unitLabel ?? "?"}" has code "${line.unitCode}", which is not a UN/ECE unit code.`, ["ibr-cl-23"], { target: "unit" }));
  }
  const type = line.item.type;
  if ((type === "G" || type === "B") && blank(line.item.hsCode)) {
    found.push(issue("LINE_HS_CODE", `${at}.item.hsCode`, `${lineLabel}: goods need an HS code on the item.`, type === "G" ? ["ibr-184-ae"] : ["ibr-186-ae"], itemFix));
  }
  // Optional since 1.0.5 (ibr-185-ae removed, ibr-186-ae no longer requires it); the code is still sent when the item has one.
  if ((type === "S" || type === "B") && blank(line.item.serviceAccountingCode)) {
    found.push(issue("LINE_SERVICE_CODE", `${at}.item.serviceAccountingCode`, `${lineLabel}: no service accounting code (SAC) on the item (optional).`, ["btae-17"], itemFix, "warning"));
  }
  if (!line.item.itemId) {
    found.push(issue("LINE_ITEM_TYPE", `${at}.item.type`, `${lineLabel} has no item, so its type (goods or services) is not reported.`, ["btae-13"], { target: "document" }, "warning"));
  }
  if (line.vat.category === "S" && line.vat.rate !== null && !new Decimal(line.vat.rate).eq(5)) {
    found.push(issue("LINE_STANDARD_RATE", `${at}.vat.rate`, `${lineLabel}: the standard VAT rate must be 5%.`, ["ibr-190-ae"], { target: "tax-code" }));
  }
  if (line.vat.category === "E" && blank(line.vat.exemptionReasonCode)) {
    found.push(issue("LINE_EXEMPTION_REASON", `${at}.vat.exemptionReasonCode`, `${lineLabel}: the exempt tax code needs an exemption reason (DL8.46.x).`, ["ibr-167-ae", "ibr-168-ae"], { target: "tax-code" }));
  } else if (line.vat.category === "E" && !exemptionReasons.has(line.vat.exemptionReasonCode)) {
    found.push(issue("LINE_EXEMPTION_REASON", `${at}.vat.exemptionReasonCode`, `${lineLabel}: exemption reason "${line.vat.exemptionReasonCode}" is not a UAE exemption reason (DL8.46.1 to DL8.46.4).`, ["ibr-167-ae"], { target: "tax-code" }));
  }
  return found;
}

/** Facts about the source that are not in the snapshot (see BuildContext). */
type DocumentContext = { calculationVersion: number; draftNumber?: string | null; precedingEInvoiceStatus?: string | null };

/** Every readiness issue of a built canonical document. */
export function documentIssues(doc: CanonicalDocument, context: DocumentContext): ReadinessIssue[] {
  const outOfScope = doc.typeCode === "480" || doc.typeCode === "81";
  const found: ReadinessIssue[] = [
    ...sellerIssues(doc.seller),
    ...buyerIssues(doc.buyer, { customerId: doc.buyer.customerId, outOfScope }),
    ...doc.lines.flatMap((line, index) => lineIssues(line, index)),
  ];
  if (blank(doc.number) || (context.draftNumber && doc.number === context.draftNumber)) {
    found.push(issue("DOCUMENT_NUMBER", "number", "The document has no fiscal number yet (it still carries its draft reference).", ["ibr-002"], { target: "document" }));
  }
  if (doc.lines.length === 0) found.push(issue("DOCUMENT_LINES", "lines", "The document has no lines.", ["ibr-016"], { target: "document" }));
  if (doc.documentKind === "invoice") {
    if (!doc.payment) {
      found.push(issue("PAYMENT_MEANS", "payment.meansCode", "Choose a payment method on the invoice (or a default in e-invoicing settings).", ["ibr-191-ae"], { target: "document" }));
    } else if (doc.payment.meansCode === "30" && blank(doc.payment.accountId)) {
      found.push(issue("PAYMENT_ACCOUNT", "payment.accountId", "Credit transfer needs a bank account with an IBAN to pay into.", ["ibr-192-ae"], { target: "bank-account" }));
    }
  }
  if (doc.creditNote) {
    if (blank(doc.creditNote.reasonCode)) {
      found.push(issue("CREDIT_REASON", "creditNote.reasonCode", "Choose a credit reason code on the credit note.", ["ibr-158-ae", "ibr-001-ae"], { target: "document" }));
    } else if (!creditNoteReasons.has(doc.creditNote.reasonCode)) {
      // One code from the list: a combined or unknown value would be a second reason (ibr-198-ae) or an invalid one.
      found.push(issue("CREDIT_REASON", "creditNote.reasonCode", `Credit reason "${doc.creditNote.reasonCode}" is not a single PINT AE credit reason code.`, ["ibr-001-ae", "ibr-198-ae"], { target: "document" }));
    }
    if (!doc.creditNote.precedingInvoice && doc.creditNote.reasonCode !== "VD") {
      found.push(issue("CREDIT_PRECEDING_INVOICE", "creditNote.precedingInvoice", "The credit note must reference the invoice it corrects.", ["ibr-055-ae"], { target: "document" }));
    }
    if (doc.creditNote.precedingInvoice && context.precedingEInvoiceStatus !== undefined
      && (context.precedingEInvoiceStatus === null || ["NotApplicable", "NeedsData", "Ready"].includes(context.precedingEInvoiceStatus))) {
      found.push(issue("CREDIT_PRECEDING_NOT_EINVOICED", "creditNote.precedingInvoice", `Invoice ${doc.creditNote.precedingInvoice.number} has not been sent as an e-invoice, so the customer may not have it electronically.`, ["ibg-03"], { target: "document" }, "warning"));
    }
  }
  // Documents calculated before category VAT (calculation version 1) can be
  // outside the ±0.02 tolerance of the standard-rate check.
  if (context.calculationVersion === 1) {
    for (const group of doc.vatBreakdown.filter((entry) => entry.category === "S" && entry.rate)) {
      const expected = new Decimal(group.taxableAmount).mul(group.rate!).div(100);
      if (expected.minus(group.taxAmount).abs().gt("0.02")) {
        found.push(issue("VAT_ROUNDING", "vatBreakdown", `VAT ${group.taxAmount} differs from ${expected.toFixed(2)} (5% of ${group.taxableAmount}) by more than 0.02: this document predates per-rate VAT. Cancel it with a credit note and re-issue it.`, ["aligned-ibrp-s-09"], { target: "document" }));
      }
    }
  }
  return found;
}

export const hasBlockingIssues = (issues: readonly ReadinessIssue[]) => issues.some((entry) => entry.severity === "error");
