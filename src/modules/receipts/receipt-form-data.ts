import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { paidPart } from "@/modules/settlement/closed-rest";
import { listCustomers } from "@/modules/customers/customer-service";
import { listHeldCheques } from "@/modules/banking/invoice-cheques";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { listInvoices, listInvoicesForCustomer } from "@/modules/sales-invoices/invoice-service";
import { getSettlementFormOptions, ownShares, settleableDocuments, moneyEditing } from "@/modules/settlement/settlement-form-data";
import { receiptConfig, type getReceipt } from "./receipt-service";

type ReceiptRecord = NonNullable<ReturnType<typeof getReceipt>>;

type OpenInvoice = ReturnType<typeof listInvoices>[number];

/** Open invoices of one customer as the form shows them; `own`: what the edited receipt settles of them. */
function invoiceOptions(businessId: string, userId: string, customerId: string | undefined, minorUnitOf: (code: string) => number, own: ReadonlyMap<string, number> = new Map()) {
  if (!customerId) return [];
  const open = listInvoices(businessId, userId, { status: "payment:open", customerId }).filter(isOpen);
  const invoices = settleableDocuments(open, () => listInvoicesForCustomer(businessId, userId, customerId), own);
  const cheques = listHeldCheques(businessId, userId, "sales_invoice_id");
  return invoices.map((invoice) => ({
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
  }));
}
const isOpen = (invoice: OpenInvoice) => invoice.documentStatus === "posted" && invoice.balanceMinor > 0;

/** Those of another customer, when one is chosen on the form. */
export function getOpenInvoiceOptions(businessId: string, userId: string, customerId: string) {
  assertMutationPermission(businessId, userId, "sales", "view");
  return invoiceOptions(businessId, userId, customerId, getSettlementFormOptions(businessId, userId, "", null, true).minorUnitOf);
}

/** Everything the receipt form chooses from; `record` when one is edited, `start`: the invoice or customer a new one is opened from. */
export function getReceiptFormData(businessId: string, userId: string, baseCurrency: string, record?: ReceiptRecord, start: { invoiceId?: string; customerId?: string } = {}) {
  const receipt = record?.receipt;
  const { minorUnitOf, ...options } = getSettlementFormOptions(businessId, userId, baseCurrency, receipt, true);
  const { sqlite } = getBusinessDb(businessId, userId);
  const customerId = receipt?.customer_id ?? (start.invoiceId ? sqlite.prepare("SELECT customer_id FROM sales_invoices WHERE id = ?").pluck().get(start.invoiceId) as string | undefined : undefined) ?? start.customerId;
  const customers = listCustomers(businessId, userId, true).map(({ id, name, isActive }) => ({ id, name, isActive }));
  const inactive = new Set(customers.filter((customer) => !customer.isActive).map((customer) => customer.id));
  const own = receipt ? ownShares(receipt.document_status, record.allocations) : new Map<string, number>();
  return {
    ...options,
    minorUnitOf,
    editing: receipt && moneyEditing(businessId, userId, receiptConfig, { ...receipt, number: receipt.receipt_number }),
    // An inactive one can still be paid or pay what is open (`partyOptions`).
    customers,
    owing: inactive.size ? [...new Set(listInvoices(businessId, userId, { status: "payment:open" }).filter((invoice) => inactive.has(invoice.customerId) && isOpen(invoice)).map((invoice) => invoice.customerId))] : [],
    invoices: invoiceOptions(businessId, userId, customerId, minorUnitOf, own),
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
