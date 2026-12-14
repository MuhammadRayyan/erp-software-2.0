import "server-only";

import type Database from "better-sqlite3";
import {
  PURCHASE_ORDER_SIDE,
  getOrderInvoicing,
  listOrderInvoicingStatuses,
  orderInvoiceLinesInput,
  resyncOrderAfterEdit,
  syncOrderInvoicing,
  syncOrderOfInvoice,
  type OrderForInvoice,
  type OrderInvoiceChoice,
} from "@/modules/documents/engine/order-invoicing";

/**
 * Purchase orders on the shared order-invoicing rules (src/modules/documents/engine/order-invoicing.ts):
 * a PO is billed in parts by purchase invoices, closes when its posted bills cover it and reopens when they no longer do.
 */
type Sqlite = Database.Database;

export const getPurchaseOrderBilling = (sqlite: Sqlite, orderId: string) => getOrderInvoicing(sqlite, PURCHASE_ORDER_SIDE, orderId);
export const listPurchaseOrderBillingStatuses = (sqlite: Sqlite, orderIds: readonly string[]) => listOrderInvoicingStatuses(sqlite, PURCHASE_ORDER_SIDE, orderIds);
export const syncPurchaseOrderBilling = (sqlite: Sqlite, orderId: string | null | undefined) => syncOrderInvoicing(sqlite, PURCHASE_ORDER_SIDE, orderId);
export const syncPurchaseOrderOfBill = (sqlite: Sqlite, invoiceId: string | null | undefined) => syncOrderOfInvoice(sqlite, PURCHASE_ORDER_SIDE, invoiceId);
export const resyncPurchaseOrderAfterEdit = (sqlite: Sqlite, orderId: string) => resyncOrderAfterEdit(sqlite, PURCHASE_ORDER_SIDE, orderId);
export const purchaseOrderBillLinesInput = (sqlite: Sqlite, source: OrderForInvoice, choice: OrderInvoiceChoice) => orderInvoiceLinesInput(sqlite, PURCHASE_ORDER_SIDE, source, choice);
