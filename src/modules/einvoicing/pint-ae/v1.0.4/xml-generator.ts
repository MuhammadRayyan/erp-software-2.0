import type { CanonicalDocument, CanonicalLine, CanonicalParty, CanonicalVat } from "@/modules/einvoicing/domain/canonical";

/**
 * UBL 2.1 Invoice / CreditNote for PINT AE 1.0.4, built only from the
 * canonical snapshot (plan principle 3). Element order follows the UBL 2.1
 * schema sequences. Rules learnt in the Phase 0 spike:
 * - every line carries a price AllowanceCharge with BaseAmount (ibr-126-ae);
 * - BTAE-13 is CommodityClassification/CommodityCode, the HS code an
 *   ItemClassificationCode with listID="HS", the service accounting code an
 *   AdditionalItemIdentification with schemeID="SAC";
 * - BTAE-10 (ItemPriceExtension/Amount) is the line amount including VAT,
 *   BTAE-08 its VAT; exempt (E) lines carry no line VAT (ibr-163-ae);
 * - discounts are line allowances with reason code 95.
 */
export const PINT_AE_104 = {
  version: "1.0.4",
  customizationId: "urn:peppol:pint:billing-1@ae-1",
  profileId: "urn:peppol:bis:billing",
} as const;

const NS = {
  invoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  creditNote: "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
};

export function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Characters XML 1.0 does not allow.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

type Attrs = Record<string, string | null | undefined>;

class XmlWriter {
  private parts: string[] = [];
  private depth = 0;

  private indent() {
    return "  ".repeat(this.depth);
  }

  private attrs(attrs?: Attrs) {
    if (!attrs) return "";
    return Object.entries(attrs)
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
      .join("");
  }

  open(name: string, attrs?: Attrs) {
    this.parts.push(`${this.indent()}<${name}${this.attrs(attrs)}>`);
    this.depth += 1;
  }

  close(name: string) {
    this.depth -= 1;
    this.parts.push(`${this.indent()}</${name}>`);
  }

  /** A text element; skipped when the value is empty. */
  leaf(name: string, value: string | null | undefined, attrs?: Attrs) {
    if (value === null || value === undefined || value === "") return;
    this.parts.push(`${this.indent()}<${name}${this.attrs(attrs)}>${escapeXml(value)}</${name}>`);
  }

  group(name: string, body: () => void, attrs?: Attrs) {
    this.open(name, attrs);
    body();
    this.close(name);
  }

  toString() {
    return `<?xml version="1.0" encoding="UTF-8"?>\n${this.parts.join("\n")}\n`;
  }
}

const AED = { currencyID: "AED" };

