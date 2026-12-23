import type { CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { parseTransactionFlags, STANDARD_TRANSACTION, transactionFlagString } from "@/modules/einvoicing/domain/flags";
import { SUPPORTED_PREDEFINED_ENDPOINTS } from "@/modules/einvoicing/readiness/rules";
import type { BuildContext } from "./build-canonical";

/**
 * Why a posted document is not e-invoiced (status NotApplicable), or null.
 * Two kinds of reasons:
 * - out of scope for good: consumer (B2C) buyers, and sales by a natural
 *   person who is not a Taxable Person (Ministerial Decision 243 of 2025 Art.
 *   4(1)(h), as replaced by Ministerial Decision 269 of 2026; checked 2026-12-23);
 * - "Not supported yet" (Phase 1 limits, plan section 6): foreign currency
 *   (D5), transaction flags, reverse charge, exports and deemed supplies,
 *   businesses that are not VAT registered. These documents still need an
 *   e-invoice once the later phases support them; the register lists them.
 */
export function notApplicableReason(doc: CanonicalDocument, context: BuildContext): string | null {
  if (doc.buyer.partyKind === "consumer") return "Consumer (B2C) customer: no e-invoice is issued.";
  // Emirates ID or passport: the seller is an individual, not a licensed business.
  if (!context.sellerVatRegistered && ["EID", "PAS"].includes(doc.seller.legalRegistration?.type ?? "")) return "No e-invoice needed: the seller is an individual who is not VAT registered.";
  if (!context.sellerVatRegistered) return "Not supported yet: e-invoices for businesses that are not VAT registered.";
  if (doc.currency !== "AED") return `Not supported yet: ${doc.currency} documents (e-invoicing currently covers AED documents only).`;
  const flags = transactionFlagString(parseTransactionFlags(context.transactionFlagsJson));
  if (flags !== STANDARD_TRANSACTION) return `Not supported yet: special transaction types (flags ${flags}).`;
  if (context.lineVatCategories.some((category) => category === "reverse_charge" || category === "import")) {
    return "Not supported yet: reverse-charge lines.";
  }
  if (doc.buyer.address.countryCode && doc.buyer.address.countryCode !== "AE") return "Not supported yet: exports (customer outside the UAE).";
  const endpoint = doc.buyer.endpoint?.id;
  if (endpoint && /^99000000\d\d$/.test(endpoint) && !SUPPORTED_PREDEFINED_ENDPOINTS.has(endpoint)) {
    return "Not supported yet: exports and deemed supplies (predefined endpoints 9900000097 and 9900000099).";
  }
  return null;
}
