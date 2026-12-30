import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import Decimal from "decimal.js";
import { countries, creditNoteReasons, exemptionReasons, unitCodes } from "@/modules/einvoicing/domain/codelists";
import { EMIRATE_PINT_CODES } from "@/modules/einvoicing/domain/codelists/emirates";
import type { CanonicalDocument, CanonicalLine, CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import { isPredefinedEndpoint } from "@/modules/einvoicing/domain/codelists/buyer-delivery";
import { isOutOfScopeType } from "@/modules/einvoicing/domain/document-type";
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
  /** What isn't filled in, as a word ("TRN"): the sentences that name everything at once are made of these (missing.ts). Absent: it is filled in and wrong. */
  missing?: string;
  /** Official rule(s) this check pre-empts. */
  specRules: string[];
  fix: { target: ReadinessFixTarget; id?: string | null; /** The tab of the page that has the field. */ tab?: string };
};

const AE_SUBDIVISIONS = new Set(Object.values(EMIRATE_PINT_CODES));
/** BTAE-15 / BTAE-16 (ibr-173-ae, ibr-183-ae). 1.0.5 no longer accepts the buyer-only `CL`. */
const REGISTRATION_TYPES = new Set(["TL", "EID", "PAS", "CD"]);
/** Predefined buyer endpoints on which 1.0.5 waives the registration type and authority (ibr-180/183/101-ae, Change 20). */
const REGISTRATION_TYPE_OPTIONAL_ENDPOINTS = new Set(["9900000098", "9900000099"]);

function issue(ruleId: string, field: string, message: string, specRules: string[], fix: ReadinessIssue["fix"], severity: ReadinessSeverity = "error"): ReadinessIssue {
  return { ruleId, field, severity, message, specRules, fix };
}
const lacks = (missing: string, ...of: Parameters<typeof issue>): ReadinessIssue => ({ ...issue(...of), missing });

/** Empty, spaces, or only invisible characters (zero-width, bidi marks). */
const blank = (value: string | null | undefined) => isBlankText(value);

function addressIssues(party: CanonicalParty, role: "seller" | "buyer", fix: ReadinessIssue["fix"]): ReadinessIssue[] {
  const label = role === "seller" ? "Business" : "Customer";
  const prefix = role.toUpperCase();
  const spec = role === "seller" ? ["ibr-143-ae"] : ["ibr-144-ae"];
  const found: ReadinessIssue[] = [];
  const { address } = party;
  if (blank(address.line1)) found.push(lacks("address line 1", `${prefix}_ADDRESS_LINE`, `${role}.address.line1`, `${label} address line 1 is missing.`, spec, fix));
  if (blank(address.city)) found.push(lacks("city", `${prefix}_ADDRESS_CITY`, `${role}.address.city`, `${label} city is missing.`, spec, fix));
  if (blank(address.countryCode) || !countries.has(address.countryCode)) {
    found.push(lacks("country", `${prefix}_ADDRESS_COUNTRY`, `${role}.address.countryCode`, `${label} country is missing.`, spec, fix));
  }
  if (address.countryCode === "AE") {
    // 1.0.5 checks the emirate on the seller and buyer addresses too (ibr-128-ae, Change 2).
    if (blank(address.subdivision) || !AE_SUBDIVISIONS.has(address.subdivision!)) {
      found.push(lacks("emirate", `${prefix}_EMIRATE`, `${role}.address.subdivision`, `${label} emirate is missing.`, [...spec, "ibr-128-ae"], fix));
    }
  } else if (blank(address.subdivision)) {
    found.push(lacks("state or region", `${prefix}_SUBDIVISION`, `${role}.address.subdivision`, `${label} state or region is missing.`, spec, fix));
  }
  return found;
}

