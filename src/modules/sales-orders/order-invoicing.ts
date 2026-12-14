import "server-only";

import type Database from "better-sqlite3";
import {
  SALES_ORDER_SIDE,
  getOrderInvoicing as getInvoicing,
  listOrderInvoicingStatuses as listStatuses,
  orderInvoiceLinesInput as linesInput,
  resyncOrderAfterEdit,
  syncOrderInvoicing,
  syncOrderOfInvoice,
  type OrderForInvoice,
  type OrderInvoiceChoice,
} from "@/modules/documents/engine/order-invoicing";

/** Sales orders on the shared order-invoicing rules (src/modules/documents/engine/order-invoicing.ts). */
type Sqlite = Database.Database;
export type { OrderInvoiceChoice };

export const getOrderInvoicing = (sqlite: Sqlite, orderId: string) => getInvoicing(sqlite, SALES_ORDER_SIDE, orderId);
export const listOrderInvoicingStatuses = (sqlite: Sqlite, orderIds: readonly string[]) => listStatuses(sqlite, SALES_ORDER_SIDE, orderIds);
export const syncSalesOrderInvoicing = (sqlite: Sqlite, orderId: string | null | undefined) => syncOrderInvoicing(sqlite, SALES_ORDER_SIDE, orderId);
export const syncSalesOrderOfInvoice = (sqlite: Sqlite, invoiceId: string | null | undefined) => syncOrderOfInvoice(sqlite, SALES_ORDER_SIDE, invoiceId);
export const resyncSalesOrderAfterEdit = (sqlite: Sqlite, orderId: string) => resyncOrderAfterEdit(sqlite, SALES_ORDER_SIDE, orderId);
export const orderInvoiceLinesInput = (sqlite: Sqlite, source: OrderForInvoice, choice: OrderInvoiceChoice) => linesInput(sqlite, SALES_ORDER_SIDE, source, choice);
