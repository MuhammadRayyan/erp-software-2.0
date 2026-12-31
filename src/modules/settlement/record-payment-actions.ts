"use server";

import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { getBusinessTodayIso } from "@/core/format";
import { getBusinessDb } from "@/core/db/business";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { settlementAccounts, startingAccount, takesCurrency } from "@/modules/banking/money-accounts";
import { cashInHand } from "@/modules/banking/cash-in-hand";
import { listHeldCheques, type HeldCheque } from "@/modules/banking/invoice-cheques";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";

export type RecordPaymentKind = "receipt" | "payment";

export type RecordPaymentContext = {
  kind: RecordPaymentKind;
  documentId: string;
  documentNumber: string;
  partyId: string;
  partyName: string;
  currencyCode: string;
  minorUnit: number;
  baseCurrencyCode: string;
  baseMinorUnit: number;
  balanceMinor: number;
  /** Cheques that will settle it when they clear. */
  cheques: HeldCheque[];
  today: string;
  startAccountId: string;
  /** `currencyCode`: null in the business's own currency. */
  bankAccounts: { id: string; name: string; currencyCode: string | null }[];
  /** Of a payment: what is in each cash box (`cashInHand`). */
  cash: Record<string, number>;
  currency: DocumentCurrencyOption;
  /** Stored rates for the document currency. */
  rates: DocumentRateOption[];
};

/** Loads what the Record Payment sheet needs for one open sales or purchase invoice. */
export async function getRecordPaymentContextAction(
  businessId: string,
  kind: RecordPaymentKind,
  documentId: string,
): Promise<{ context?: RecordPaymentContext; error?: string }> {
  // A refusal (no permission, read-only account) comes back as `{ error }`.
  try {
    const { user } = await requirePermission(businessId, kind === "receipt" ? "sales" : "purchases", "create");
    const document = kind === "receipt"
      ? (() => {
          const record = getInvoice(businessId, user.id, documentId);
          return record && {
            number: record.invoice.invoiceNumber,
            partyId: record.customer.id,
            partyName: record.customer.name,
            currencyCode: record.invoice.currencyCode,
            status: record.invoice.documentStatus,
            balanceMinor: record.balanceMinor,
          };
        })()
      : (() => {
          const record = getPurchaseInvoice(businessId, user.id, documentId);
          return record && {
            number: purchaseDocumentName(record.invoice),
            partyId: record.supplier.id,
            partyName: record.supplier.name,
            currencyCode: record.invoice.currencyCode,
            status: record.invoice.documentStatus,
            balanceMinor: record.balanceMinor,
          };
        })();
    if (!document) return { error: "The document could not be found." };
    if (document.status !== "posted" || document.balanceMinor <= 0) {
      return { error: "This document has no open balance to settle." };
    }

    const settings = getCurrencySettings(businessId, user.id);
    const currency = settings.currencies.find((row) => row.code === document.currencyCode);
    // A foreign-currency bank account can only settle documents in its own currency.
    const { sqlite } = getBusinessDb(businessId, user.id);
    const bankAccounts = settlementAccounts(sqlite, null, true)
      .filter((row) => takesCurrency(row, document.currencyCode))
      .map(({ id, name, currencyCode }) => ({ id, currencyCode, name: currencyCode ? `${name} · ${currencyCode}` : name }));

    return {
      context: {
        kind,
        documentId,
        documentNumber: document.number,
        partyId: document.partyId,
        partyName: document.partyName,
        currencyCode: document.currencyCode,
        minorUnit: currency?.minor_unit ?? settings.base.minor_unit,
        baseCurrencyCode: settings.base.code,
        baseMinorUnit: settings.base.minor_unit,
        balanceMinor: document.balanceMinor,
        cheques: listHeldCheques(businessId, user.id, kind === "receipt" ? "sales_invoice_id" : "purchase_invoice_id", documentId).get(documentId) ?? [],
        today: getBusinessTodayIso(),
        startAccountId: startingAccount(sqlite, kind === "receipt" ? "receipt" : "supplier_payment", { currencyCode: document.currencyCode })?.ledgerId ?? "",
        bankAccounts,
        cash: kind === "payment" ? cashInHand(businessId, user.id) : {},
        currency: {
          code: document.currencyCode,
          name: currency?.name ?? document.currencyCode,
          minorUnit: currency?.minor_unit ?? settings.base.minor_unit,
        },
        rates: settings.rates
          .filter((rate) => rate.currency_code === document.currencyCode)
          .map((rate) => ({
            id: rate.id,
            currencyCode: rate.currency_code,
            rateDate: rate.rate_date,
            rateToBase: rate.rate_to_base,
            source: rate.source,
            sourceReference: rate.source_reference,
          })),
      },
    };
  } catch (error) {
    return { error: actionErrorMessage(error, "The payment could not be opened.") };
  }
}