/** The registration number, its type and who issued it: asked for together, so that filling one in never brings up the next. `numberMissing`: null when the party needs no number. */
function registrationIssues(party: CanonicalParty, role: "seller" | "buyer", fix: ReadinessIssue["fix"], numberMissing: ((word: string) => ReadinessIssue) | null): ReadinessIssue[] {
  const reg = party.legalRegistration;
  const numbered = Boolean(reg && !blank(reg.id));
  if (!numbered && !numberMissing) return [];
  const label = role === "seller" ? "Business" : "Customer";
  const prefix = role.toUpperCase();
  const type = reg?.type || null;
  const found: ReadinessIssue[] = numbered ? [] : [numberMissing!(type && type !== "TL" ? "registration number" : "trade licence number")];
  // A buyer on 9900000098/9900000099 may omit the type and the licensing authority (1.0.5, Change 20).
  const waived = role === "buyer" && party.endpoint !== null && REGISTRATION_TYPE_OPTIONAL_ENDPOINTS.has(party.endpoint.id);
  const typeSpec = role === "seller" ? ["ibr-181-ae", "ibr-173-ae"] : ["ibr-180-ae", "ibr-183-ae"];
  if (type === "CL") {
    found.push(issue(`${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type "Commercial licence (CL)" is no longer accepted on e-invoices: choose Commercial / trade licence.`, typeSpec, fix));
  } else if (type && !REGISTRATION_TYPES.has(type)) {
    found.push(issue(`${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type "${type}" is not valid (trade licence, Emirates ID, passport or cabinet decision).`, typeSpec, fix));
  } else if (!type && !waived) {
    found.push(lacks("registration type", `${prefix}_REGISTRATION_TYPE`, `${role}.legalRegistration.type`, `${label} registration type is missing.`, typeSpec, fix));
  }
  // Without a type it is a trade licence until somebody says otherwise.
  if ((type ?? "TL") === "TL" && blank(reg?.authority)) {
    if (!waived) found.push(lacks("issuing authority", `${prefix}_REGISTRATION_AUTHORITY`, `${role}.legalRegistration.authority`, `${label} issuing authority is missing.`, role === "seller" ? ["ibr-172-ae"] : ["ibr-101-ae"], fix));
  } else if (type === "PAS" && (blank(reg?.authority) || !countries.has(reg!.authority!.trim().toUpperCase()))) {
    // Still required on predefined endpoints (ibr-010-ae is not waived).
    found.push(issue(`${prefix}_PASSPORT_COUNTRY`, `${role}.legalRegistration.authority`, `${label} passport issuing country must be an ISO country code (for example AE, IN, GB).`, role === "seller" ? ["ibr-012-ae", "ibr-013-ae"] : ["ibr-010-ae", "ibr-011-ae"], fix));
  }
  return found;
}

/**
 * Seller (business) checks: shown on the e-invoicing settings page and applied
 * at posting. A business that is not VAT registered is identified by its TIN
 * instead of a TRN (ibr-148-ae; MoF Guidelines V2.1 §18.1.1).
 */
export function sellerIssues(seller: CanonicalParty, options: { vatRegistered?: boolean; /** False: nobody said yet whether the business is registered. */ vatAnswered?: boolean } = {}): ReadinessIssue[] {
  const vatRegistered = options.vatRegistered !== false;
  const found: ReadinessIssue[] = [];
  if (blank(seller.legalName)) found.push(lacks("legal name", "SELLER_NAME", "seller.legalName", "Business legal name is missing.", ["ibr-006"], { target: "business-profile" }));
  // 1.0.5: a seller tax identifier on every document, out-of-scope (480/81) ones included (ibr-177-ae, Change 19).
  if (!vatRegistered && options.vatAnswered === false) {
    found.push(issue("SELLER_TRN", "seller.trn", "Say first whether the business is registered for VAT.", ["ibr-177-ae"], { target: "tax-settings" }));
  } else if (!vatRegistered) {
    if (blank(seller.taxRegistrationId)) {
      found.push(lacks("TIN", "SELLER_TIN", "seller.taxRegistrationId", "Business TIN is missing.", ["ibr-148-ae", "ibr-177-ae"], { target: "einvoice-settings" }));
    } else if (!/^1\d{9}$/.test(seller.taxRegistrationId!)) {
      found.push(issue("SELLER_TIN", "seller.taxRegistrationId", "Business TIN must be 10 digits starting with 1.", ["ibr-148-ae", "ibr-177-ae"], { target: "einvoice-settings" }));
    }
  } else if (blank(seller.trn)) {
    found.push(lacks("TRN", "SELLER_TRN", "seller.trn", "Business TRN is missing.", ["ibr-134-ae", "ibr-177-ae"], { target: "tax-settings" }));
  } else if (!meetsPintAeTrnRule(seller.trn)) {
    found.push(issue("SELLER_TRN", "seller.trn", "Business TRN must be 15 digits, start with 1 and end with 03.", ["ibr-132-ae", "ibr-134-ae", "ibr-177-ae"], { target: "tax-settings" }));
  }
  // Without VAT registration the electronic address is the TIN itself: the TIN issue above covers it.
  // Without a TRN there is nothing to derive it from: that is said once, above.
  if (!seller.endpoint && vatRegistered && !blank(seller.trn)) found.push(issue("SELLER_ENDPOINT", "seller.endpoint", "Business electronic address could not be derived from the TRN.", ["ibr-150-ae"], { target: "tax-settings" }));
  else if (seller.endpoint && vatRegistered && !isUaeTin(seller.endpoint)) {
    found.push(issue("SELLER_ENDPOINT", "seller.endpoint", "Business electronic address must be a 10-digit TIN starting with 1.", ["ibt-034"], { target: "einvoice-settings" }));
  }
  found.push(...registrationIssues(seller, "seller", { target: "einvoice-settings" }, (word) =>
    lacks(word, "SELLER_REGISTRATION", "seller.legalRegistration.id", `Business ${word} is missing.`, ["ibr-150-ae"], { target: "business-profile" })));
  found.push(...addressIssues(seller, "seller", { target: "business-profile", tab: "contact" }));
  return found;
}

