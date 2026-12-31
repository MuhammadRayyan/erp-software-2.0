import "server-only";
import { paidPart } from "@/modules/settlement/closed-rest";
import { listCustomers } from "@/modules/customers/customer-service";
import { listHeldCheques } from "@/modules/banking/invoice-cheques";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { listInvoices, listInvoicesForCustomer } from "@/modules/sales-invoices/invoice-service";
import { getSettlementFormOptions, ownShares, settleableDocuments, moneyEditing } from "@/modules/settlement/settlement-form-data";
import { receiptConfig, type getReceipt } from "./receipt-service";

type ReceiptRecord = NonNullable<ReturnType<typeof getReceipt>>;

/** Everything the receipt form chooses from; `record` when one is edited. */
export function getReceiptFormData(businessId: string, userId: string, baseCurrency: string, record?: ReceiptRecord) {
  const receipt = record?.receipt;
  const { minorUnitOf, ...options } = getSettlementFormOptions(businessId, userId, baseCurrency, receipt, true);
  const open = listInvoices(businessId, userId, { status: "payment:open" }).filter((invoice) => invoice.documentStatus === "posted" && invoice.balanceMinor > 0);
  const own = receipt ? ownShares(receipt.document_status, record.allocations) : new Map<string, number>();
  const invoices = settleableDocuments(open, () => listInvoicesForCustomer(businessId, userId, receipt!.customer_id), own);
  const cheques = listHeldCheques(businessId, userId, "sales_invoice_id");
  return {
    ...options,
    minorUnitOf,
    editing: receipt && moneyEditing(businessId, userId, receiptConfig, { ...receipt, number: receipt.receipt_number }),
    // An inactive one can still be paid or pay what is open (`partyOptions`).
    customers: listCustomers(businessId, userId, true).map(({ id, name, isActive }) => ({ id, name, isActive })),
    invoices: invoices.map((invoice) => ({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      customerId: invoice.customerId,
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      totalMinor: invoice.totalMinor,
      balanceMinor: invoice.balanceMinor,
      currencyCode: invoice.currencyCode,
      minorUnit: minorUnitOf(invoice.currencyCode),
      note: [invoice.reference ? `PO ${invoice.reference}` : "", invoice.orderNumber ?? ""].filter(Boolean).join(" · ") || undefined,
      cheques: cheques.get(invoice.id),
    })),
    formExtras: getDocumentFormExtras(businessId, userId, "sales-receipt", receipt?.id),
  };
}

/** A receipt as the form's starting values. */
export function receiptToInput({ receipt, allocations }: ReceiptRecord, minorUnit: number, baseMinorUnit = 2) {
  return {
    customerId: receipt.customer_id,
    date: receipt.date,
    bankAccountId: receipt.bank_account_id,
    amount: minorToCurrencyInput(receipt.amount_minor, minorUnit),
    currencyCode: receipt.currency_code,
    exchangeRateToBase: receipt.exchange_rate_to_base,
    exchangeRateDate: receipt.exchange_rate_date,
    exchangeRateSource: receipt.exchange_rate_source as "Base" | "Manual" | "CBUAE" | "Typed",
    // Typed from the bank statement it stands on the form as it was typed; else it follows from the rate.
    bankAmount: receipt.exchange_rate_source === "Typed" ? minorToCurrencyInput(receipt.base_amount_minor, baseMinorUnit) : "",
    closeAs: receipt.closed_as ?? "" as const,
    reference: receipt.reference ?? "",
    description: receipt.description ?? "",
    allocations: allocations.map((row) => ({ invoiceId: row.invoice_id, amount: minorToCurrencyInput(paidPart(receipt, row), minorUnit) })),
  };
}
