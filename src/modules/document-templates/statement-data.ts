import { formatAmount, formatMoney, getBusinessTodayIso } from "@/core/format";
import { isTrialBusiness } from "@/core/permissions/account-state";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { documentDates } from "@/modules/business-profile/document-dates";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { getCustomer } from "@/modules/customers/customer-service";
import { getCustomerAging, getCustomerStatement } from "@/modules/reports/customer-statement-service";
import type { AgingBuckets, StatementOptions } from "@/modules/reports/party-statement-service";
import { datesReversed, FROM_AFTER_TO } from "@/modules/reports/report-periods";
import { statementAgings, statementTotalsByCurrency, transactionName } from "@/modules/reports/statement-summary";
import { getSupplierAging, getSupplierStatement } from "@/modules/reports/supplier-statement-service";
import { formatPartyAddress } from "@/modules/shared/party-identity";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { printedBankDetails } from "./bank-details";
import { companyDetails } from "./company-details";
import type { ExtractedDocumentData } from "./document-data-extractor";
import type { DocumentTemplateData } from "./types";

export type StatementType = "customer-statement" | "supplier-statement";
export const isStatementType = (documentType: string): documentType is StatementType => documentType === "customer-statement" || documentType === "supplier-statement";

/** The period and currency of a statement from query parameters or a form (anything unusable is left out). */
export function statementOptions(input: { from?: unknown; to?: unknown; currency?: unknown }): StatementOptions {
  const date = (value: unknown) => (typeof value === "string" ? validIsoDate(value) : undefined);
  const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  return { fromDate: date(input.from), toDate: date(input.to), currencyCode: /^[A-Z]{3}$/.test(currency) ? currency : undefined };
}

/** The last day a statement covers: its end date, else today (a period that starts later: its first day), so later-dated documents wait. */
export function statementAsOf({ fromDate, toDate }: StatementOptions): string {
  const today = getBusinessTodayIso();
  return toDate || (fromDate && fromDate > today ? fromDate : today);
}

/** The same as a query string for a PDF link ("" when nothing is set). */
export function statementQuery({ fromDate, toDate, currencyCode }: StatementOptions): string {
  const query = new URLSearchParams();
  if (fromDate) query.set("from", fromDate);
  if (toDate) query.set("to", toDate);
  if (currencyCode) query.set("currency", currencyCode);
  return query.size ? `?${query}` : "";
}

function periodLabel({ fromDate, toDate }: StatementOptions, asOf: string, formatDate: (value: string) => string) {
  if (fromDate) return `${formatDate(fromDate)} – ${formatDate(asOf)}`;
  return `${toDate ? "Up" : "All transactions"} to ${formatDate(asOf)}`;
}

/** What a customer's or supplier's statement of account prints: its party's id is the document id. */
export function buildStatementData(businessId: string, userId: string, businessName: string, documentType: StatementType, partyId: string, options: StatementOptions = {}): ExtractedDocumentData {
  if (datesReversed({ dateFrom: options.fromDate ?? undefined, dateTo: options.toDate ?? undefined })) throw new Error(`${FROM_AFTER_TO}.`);
  const customer = documentType === "customer-statement";
  const party = customer ? getCustomer(businessId, userId, partyId) : getSupplier(businessId, userId, partyId);
  if (!party) throw new Error(customer ? "Customer not found" : "Supplier not found");

  const formatDate = documentDates(getBusinessDb(businessId, userId).sqlite);
  const asOf = statementAsOf(options);
  const rows = (customer ? getCustomerStatement : getSupplierStatement)(businessId, userId, partyId, { ...options, toDate: asOf });
  const agingFor = (currencyCode?: string): AgingBuckets => (customer ? getCustomerAging : getSupplierAging)(businessId, userId, partyId, asOf, currencyCode);
  const totals = statementTotalsByCurrency(rows);
  const agings = statementAgings(totals, agingFor, options.currencyCode ?? undefined);

  const currencies = agings.map((aging, index) => {
    const currencyCode = aging.currencyCode;
    const total = totals[index];
    const amount = (minor: number) => formatAmount(minor, currencyCode);
    const moved = (minor: number) => (minor ? amount(minor) : "");
    return {
      currencyCode,
      rows: rows.filter((row) => row.currency_code === currencyCode && total).map((row) => ({
        date: formatDate(row.date),
        transaction: transactionName(row.description),
        reference: row.reference || undefined,
        debit: moved(row.debit_minor),
        credit: moved(row.credit_minor),
        balance: amount(row.balanceMinor),
      })),
      debit: amount(total?.debitMinor ?? 0),
      credit: amount(total?.creditMinor ?? 0),
      balance: amount(total?.balanceMinor ?? 0),
      aging: [aging.currentMinor, aging.days30Minor, aging.days60Minor, aging.days90Minor, aging.days90PlusMinor, aging.totalMinor].map(amount),
    };
  });
  const balances = agings.map((aging, index) => ({ currencyCode: aging.currencyCode, minor: totals[index]?.balanceMinor ?? 0 }));
  // A single balance the other way round is a credit; several keep their sign.
  const inCredit = balances.length === 1 && balances[0].minor < 0;
  const balance = balances.map(({ currencyCode, minor }) => formatMoney(inCredit ? -minor : minor, currencyCode)).join("\n");
  // In one line, for an email: every currency, a credit named as one.
  const balanceText = balances.map(({ currencyCode, minor }) => `${formatMoney(Math.abs(minor), currencyCode)}${minor < 0 ? " in credit" : ""}`).join(", ");

  const profile = getBusinessProfile(businessId, userId);
  const title = customer ? "STATEMENT OF ACCOUNT" : "SUPPLIER STATEMENT";
  const data: DocumentTemplateData = {
    ...companyDetails(profile, businessName),
    invoiceTitle: title,
    invoiceNumber: "",
    invoiceDate: formatDate(asOf),
    references: [
      { label: "Period", value: periodLabel(options, asOf, formatDate) },
      { label: inCredit ? "Credit balance" : customer ? "Total due" : "Total payable", value: balance },
    ],
    customerLabel: customer ? "CUSTOMER" : "SUPPLIER",
    customerName: party.name,
    customerAddress: formatPartyAddress(party) || undefined,
    customerTrn: party.trn || undefined,
    customerEmail: party.email || undefined,
    customerPhone: party.phone || undefined,
    lines: [],
    subtotal: "",
    tax: "",
    total: balance,
    noThanks: !customer || undefined,
    trial: isTrialBusiness(businessId) || undefined,
    bank: printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, null, profile.legalName || profile.tradingName || businessName),
    statement: { currencies },
  };
  // The name as a file name: letters and digits of any script would break the download header, so only plain ones.
  const safeName = party.name.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  return {
    data,
    filename: `${["Statement", safeName, asOf].filter(Boolean).join("-")}.pdf`,
    number: "Statement",
    currency: agings[0].currencyCode,
    title,
    totalMinor: balances[0].minor,
    balanceText,
  };
}
