import type { CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { parseTransactionFlags, transactionFlagString } from "@/modules/einvoicing/domain/flags";
import type { NotApplicableCode } from "@/modules/einvoicing/domain/status";
import type { BuildContext } from "./build-canonical";

export type NotApplicable = { code: NotApplicableCode; reason: string };

/**
 * Why a posted document is not e-invoiced (status NotApplicable), or null.
 * - Out of scope for good: consumer (B2C) buyers; sales by a natural person
 *   who is not a Taxable Person (Ministerial Decision 243 of 2025 Art. 4(1)(h),
 *   as replaced by Ministerial Decision 269 of 2026); sales to a member of the
 *   seller's own Tax Group (Art. 4(1)(f): for 24 months from 1 Jan 2027).
 *   Checked 2026-12-23.
 * - `unsupported`: the document needs an e-invoice this app cannot make
 *   (transaction types other than an export, reverse charge on a sale, a
 *   foreign-currency document of a business whose books are not in AED). It is
 *   listed as "Can't be made here" and checked again by the refresh job.
 */
export function notApplicable(
  doc: { buyer: Pick<CanonicalDocument["buyer"], "partyKind">; seller: Pick<CanonicalDocument["seller"], "legalRegistration">; currency: string; fx: CanonicalDocument["fx"] },
  context: Pick<BuildContext, "sellerVatRegistered" | "transactionFlagsJson" | "lineVatCategories" | "buyerSameTaxGroup">,
): NotApplicable | null {
  if (doc.buyer.partyKind === "consumer") return { code: "consumer", reason: "Consumer (B2C) customer: no e-invoice is issued." };
  if (context.buyerSameTaxGroup) return { code: "excluded", reason: "Same tax group as the customer: no e-invoice is issued." };
  // Emirates ID or passport: the seller is an individual, not a licensed business.
  if (!context.sellerVatRegistered && ["EID", "PAS"].includes(doc.seller.legalRegistration?.type ?? "")) {
    return { code: "individual", reason: "No e-invoice needed: the seller is an individual who is not VAT registered." };
  }
  if (doc.currency !== "AED" && !doc.fx) {
    return { code: "unsupported", reason: `${doc.currency} documents need the books in AED, so that the AED amounts are known.` };
  }
  // Every transaction type but the export flag needs fields the app does not have (beneficiary, period, principal).
  const flags = parseTransactionFlags(context.transactionFlagsJson);
  if (transactionFlagString({ ...flags, export: false }) !== transactionFlagString({ ...parseTransactionFlags(null) })) {
    return { code: "unsupported", reason: `Special transaction types (flags ${transactionFlagString(flags)}).` };
  }
  if (context.lineVatCategories.some((category) => category === "reverse_charge" || category === "import")) {
    return { code: "unsupported", reason: "Reverse charge on a sale." };
  }
  return null;
}