/** A UAE participant address: scheme 0235 with a TIN, ten digits starting with 1. */
const isUaeTin = (endpoint: { scheme: string; id: string }) => endpoint.scheme === "0235" && /^1\d{9}$/.test(endpoint.id);

const NO_TRN_OR_TIN = "Customer has no TRN or TIN. Add the TRN, or the 10-digit TIN if the customer is not VAT registered.";
const NO_PEPPOL_ID_ABROAD = "Customer is set as on the UAE network but has no Peppol ID or UAE TRN. Add one, or choose \"Not on the network\".";
const NO_FOREIGN_TAX_NUMBER = "Customer has no tax ID.";

/**
 * Customer checks: shown on the customer form and applied at posting.
 * `export`: the document is an export (BTAE-02 = xxxxxxx1), which needs no
 * buyer tax identifier (ibr-135-ae).
 */
export function buyerIssues(buyer: CanonicalParty, options: { customerId?: string | null; outOfScope?: boolean; export?: boolean } = {}): ReadinessIssue[] {
  const fix = { target: "customer" as const, id: options.customerId ?? null };
  const found: ReadinessIssue[] = [];
  const abroad = Boolean(buyer.address.countryCode && buyer.address.countryCode !== "AE");
  if (blank(buyer.legalName)) found.push(lacks("name", "BUYER_NAME", "buyer.legalName", "Customer name is missing.", ["ibr-007"], fix));
  // The UAE format applies to a party in the UAE; a buyer abroad gives its own VAT number (ibr-132-ae).
  const wrongTrn = Boolean(buyer.trn && !abroad && !meetsPintAeTrnRule(buyer.trn));
  if (wrongTrn) {
    found.push(issue("BUYER_TRN", "buyer.trn", "Customer TRN must be 15 digits, start with 1 and end with 03.", ["ibr-132-ae"], fix));
  }
  // A UAE buyer is identified by its TRN (IBT-048) or else its TIN (IBT-046); never by its
  // registration number (MoF Guidelines V2.1 §18.2.1), so a buyer with neither waits for data.
  if (!buyer.endpoint) {
    // A TRN that is wrong is not missing too.
    if (!wrongTrn) found.push(lacks(abroad ? "Peppol ID or UAE TRN" : "TRN", "BUYER_ENDPOINT", "buyer.endpoint", abroad ? NO_PEPPOL_ID_ABROAD : NO_TRN_OR_TIN, ["ibt-049"], fix));
  } else if (buyer.endpoint.scheme === "0235" && !isUaeTin(buyer.endpoint) && !isPredefinedEndpoint(buyer.endpoint.id)) {
    // Scheme 0235 is the UAE TIN scheme: another number there is a Peppol ID saved without its own scheme, or a mistyped TIN.
    found.push(issue("BUYER_ENDPOINT_FORMAT", "buyer.endpoint", `Customer's Peppol ID "${buyer.endpoint.id}" is not a UAE TIN (10 digits starting with 1). Choose the scheme it belongs to, or correct it.`, ["ibt-049", "ibr-149-ae"], fix));
  } else if (!options.export && !isUaeTin(buyer.endpoint) && !buyer.trn && blank(buyer.identifier)) {
    // Only a UAE TIN address (0235 + 1XXXXXXXXX) identifies the buyer by itself; a Peppol ID of another scheme does not.
    found.push(lacks(abroad ? "tax ID" : "TRN", "BUYER_IDENTIFIER", "buyer.identifier", abroad ? NO_FOREIGN_TAX_NUMBER : NO_TRN_OR_TIN, ["ibr-135-ae"], fix));
  }
  if (!blank(buyer.identifier) && buyer.identifierScheme === "0235" && !/^1\d{9}$/.test(buyer.identifier!)) {
    found.push(issue("BUYER_TIN", "buyer.identifier", "Customer TIN must be 10 digits starting with 1.", ["ibt-046"], fix));
  }
  found.push(...registrationIssues(buyer, "buyer", fix, options.outOfScope
    ? (word) => lacks(word, "BUYER_REGISTRATION", "buyer.legalRegistration.id", `An invoice without VAT needs the customer's ${word}.`, ["ibr-136-ae"], fix)
    : null));
  found.push(...addressIssues(buyer, "buyer", fix));
  return found;
}

