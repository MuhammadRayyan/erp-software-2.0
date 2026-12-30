import Decimal from "decimal.js";
import type { CanonicalAddress, CanonicalDocument, CanonicalLine, CanonicalParty, CanonicalVat } from "@/modules/einvoicing/domain/canonical";
import { isExemptOrOutOfScope } from "@/modules/einvoicing/domain/document-type";
import { truncateText } from "@/modules/einvoicing/domain/text";
import { UBL_NAMESPACES, XmlWriter } from "../xml-writer";

/**
 * UBL 2.1 Invoice / CreditNote for PINT AE 1.0.5 (released 2026-11-17),
 * built only from the canonical snapshot (plan principle 3). Element order
 * follows the UBL 2.1 schema sequences.
 *
 * Carried over from 1.0.4 (Phase 0 spike):
 * - every line carries a price AllowanceCharge with BaseAmount (ibr-126-ae);
 * - BTAE-13 is CommodityClassification/CommodityCode, the HS code an
 *   ItemClassificationCode with listID="HS", the service accounting code an
 *   AdditionalItemIdentification with schemeID="SAC" (optional since 1.0.5);
 * - BTAE-10 (ItemPriceExtension/Amount) is the line amount including VAT,
 *   BTAE-08 its VAT; exempt (E) lines carry no line VAT (ibr-163-ae; BTAE-08
 *   is 0..1 in 1.0.5, the group IBG-39 1..1);
 * - discounts are line allowances with reason code 95; the discount on the
 *   total is one document level allowance per VAT category (IBG-20), whose
 *   VAT category code IBT-095 is always present (1..1 in 1.0.5).
 *
 * New in 1.0.5:
 * - an exempt (E) document level allowance carries the VAT exemption reason
 *   code IBT-196 (ibr-168-ae now tests it instead of the allowance reason code);
 * - exactly one credit note reason code BTAE-03 (ibr-198-ae);
 * - IBT-022 note (the invoice subject or the credit note reason text) and the
 *   payee bank's SWIFT/BIC (IBT-086) when known.
 * - Frequency of billing would go to IBT-008 (InvoicePeriod/DescriptionCode,
 *   BTAE-06 was removed); continuous supplies are not supported yet, so it is
 *   never emitted.
 *
 * More cases (23 Dec 2026; each checked against the 1.0.5 Schematron):
 * - a seller that is not VAT registered: no VAT PartyTaxScheme, but one with
 *   its TIN and tax scheme TAX (IBT-032; ibr-148-ae, ibr-177-ae);
 * - foreign currency: TaxCurrencyCode AED, TaxExchangeRate (BTAE-04), a second
 *   TaxTotal with the AED VAT (IBT-111) and the AED total as an
 *   AdditionalDocumentReference (ibr-153-ae, ibr-159-ae, ibr-175-ae). Amounts
 *   are in the document currency, except ItemPriceExtension, which stays AED.
 *   In UBL 2.1 TaxExchangeRate follows AllowanceCharge in an Invoice and
 *   precedes it in a CreditNote;
 * - exports: the deliver-to address (IBG-15; ibr-152-ae);
 * - a part invoice names the earlier invoices of its order (IBG-03).
 * AED documents without these come out byte for byte as before.
 */
const PINT_AE_105 = {
  version: "1.0.5",
  customizationId: "urn:peppol:pint:billing-1@ae-1",
  profileId: "urn:peppol:bis:billing",
} as const;

const NS = UBL_NAMESPACES;
const AED = { currencyID: "AED" };
/** Zero with the decimals the document's amounts use ("0.00", "0", "0.000"). */
const zeroLike = (amount: string) => new Decimal(0).toFixed(amount.includes(".") ? amount.length - amount.indexOf(".") - 1 : 0);
/** IBT-020 is free text; receivers commonly cap it, the PDF keeps the full terms. */
const PAYMENT_TERMS_MAX = 1000;

function writeTaxCategory(w: XmlWriter, element: "cac:TaxCategory" | "cac:ClassifiedTaxCategory", vat: CanonicalVat) {
  w.group(element, () => {
    w.leaf("cbc:ID", vat.category);
    if (!isExemptOrOutOfScope(vat.category)) w.leaf("cbc:Percent", vat.rate ?? "0.00");
    if (vat.category === "E") {
      w.leaf("cbc:TaxExemptionReasonCode", vat.exemptionReasonCode);
      w.leaf("cbc:TaxExemptionReason", vat.exemptionReason);
    }
    w.group("cac:TaxScheme", () => w.leaf("cbc:ID", "VAT"));
  });
}

