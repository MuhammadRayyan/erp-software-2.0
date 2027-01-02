import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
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

type OpenBill = ReturnType<typeof listPurchaseInvoices>[number];
const isOpen = (invoice: OpenBill) => invoice.document_status === "posted" && invoice.balanceMinor > 0;

/** Open purchase invoices of one supplier as the form shows them; `own`: what the edited payment settles of them. */
function billOptions(businessId: string, userId: string, supplierId: string | undefined, minorUnitOf: (code: string) => number, own: ReadonlyMap<string, number> = new Map()) {
  if (!supplierId) return [];
  const open = listPurchaseInvoices(businessId, userId, { status: "payment:open", supplierId }).filter(isOpen);
  const invoices = settleableDocuments(open, () => listPurchaseInvoices(businessId, userId, { supplierId }), own);
  const cheques = listHeldCheques(businessId, userId, "purchase_invoice_id");
  return invoices.map((invoice) => ({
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
  }));
}

/** Those of another supplier, when one is chosen on the form. */
export function getOpenBillOptions(businessId: string, userId: string, supplierId: string) {
  assertMutationPermission(businessId, userId, "purchases", "view");
  return billOptions(businessId, userId, supplierId, getSettlementFormOptions(businessId, userId, "", null, true).minorUnitOf);
}

/** Everything the payment form chooses from; `record` when one is edited, `start`: the invoice or supplier a new one is opened from. */
export function getSupplierPaymentFormData(businessId: string, userId: string, baseCurrency: string, record?: PaymentRecord, start: { invoiceId?: string; supplierId?: string } = {}) {
  const payment = record?.payment;
  const { minorUnitOf, ...options } = getSettlementFormOptions(businessId, userId, baseCurrency, payment, true);
  const { sqlite } = getBusinessDb(businessId, userId);
  const supplierId = payment?.supplier_id ?? (start.invoiceId ? sqlite.prepare("SELECT supplier_id FROM purchase_invoices WHERE id = ?").pluck().get(start.invoiceId) as string | undefined : undefined) ?? start.supplierId;
  const suppliers = listAllSuppliers(businessId, userId).map(({ id, name, isActive }) => ({ id, name, isActive }));
  const inactive = new Set(suppliers.filter((supplier) => !supplier.isActive).map((supplier) => supplier.id));
  const own = payment ? ownShares(payment.document_status, record.allocations) : new Map<string, number>();
  return {
    ...options,
    minorUnitOf,
    editing: payment && moneyEditing(businessId, userId, supplierPaymentConfig, { ...payment, number: payment.payment_number }),
    // An inactive one can still be paid or pay what is open (`partyOptions`).
    suppliers,
    owing: inactive.size ? [...new Set(listPurchaseInvoices(businessId, userId, { status: "payment:open" }).filter((invoice) => inactive.has(invoice.supplier_id) && isOpen(invoice)).map((invoice) => invoice.supplier_id))] : [],
    invoices: billOptions(businessId, userId, supplierId, minorUnitOf, own),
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
