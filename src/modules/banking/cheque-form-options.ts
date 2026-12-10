import "server-only";
import { listBankAccounts } from "./bank-account-service";
import { listCustomers } from "@/modules/customers/customer-service";
import { listSuppliers } from "@/modules/suppliers/supplier-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import type { ChequeFormInvoice } from "./cheque-form";

/** Choices for the cheque form: active accounts and parties, and open invoices. */
export function loadChequeFormOptions(businessId: string, userId: string) {
  const bankAccounts = listBankAccounts(businessId, userId).filter((a) => a.is_active);
  const customers = listCustomers(businessId, userId).filter((c) => c.isActive);
  const suppliers = listSuppliers(businessId, userId).filter((s) => s.is_active);
  const invoices: ChequeFormInvoice[] = [
    ...listInvoices(businessId, userId, { status: "payment:open" })
      .filter((i) => i.documentStatus === "posted" && i.balanceMinor > 0)
      .map((i) => ({ id: i.id, number: i.invoiceNumber, direction: "receivable" as const, partyId: i.customerId, currencyCode: i.currencyCode, balanceMinor: i.balanceMinor })),
    ...listPurchaseInvoices(businessId, userId, { status: "payment:open" })
      .filter((i) => i.document_status === "posted" && i.balanceMinor > 0)
      .map((i) => ({ id: i.id, number: i.internal_number, direction: "payable" as const, partyId: i.supplier_id, currencyCode: i.currency_code, balanceMinor: i.balanceMinor })),
  ];
  return {
    bankAccounts: bankAccounts.map((a) => ({ id: a.id, name: a.name, currencyCode: a.currency_code })),
    customers: customers.map((c) => ({ id: c.id, name: c.name })),
    suppliers: suppliers.map((s) => ({ id: s.id, name: s.name })),
    invoices,
  };
}