/** IBT-095..IBT-098 / IBT-196: a rate for every category but O (0 for E, aligned-ibrp-e-06), and the exemption reason for E (ibr-168-ae). */
function writeAllowanceTaxCategory(w: XmlWriter, vat: CanonicalVat) {
  w.group("cac:TaxCategory", () => {
    w.leaf("cbc:ID", vat.category);
    if (vat.category !== "O") w.leaf("cbc:Percent", vat.category === "E" ? "0.00" : vat.rate ?? "0.00");
    if (vat.category === "E") {
      w.leaf("cbc:TaxExemptionReasonCode", vat.exemptionReasonCode);
      w.leaf("cbc:TaxExemptionReason", vat.exemptionReason);
    }
    w.group("cac:TaxScheme", () => w.leaf("cbc:ID", "VAT"));
  });
}

function writeParty(w: XmlWriter, wrapper: "cac:AccountingSupplierParty" | "cac:AccountingCustomerParty", party: CanonicalParty) {
  w.group(wrapper, () => w.group("cac:Party", () => {
    if (party.endpoint) w.leaf("cbc:EndpointID", party.endpoint.id, { schemeID: party.endpoint.scheme });
    if (party.identifier) w.group("cac:PartyIdentification", () => w.leaf("cbc:ID", party.identifier, party.identifierScheme ? { schemeID: party.identifierScheme } : undefined));
    if (party.tradingName) w.group("cac:PartyName", () => w.leaf("cbc:Name", party.tradingName));
    w.group("cac:PostalAddress", () => {
      w.leaf("cbc:StreetName", party.address.line1);
      w.leaf("cbc:AdditionalStreetName", party.address.line2);
      w.leaf("cbc:CityName", party.address.city);
      w.leaf("cbc:PostalZone", party.address.postalCode);
      w.leaf("cbc:CountrySubentity", party.address.subdivision);
      w.group("cac:Country", () => w.leaf("cbc:IdentificationCode", party.address.countryCode));
    });
    if (party.trn) {
      w.group("cac:PartyTaxScheme", () => {
        w.leaf("cbc:CompanyID", party.trn);
        w.group("cac:TaxScheme", () => w.leaf("cbc:ID", "VAT"));
      });
    }
    // IBT-032: the TIN of a seller that is not VAT registered. The syntax page says "Use TAX code".
    if (party.taxRegistrationId) {
      w.group("cac:PartyTaxScheme", () => {
        w.leaf("cbc:CompanyID", party.taxRegistrationId);
        w.group("cac:TaxScheme", () => w.leaf("cbc:ID", "TAX"));
      });
    }
    w.group("cac:PartyLegalEntity", () => {
      w.leaf("cbc:RegistrationName", party.legalName);
      if (party.legalRegistration) {
        w.leaf("cbc:CompanyID", party.legalRegistration.id, {
          schemeAgencyID: party.legalRegistration.type,
          schemeAgencyName: party.legalRegistration.type === "PAS"
            ? party.legalRegistration.authority?.trim().toUpperCase()
            : party.legalRegistration.authority,
        });
      }
    });
  }));
}

/** IBG-13 / IBG-15: where the goods or services go. */
function writeDelivery(w: XmlWriter, address: CanonicalAddress) {
  w.group("cac:Delivery", () => w.group("cac:DeliveryLocation", () => w.group("cac:Address", () => {
    w.leaf("cbc:StreetName", address.line1);
    w.leaf("cbc:AdditionalStreetName", address.line2);
    w.leaf("cbc:CityName", address.city);
    w.leaf("cbc:PostalZone", address.postalCode);
    w.leaf("cbc:CountrySubentity", address.subdivision);
    w.group("cac:Country", () => w.leaf("cbc:IdentificationCode", address.countryCode));
  })));
}

