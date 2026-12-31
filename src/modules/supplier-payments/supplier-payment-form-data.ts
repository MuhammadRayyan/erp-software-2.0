import "server-only";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { paidPart } from "@/modules/settlement/closed-rest";
import { listHeldCheques } from "@/modules/banking/invoice-cheques";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { getSettlementFormOptions, ownShares, settleableDocuments, moneyEditing } from "@/modules/settlement/settlement-form-data";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { supplierPaymentConfig, type getSupplierPayment } from "./supplier-payment-service";

type PaymentRecord = NonNullable<ReturnType<typeof getSupplierPayment>>;

/** Everything the payment form chooses from; `record` when one is edited. */
export function getSupplierPaymentFormData(businessId: string, userId: string, baseCurrency: string, record?: PaymentRecord) {
  const payment = record?.payment;
  const { minorUnitOf, ...options } = getSettlementFormOptions(businessId, userId, baseCurrency, payment, true);
  const open = listPurchaseInvoices(businessId, userId, { status: "payment:open" }).filter((invoice) => invoice.document_status === "posted" && invoice.balanceMinor > 0);
  const own = payment ? ownShares(payment.document_status, record.allocations) : new Map<string, number>();
  const invoices = settleableDocuments(open, () => listPurchaseInvoices(businessId, userId, { supplierId: payment!.supplier_id }), own);
  const cheques = listHeldCheques(businessId, userId, "purchase_invoice_id");
  return {
    ...options,
    minorUnitOf,
    editing: payment && moneyEditing(businessId, userId, supplierPaymentConfig, { ...payment, number: payment.payment_number }),
    // An inactive one can still be paid or pay what is open (`partyOptions`).
    suppliers: listAllSuppliers(businessId, userId).map(({ id, name, isActive }) => ({ id, name, isActive })),
    invoices: invoices.map((invoice) => ({
      id: invoice.id,
      name: purchaseDocumentName({ supplierInvoiceNumber: invoice.supplier_invoice_number, internalNumber: invoice.internal_number }),
      supplierId: invoice.supplier_id,
      invoiceDate: invoice.invoice_date,
      dueDate: invoice.due_date,
      totalMinor: invoice.total_minor,
      balanceMinor: invoice.balanceMinor,
      currencyCode: invoice.currency_code,
      minorUnit: minorUnitOf(invoice.currency_code),
      note: [ownPurchaseNumber({ supplierInvoiceNumber: invoice.supplier_invoice_number, internalNumber: invoice.internal_number }) ?? "", invoice.order_number ?? ""].filter(Boolean).join(" · ") || undefined,
      cheques: cheques.get(invoice.id),
    })),
    formExtras: getDocumentFormExtras(businessId, userId, "supplier-payment", payment?.id),
  };
}

/** A payment as the form's starting values. */
export function supplierPaymentToInput({ payment, allocations }: PaymentRecord, minorUnit: number, baseMinorUnit = 2) {
  return {
    supplierId: payment.supplier_id,
    date: payment.date,
    bankAccountId: payment.bank_account_id,
    amount: minorToCurrencyInput(payment.amount_minor, minorUnit),
    currencyCode: payment.currency_code,
    exchangeRateToBase: payment.exchange_rate_to_base,
    exchangeRateDate: payment.exchange_rate_date,
    exchangeRateSource: payment.exchange_rate_source as "Base" | "Manual" | "CBUAE" | "Typed",
    // Typed from the bank statement it stands on the form as it was typed; else it follows from the rate.
    bankAmount: payment.exchange_rate_source === "Typed" ? minorToCurrencyInput(payment.base_amount_minor, baseMinorUnit) : "",
    closeAs: payment.closed_as ?? "" as const,
    reference: payment.reference ?? "",
    description: payment.description ?? "",
    allocations: allocations.map((row) => ({ invoiceId: row.invoice_id, amount: minorToCurrencyInput(paidPart(payment, row), minorUnit) })),
  };
}