/**
 * The document names the customer as it prints him, and he was corrected since
 * (`buyer-details.ts`). What is wrong on it but right at the customer isn't
 * mended there: one line says what to do on the document instead. `held`: its
 * month or VAT return is closed, which keeps the old details.
 */
export function withChangedCustomer(doc: CanonicalDocument, issues: readonly ReadinessIssue[], present: CanonicalParty, held: boolean): ReadinessIssue[] {
  const open = new Set(buyerIssues(present, { outOfScope: isOutOfScopeType(doc.typeCode), export: isExportDocument(doc) }).map((entry) => entry.ruleId));
  const mended = issues.filter((entry) => entry.fix.target === "customer" && entry.severity === "error" && !open.has(entry.ruleId));
  if (!mended.length) return [...issues];
  const message = held
    ? "The customer's details have changed, but the month or VAT return of this document is closed. Reopen it, then use the new ones."
    : "The customer's details have changed. Use the new ones.";
  return [issue("BUYER_CHANGED", "buyer", message, [...new Set(mended.flatMap((entry) => entry.specRules))], { target: "document" }), ...issues.filter((entry) => !mended.includes(entry))];
}

/** Item-level checks for one line (also used by the item form with a synthetic line). */
export function lineIssues(line: Pick<CanonicalLine, "id" | "unitCode" | "unitLabel" | "item" | "vat" | "taxCode">, index: number): ReadinessIssue[] {
  const at = `lines[${index}]`;
  const lineLabel = `Line ${line.id}`;
  const taxCodeFix = { target: "tax-code" as const, id: line.taxCode?.id ?? null };
  const taxCode = line.taxCode ? `the tax code ${line.taxCode.name}` : `the tax code of line ${line.id}`;
  const found: ReadinessIssue[] = [];
  if (blank(line.item.name) || blank(line.item.description)) {
    found.push(issue("LINE_DESCRIPTION", `${at}.item.description`, `${lineLabel} has no description.`, ["ibr-125-ae"], { target: "document" }));
  }
  if (!line.unitCode) {
    found.push(issue("LINE_UNIT_CODE", `${at}.unitCode`, `${lineLabel}: unit "${line.unitLabel ?? "?"}" has no e-invoice code.`, ["ibt-130"], { target: "unit" }));
  } else if (!unitCodes.has(line.unitCode)) {
    found.push(issue("LINE_UNIT_CODE", `${at}.unitCode`, `${lineLabel}: unit "${line.unitLabel ?? "?"}" has code "${line.unitCode}", which is not a UN/ECE unit code.`, ["ibr-cl-23"], { target: "unit" }));
  }
  // Not mentioned, because complete as they are: goods without an HS code and a service without an accounting
  // code (both optional: MoF Guidelines V2.1 §12.2 no. 28; the file then leaves the kind of item out, which
  // is what asks for the code, ibr-184-ae and ibr-186-ae), and a line without an item.
  if (line.vat.category === "S" && line.vat.rate !== null && !new Decimal(line.vat.rate).eq(5)) {
    found.push(issue("LINE_STANDARD_RATE", `${at}.vat.rate`, `${lineLabel}: the standard VAT rate must be 5%.`, ["ibr-190-ae"], taxCodeFix));
  }
  if (line.vat.category === "E" && blank(line.vat.exemptionReasonCode)) {
    found.push(issue("LINE_EXEMPTION_REASON", `${at}.vat.exemptionReasonCode`, `Choose why ${taxCode} is exempt.`, ["ibr-167-ae", "ibr-168-ae"], taxCodeFix));
  } else if (line.vat.category === "E" && !exemptionReasons.has(line.vat.exemptionReasonCode)) {
    found.push(issue("LINE_EXEMPTION_REASON", `${at}.vat.exemptionReasonCode`, `Choose again why ${taxCode} is exempt: "${line.vat.exemptionReasonCode}" is not one of the official reasons.`, ["ibr-167-ae"], taxCodeFix));
  }
  return found;
}