function writeLine(w: XmlWriter, doc: CanonicalDocument, line: CanonicalLine) {
  const isInvoice = doc.documentKind === "invoice";
  const CUR = { currencyID: doc.currency };
  w.group(isInvoice ? "cac:InvoiceLine" : "cac:CreditNoteLine", () => {
    w.leaf("cbc:ID", line.id);
    w.leaf(isInvoice ? "cbc:InvoicedQuantity" : "cbc:CreditedQuantity", line.quantity, { unitCode: line.unitCode });
    w.leaf("cbc:LineExtensionAmount", line.netAmount, CUR);
    if (line.allowance) {
      w.group("cac:AllowanceCharge", () => {
        w.leaf("cbc:ChargeIndicator", "false");
        w.leaf("cbc:AllowanceChargeReasonCode", line.allowance!.reasonCode);
        w.leaf("cbc:AllowanceChargeReason", line.allowance!.reason);
        w.leaf("cbc:Amount", line.allowance!.amount, CUR);
      });
    }
    w.group("cac:Item", () => {
      w.leaf("cbc:Description", line.item.description);
      w.leaf("cbc:Name", line.item.name);
      if (line.item.sellerItemId) w.group("cac:SellersItemIdentification", () => w.leaf("cbc:ID", line.item.sellerItemId));
      if (line.item.serviceAccountingCode) {
        w.group("cac:AdditionalItemIdentification", () => w.leaf("cbc:ID", line.item.serviceAccountingCode, { schemeID: "SAC" }));
      }
      // "Goods" or "both" asks for an HS code (ibr-184-ae, ibr-186-ae); both are optional, so without the code neither is sent.
      if (line.item.type && (line.item.type === "S" || line.item.hsCode)) {
        w.group("cac:CommodityClassification", () => {
          w.leaf("cbc:CommodityCode", line.item.type);
          w.leaf("cbc:ItemClassificationCode", line.item.hsCode, { listID: "HS" });
        });
      }
      writeTaxCategory(w, "cac:ClassifiedTaxCategory", line.vat);
    });
    w.group("cac:Price", () => {
      w.leaf("cbc:PriceAmount", line.netPrice, CUR);
      w.leaf("cbc:BaseQuantity", line.baseQuantity, { unitCode: line.unitCode });
      w.group("cac:AllowanceCharge", () => {
        w.leaf("cbc:ChargeIndicator", "false");
        w.leaf("cbc:Amount", zeroLike(line.netAmount), CUR);
        w.leaf("cbc:BaseAmount", line.grossPrice, CUR);
      });
    });
    w.group("cac:ItemPriceExtension", () => {
      w.leaf("cbc:Amount", line.lineAmountAed, AED);
      if (line.vat.category !== "E") w.group("cac:TaxTotal", () => w.leaf("cbc:TaxAmount", line.lineVatAed, AED));
    });
  });
}

