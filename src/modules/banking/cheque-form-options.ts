import "server-only";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { getBusinessDb } from "@/core/db/business";
import { moneyAccounts, startingAccount } from "./money-accounts";
import { listCustomers } from "@/modules/customers/customer-service";
import { listSuppliers } from "@/modules/suppliers/supplier-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import type { ChequeFormInvoice } from "./cheque-form";

/** Choices for the cheque form: accounts, active parties and open invoices. `kept`: the account of the cheque being edited. */
export function loadChequeFormOptions(businessId: string, userId: string, kept?: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const bankAccounts = moneyAccounts(sqlite, kept);
  const customers = listCustomers(businessId, userId).filter((c) => c.isActive);
  const suppliers = listSuppliers(businessId, userId).filter((s) => s.is_active);
  const invoices: ChequeFormInvoice[] = [
    ...listInvoices(businessId, userId, { status: "payment:open" })
      .filter((i) => i.documentStatus === "posted" && i.balanceMinor > 0)
      .map((i) => ({ id: i.id, number: i.invoiceNumber, direction: "receivable" as const, partyId: i.customerId, currencyCode: i.currencyCode, balanceMinor: i.balanceMinor })),
    ...listPurchaseInvoices(businessId, userId, { status: "payment:open" })
      .filter((i) => i.document_status === "posted" && i.balanceMinor > 0)
      .map((i) => ({ id: i.id, number: purchaseDocumentName({ supplierInvoiceNumber: i.supplier_invoice_number, internalNumber: i.internal_number }), direction: "payable" as const, partyId: i.supplier_id, currencyCode: i.currency_code, balanceMinor: i.balanceMinor })),
  ];
  return {
    bankAccounts,
    /** What a new cheque starts with. */
    startAccountIds: {
      receivable: startingAccount(sqlite, "cheque_received", { accounts: bankAccounts })?.id ?? "",
      payable: startingAccount(sqlite, "cheque_issued", { accounts: bankAccounts })?.id ?? "",
    },
    customers: customers.map((c) => ({ id: c.id, name: c.name })),
    suppliers: suppliers.map((s) => ({ id: s.id, name: s.name })),
    invoices,
  };
}