/** An invoice names how it is paid (ibr-191-ae): its own payment method, else the default of the e-invoicing settings. */
export function paymentMeansIssue(): ReadinessIssue {
  return lacks("payment method", "PAYMENT_MEANS", "payment.meansCode", "Choose a payment method.", ["ibr-191-ae"], { target: "document" });
}

/** A bank transfer names the account to pay into (ibr-192-ae). */
export function paymentAccountIssue(): ReadinessIssue {
  return issue("PAYMENT_ACCOUNT", "payment.accountId", "Bank transfer needs a bank account with an IBAN.", ["ibr-192-ae"], { target: "bank-account" });
}

/** Facts about the source that are not in the snapshot (see BuildContext). */
type DocumentContext = { calculationVersion: number; draftNumber?: string | null; precedingEInvoiceStatus?: string | null };

/** BTAE-02 position 8: the document is an export. */
export const isExportDocument = (doc: Pick<CanonicalDocument, "transactionFlags">) => doc.transactionFlags.charAt(7) === "1";

/**
 * A zero-rated sale to a customer abroad that is not marked as an export: it
 * would go out as an ordinary sale on 9900000098, which passes the official
 * check but says the wrong thing if the goods or services were exported
 * (MoF Guidelines V2.1 §10.4 no. 8, §18.3.3). The user decides, by the tax code.
 */
export function unmarkedExportIssue(facts: { buyerCountryCode: string | null; export: boolean; categories: readonly string[] }): ReadinessIssue | null {
  const abroad = Boolean(facts.buyerCountryCode && facts.buyerCountryCode !== "AE");
  if (!abroad || facts.export || !facts.categories.includes("Z")) return null;
  return issue("EXPORT_NOT_MARKED", "transactionFlags", "Zero-rated sale to a customer abroad: if this is an export, use a tax code with Export ticked.", ["btae-02", "ibr-135-ae"], { target: "tax-code" });
}