/** Serialises a canonical document as PINT AE 1.0.5 UBL. */
export function generatePintAe105Xml(doc: CanonicalDocument): string {
  const foreign = doc.currency !== "AED";
  if (foreign && !doc.fx) throw new Error(`A ${doc.currency} e-invoice needs its AED amounts and exchange rate.`);
  const fx = foreign ? doc.fx : null;
  const CUR = { currencyID: doc.currency };
  const isInvoice = doc.documentKind === "invoice";
  const root = isInvoice ? "Invoice" : "CreditNote";
  const w = new XmlWriter();
  w.open(root, { xmlns: isInvoice ? NS.invoice : NS.creditNote, "xmlns:cac": NS.cac, "xmlns:cbc": NS.cbc });
  w.leaf("cbc:CustomizationID", PINT_AE_105.customizationId);
  w.leaf("cbc:ProfileID", PINT_AE_105.profileId);
  w.leaf("cbc:ProfileExecutionID", doc.transactionFlags);
  w.leaf("cbc:ID", doc.number);
  w.leaf("cbc:UUID", doc.uuid);
  w.leaf("cbc:IssueDate", doc.issueDate);
  if (isInvoice) {
    w.leaf("cbc:DueDate", doc.dueDate);
    w.leaf("cbc:InvoiceTypeCode", doc.typeCode);
    w.leaf("cbc:Note", doc.note);
    w.leaf("cbc:TaxPointDate", doc.vatPointDate);
  } else {
    w.leaf("cbc:CreditNoteTypeCode", doc.typeCode);
    w.leaf("cbc:Note", doc.note);
  }
  w.leaf("cbc:DocumentCurrencyCode", doc.currency);
  if (fx) w.leaf("cbc:TaxCurrencyCode", doc.taxCurrency);
  w.leaf("cbc:BuyerReference", doc.buyerReference);
  // BTAE-03: exactly one reason code (ibr-198-ae).
  if (doc.creditNote?.reasonCode) {
    w.group("cac:DiscrepancyResponse", () => w.leaf("cbc:ResponseCode", doc.creditNote!.reasonCode));
  }
  if (doc.orderReference) w.group("cac:OrderReference", () => w.leaf("cbc:ID", doc.orderReference));
  // IBG-03: the invoice a credit note corrects, or the earlier invoices of the same order.
  const preceding = doc.creditNote?.precedingInvoice ? [doc.creditNote.precedingInvoice] : isInvoice ? doc.precedingInvoices ?? [] : [];
  for (const invoice of preceding) {
    w.group("cac:BillingReference", () => w.group("cac:InvoiceDocumentReference", () => {
      w.leaf("cbc:ID", invoice.number);
      w.leaf("cbc:IssueDate", invoice.issueDate);
    }));
  }
  // The total including VAT in AED (ibr-175-ae).
  if (fx) {
    w.group("cac:AdditionalDocumentReference", () => {
      w.leaf("cbc:ID", "AED");
      w.leaf("cbc:DocumentTypeCode", "aedtotal-incl-vat");
      w.leaf("cbc:DocumentDescription", fx.totalAmountAed);
    });
  }
  writeParty(w, "cac:AccountingSupplierParty", doc.seller);
  writeParty(w, "cac:AccountingCustomerParty", doc.buyer);
  if (doc.delivery) writeDelivery(w, doc.delivery);
  if (doc.payment) {
    const payment = doc.payment;
    w.group("cac:PaymentMeans", () => {
      w.leaf("cbc:PaymentMeansCode", payment.meansCode);
      w.leaf("cbc:PaymentID", doc.number);
      if (payment.accountId) {
        w.group("cac:PayeeFinancialAccount", () => {
          w.leaf("cbc:ID", payment.accountId);
          w.leaf("cbc:Name", payment.accountName);
          if (payment.financialInstitutionId) {
            w.group("cac:FinancialInstitutionBranch", () => w.leaf("cbc:ID", payment.financialInstitutionId));
          }
        });
      }
    });
  }
  if (doc.paymentTerms) w.group("cac:PaymentTerms", () => w.leaf("cbc:Note", truncateText(doc.paymentTerms!, PAYMENT_TERMS_MAX)));
  // BTAE-04: document currency to AED (ibr-153-ae, ibr-159-ae).
  const writeExchangeRate = () => {
    if (!fx) return;
    w.group("cac:TaxExchangeRate", () => {
      w.leaf("cbc:SourceCurrencyCode", doc.currency);
      w.leaf("cbc:TargetCurrencyCode", doc.taxCurrency);
      w.leaf("cbc:CalculationRate", fx.rate);
    });
  };
  // UBL 2.1 sequence: a CreditNote has TaxExchangeRate before AllowanceCharge, an Invoice after it.
  if (!isInvoice) writeExchangeRate();
  // IBG-20: the discount on the total, one allowance per VAT category.
  for (const allowance of doc.allowances ?? []) {
    w.group("cac:AllowanceCharge", () => {
      w.leaf("cbc:ChargeIndicator", "false");
      w.leaf("cbc:AllowanceChargeReasonCode", allowance.reasonCode);
      w.leaf("cbc:AllowanceChargeReason", allowance.reason);
      w.leaf("cbc:Amount", allowance.amount, CUR);
      writeAllowanceTaxCategory(w, allowance.vat);
    });
  }
  if (isInvoice) writeExchangeRate();
  w.group("cac:TaxTotal", () => {
    w.leaf("cbc:TaxAmount", doc.totals.tax, CUR);
    for (const group of doc.vatBreakdown) {
      w.group("cac:TaxSubtotal", () => {
        w.leaf("cbc:TaxableAmount", group.taxableAmount, CUR);
        w.leaf("cbc:TaxAmount", group.taxAmount, CUR);
        writeTaxCategory(w, "cac:TaxCategory", group);
      });
    }
  });
  // IBT-111: the VAT total in AED, alone in a second TaxTotal (ibr-084, ibr-175-ae).
  if (fx) w.group("cac:TaxTotal", () => w.leaf("cbc:TaxAmount", fx.taxAmountAed, AED));
  w.group("cac:LegalMonetaryTotal", () => {
    w.leaf("cbc:LineExtensionAmount", doc.totals.lineExtension, CUR);
    w.leaf("cbc:TaxExclusiveAmount", doc.totals.taxExclusive, CUR);
    w.leaf("cbc:TaxInclusiveAmount", doc.totals.taxInclusive, CUR);
    if (doc.totals.allowanceTotal) w.leaf("cbc:AllowanceTotalAmount", doc.totals.allowanceTotal, CUR);
    w.leaf("cbc:PayableAmount", doc.totals.payable, CUR);
  });
  for (const line of doc.lines) writeLine(w, doc, line);
  w.close(root);
  return w.toString();
}