function writeTaxCategory(w: XmlWriter, element: "cac:TaxCategory" | "cac:ClassifiedTaxCategory", vat: CanonicalVat) {
  w.group(element, () => {
    w.leaf("cbc:ID", vat.category);
    if (vat.category !== "E" && vat.category !== "O") w.leaf("cbc:Percent", vat.rate ?? "0.00");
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
    if (party.identifier) w.group("cac:PartyIdentification", () => w.leaf("cbc:ID", party.identifier));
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

function writeLine(w: XmlWriter, doc: CanonicalDocument, line: CanonicalLine) {
  const isInvoice = doc.documentKind === "invoice";
  w.group(isInvoice ? "cac:InvoiceLine" : "cac:CreditNoteLine", () => {
    w.leaf("cbc:ID", line.id);
    w.leaf(isInvoice ? "cbc:InvoicedQuantity" : "cbc:CreditedQuantity", line.quantity, { unitCode: line.unitCode });
    w.leaf("cbc:LineExtensionAmount", line.netAmount, AED);
    if (line.allowance) {
      w.group("cac:AllowanceCharge", () => {
        w.leaf("cbc:ChargeIndicator", "false");
        w.leaf("cbc:AllowanceChargeReasonCode", line.allowance!.reasonCode);
        w.leaf("cbc:AllowanceChargeReason", line.allowance!.reason);
        w.leaf("cbc:Amount", line.allowance!.amount, AED);
      });
    }
    w.group("cac:Item", () => {
      w.leaf("cbc:Description", line.item.description);
      w.leaf("cbc:Name", line.item.name);
      if (line.item.sellerItemId) w.group("cac:SellersItemIdentification", () => w.leaf("cbc:ID", line.item.sellerItemId));
      if (line.item.serviceAccountingCode) {
        w.group("cac:AdditionalItemIdentification", () => w.leaf("cbc:ID", line.item.serviceAccountingCode, { schemeID: "SAC" }));
      }
      if (line.item.type) {
        w.group("cac:CommodityClassification", () => {
          w.leaf("cbc:CommodityCode", line.item.type);
          w.leaf("cbc:ItemClassificationCode", line.item.hsCode, { listID: "HS" });
        });
      }
      writeTaxCategory(w, "cac:ClassifiedTaxCategory", line.vat);
    });
    w.group("cac:Price", () => {
      w.leaf("cbc:PriceAmount", line.netPrice, AED);
      w.leaf("cbc:BaseQuantity", line.baseQuantity, { unitCode: line.unitCode });
      w.group("cac:AllowanceCharge", () => {
        w.leaf("cbc:ChargeIndicator", "false");
        w.leaf("cbc:Amount", "0.00", AED);
        w.leaf("cbc:BaseAmount", line.grossPrice, AED);
      });
    });
    w.group("cac:ItemPriceExtension", () => {
      w.leaf("cbc:Amount", line.lineAmountAed, AED);
      if (line.vat.category !== "E") w.group("cac:TaxTotal", () => w.leaf("cbc:TaxAmount", line.lineVatAed, AED));
    });
  });
}

/** Serialises a canonical document as PINT AE 1.0.4 UBL. */
export function generatePintAe104Xml(doc: CanonicalDocument): string {
  if (doc.currency !== "AED" || doc.fx) throw new Error("Foreign-currency e-invoices are not supported yet.");
  const isInvoice = doc.documentKind === "invoice";
  const root = isInvoice ? "Invoice" : "CreditNote";
  const w = new XmlWriter();
  w.open(root, { xmlns: isInvoice ? NS.invoice : NS.creditNote, "xmlns:cac": NS.cac, "xmlns:cbc": NS.cbc });
  w.leaf("cbc:CustomizationID", PINT_AE_104.customizationId);
  w.leaf("cbc:ProfileID", PINT_AE_104.profileId);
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
  w.leaf("cbc:BuyerReference", doc.buyerReference);
  if (doc.creditNote?.reasonCode) {
    w.group("cac:DiscrepancyResponse", () => w.leaf("cbc:ResponseCode", doc.creditNote!.reasonCode));
  }
  if (doc.orderReference) w.group("cac:OrderReference", () => w.leaf("cbc:ID", doc.orderReference));
  if (doc.creditNote?.precedingInvoice) {
    const preceding = doc.creditNote.precedingInvoice;
    w.group("cac:BillingReference", () => w.group("cac:InvoiceDocumentReference", () => {
      w.leaf("cbc:ID", preceding.number);
      w.leaf("cbc:IssueDate", preceding.issueDate);
    }));
  }
  writeParty(w, "cac:AccountingSupplierParty", doc.seller);
  writeParty(w, "cac:AccountingCustomerParty", doc.buyer);
  if (doc.payment) {
    w.group("cac:PaymentMeans", () => {
      w.leaf("cbc:PaymentMeansCode", doc.payment!.meansCode);
      w.leaf("cbc:PaymentID", doc.number);
      if (doc.payment!.accountId) {
        w.group("cac:PayeeFinancialAccount", () => {
          w.leaf("cbc:ID", doc.payment!.accountId);
          w.leaf("cbc:Name", doc.payment!.accountName);
        });
      }
    });
  }
  if (doc.paymentTerms) w.group("cac:PaymentTerms", () => w.leaf("cbc:Note", doc.paymentTerms!.slice(0, 1000)));
  // IBG-20: the discount on the total, one allowance per VAT category.
  for (const allowance of doc.allowances ?? []) {
    w.group("cac:AllowanceCharge", () => {
      w.leaf("cbc:ChargeIndicator", "false");
      w.leaf("cbc:AllowanceChargeReasonCode", allowance.reasonCode);
      w.leaf("cbc:AllowanceChargeReason", allowance.reason);
      w.leaf("cbc:Amount", allowance.amount, AED);
      // Allowance VAT category (ibt-95/96): a rate for every category but O, 0 for E (aligned-ibrp-e-06); no exemption reason.
      w.group("cac:TaxCategory", () => {
        w.leaf("cbc:ID", allowance.vat.category);
        if (allowance.vat.category !== "O") w.leaf("cbc:Percent", allowance.vat.category === "E" ? "0.00" : allowance.vat.rate ?? "0.00");
        w.group("cac:TaxScheme", () => w.leaf("cbc:ID", "VAT"));
      });
    });
  }
  w.group("cac:TaxTotal", () => {
    w.leaf("cbc:TaxAmount", doc.totals.tax, AED);
    for (const group of doc.vatBreakdown) {
      w.group("cac:TaxSubtotal", () => {
        w.leaf("cbc:TaxableAmount", group.taxableAmount, AED);
        w.leaf("cbc:TaxAmount", group.taxAmount, AED);
        writeTaxCategory(w, "cac:TaxCategory", group);
      });
    }
  });
  w.group("cac:LegalMonetaryTotal", () => {
    w.leaf("cbc:LineExtensionAmount", doc.totals.lineExtension, AED);
    w.leaf("cbc:TaxExclusiveAmount", doc.totals.taxExclusive, AED);
    w.leaf("cbc:TaxInclusiveAmount", doc.totals.taxInclusive, AED);
    if (doc.totals.allowanceTotal) w.leaf("cbc:AllowanceTotalAmount", doc.totals.allowanceTotal, AED);
    w.leaf("cbc:PayableAmount", doc.totals.payable, AED);
  });
  for (const line of doc.lines) writeLine(w, doc, line);
  w.close(root);
  return w.toString();
}