/** Every readiness issue of a built canonical document. */
export function documentIssues(doc: CanonicalDocument, context: DocumentContext): ReadinessIssue[] {
  const outOfScope = isOutOfScopeType(doc.typeCode);
  const sellerVatRegistered = doc.sellerVatRegistered !== false;
  const unmarkedExport = unmarkedExportIssue({ buyerCountryCode: doc.buyer.address.countryCode, export: isExportDocument(doc), categories: doc.lines.map((line) => line.vat.category) });
  const found: ReadinessIssue[] = [
    ...sellerIssues(doc.seller, { vatRegistered: sellerVatRegistered }),
    // While the export question is open the buyer's tax number is not asked for: an export needs none.
    ...buyerIssues(doc.buyer, { customerId: doc.buyer.customerId, outOfScope, export: isExportDocument(doc) || Boolean(unmarkedExport) }),
    ...(unmarkedExport ? [unmarkedExport] : []),
    ...doc.lines.flatMap((line, index) => lineIssues(line, index)),
  ];
  // Its lines are sent as out of scope (O), which carries no VAT (ibr-122-ae).
  if (!sellerVatRegistered && !new Decimal(doc.totals.tax).isZero()) {
    found.push(issue("SELLER_NOT_VAT_REGISTERED", "totals.tax", "This document charges VAT, but the business was not VAT registered on its date. Check the registration dates in your VAT settings, or set an e-invoicing start date after this document.", ["ibr-134-ae", "ibr-122-ae"], { target: "tax-settings" }));
  }
  // BTAE-04 has at most 6 decimals (ibr-002-ae) and must be a rate (ibr-159-ae).
  if (doc.fx && !new Decimal(doc.fx.rate || "0").gt(0)) {
    found.push(issue("EXCHANGE_RATE", "fx.rate", `The exchange rate to AED is too small for an e-invoice (${doc.currency}).`, ["ibr-002-ae", "ibr-159-ae"], { target: "document" }));
  }
  if (blank(doc.number) || (context.draftNumber && doc.number === context.draftNumber)) {
    found.push(issue("DOCUMENT_NUMBER", "number", "The document has no fiscal number yet (it still carries its draft reference).", ["ibr-002"], { target: "document" }));
  }
  if (doc.lines.length === 0) found.push(issue("DOCUMENT_LINES", "lines", "The document has no lines.", ["ibr-016"], { target: "document" }));
  if (doc.documentKind === "invoice") {
    if (!doc.payment) {
      found.push(paymentMeansIssue());
    } else if (doc.payment.meansCode === "30" && blank(doc.payment.accountId)) {
      found.push(paymentAccountIssue());
    }
  }
  if (doc.creditNote) {
    if (blank(doc.creditNote.reasonCode)) {
      found.push(lacks("reason", "CREDIT_REASON", "creditNote.reasonCode", "Choose a reason on the credit note.", ["ibr-158-ae", "ibr-001-ae"], { target: "document" }));
    } else if (!creditNoteReasons.has(doc.creditNote.reasonCode)) {
      // One code from the list: a combined or unknown value would be a second reason (ibr-198-ae) or an invalid one.
      found.push(issue("CREDIT_REASON", "creditNote.reasonCode", `Credit reason "${doc.creditNote.reasonCode}" is not one of the official reasons. Choose one on the credit note.`, ["ibr-001-ae", "ibr-198-ae"], { target: "document" }));
    }
    if (!doc.creditNote.precedingInvoice && doc.creditNote.reasonCode !== "VD") {
      found.push(issue("CREDIT_PRECEDING_INVOICE", "creditNote.precedingInvoice", "The credit note must reference the invoice it corrects.", ["ibr-055-ae"], { target: "document" }));
    }
    if (doc.creditNote.precedingInvoice && context.precedingEInvoiceStatus !== undefined
      && (context.precedingEInvoiceStatus === null || ["NotApplicable", "NeedsData", "Ready"].includes(context.precedingEInvoiceStatus))) {
      found.push(issue("CREDIT_PRECEDING_NOT_EINVOICED", "creditNote.precedingInvoice", context.precedingEInvoiceStatus === "NotApplicable"
        ? `${doc.creditNote.precedingInvoice.number} was not sent as an e-invoice.`
        : `Send ${doc.creditNote.precedingInvoice.number} first.`, ["ibg-03"], { target: "document" }, "warning"));
    }
  }
  // Documents calculated before category VAT (calculation version 1) can be
  // outside the ±0.02 tolerance of the standard-rate check.
  if (context.calculationVersion === 1) {
    for (const group of doc.vatBreakdown.filter((entry) => entry.category === "S" && entry.rate)) {
      const expected = new Decimal(group.taxableAmount).mul(group.rate!).div(100);
      if (expected.minus(group.taxAmount).abs().gt("0.02")) {
        found.push(issue("VAT_ROUNDING", "vatBreakdown", `VAT ${group.taxAmount} differs from ${expected.toFixed(2)} (5% of ${group.taxableAmount}) by more than 0.02: this document predates per-rate VAT. Use ${CANCEL_OR_CORRECT} on it to make a corrected copy.`, ["aligned-ibrp-s-09"], { target: "document" }));
      }
    }
  }
  return found;
}

export const hasBlockingIssues = (issues: readonly ReadinessIssue[]) => issues.some((entry) => entry.severity === "error");
