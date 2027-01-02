import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { defaultInvoiceLineAccountId, withLineAccount } from "@/modules/documents/engine/document-action-helpers";
import { rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { assertCanBeInvoiced } from "@/modules/documents/engine/invoice-deliveries";
import { invoiceLinesFromDelivery } from "@/modules/documents/engine/invoice-from-delivery";
import { invoiceJob, knownOf, purchaseInvoiceLinks } from "@/modules/documents/engine/job-documents";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { liveOrderOfQuote, PURCHASE_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { getBaseCurrency, partyStartCurrency } from "@/modules/currency/currency";
import { getGoodsReceipt } from "@/modules/inventory/goods-receipt-service";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { getPurchaseQuote } from "@/modules/purchase-quotes/purchase-quote-service";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import type { PurchaseInvoiceInput } from "./purchase-invoice-input";

type ReceiptLine = {
  item_id: string | null;
  description: string;
  description_rich: string | null;
  quantity_micros: number;
  unit_cost_minor: number;
  project_id: string | null;
  purchase_order_line_id: string | null;
  customFields?: Record<string, string>;
};

/**
 * A new purchase invoice for goods already received, as bill form input
 * (nothing is saved until the supplier's invoice number is entered). A receipt
 * holds no price, only a cost in the base currency before VAT, so a line that
 * is on neither its order nor its quote starts at that cost; where that is no
 * price, at the item's purchase price, and in another currency at 0.00.
 */
export function goodsReceiptBillInput(businessId: string, userId: string, receiptId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { number } = assertCanBeInvoiced(sqlite, PURCHASE_FULFILMENT, receiptId);
  const { receipt, lines } = getGoodsReceipt(businessId, userId, receiptId)!;
  const supplier = sqlite.prepare("SELECT id, default_currency_code AS currencyCode FROM suppliers WHERE id = ?").get(receipt.supplier_id) as { id: string; currencyCode: string | null };

  const quoteId = String(receipt.purchase_quote_id ?? "");
  // Made from the quote, and the order came later: the bill is that order's.
  const ofQuote = receipt.purchase_order_id ? null : liveOrderOfQuote(sqlite, PURCHASE_ORDER_SIDE, quoteId, supplier.id);
  const orderId = receipt.purchase_order_id ?? ofQuote?.orderId;
  const order = orderId ? getPurchaseOrder(businessId, userId, String(orderId)) : null;
  const quote = !order && quoteId ? getPurchaseQuote(businessId, userId, quoteId) : null;
  const header = order?.order ?? quote?.quote ?? null;
  const base = getBaseCurrency(sqlite);
  const currencyCode = header?.currencyCode ?? partyStartCurrency(sqlite, supplier.currencyCode);
  const projectId = String(receipt.project_id ?? "");

  // The receipt's cost is a net amount in the base currency: only then is it also the line's price.
  const isPrice = currencyCode === base.code && !header?.amountsIncludeTax;
  const itemPrice = sqlite.prepare("SELECT purchase_price_minor FROM inventory_items WHERE id = ?").pluck();
  const priceOf = (line: ReceiptLine) => {
    if (isPrice && line.unit_cost_minor > 0) return { minor: line.unit_cost_minor, discounted: true };
    return { minor: currencyCode === base.code && line.item_id ? (itemPrice.get(line.item_id) as number | null) ?? 0 : 0, discounted: false };
  };
  const { notice, lines: billLines, ...discount } = invoiceLinesFromDelivery(sqlite, PURCHASE_FULFILMENT, {
    id: receiptId,
    projectId,
    lines: (lines as ReceiptLine[]).map((line) => ({
      itemId: line.item_id, description: line.description, descriptionRich: line.description_rich, quantityMicros: line.quantity_micros,
      projectId: line.project_id, orderLineId: line.purchase_order_line_id, customFields: line.customFields, price: priceOf(line),
    })),
  }, { order, quote: quote && { order: quote.quote, lines: quote.lines }, orderQuoteId: ofQuote?.orderId ? quoteId : undefined }, currencyCode);

  return {
    number,
    notice: ofQuote?.notice || notice,
    /** In the receipt's order. */
    lines: carryLineFields(businessId, userId, "purchase_invoice_line", billLines),
    initial: {
      supplierId: supplier.id,
      projectId,
      ...rateInputFrom(sqlite, header, currencyCode, base.code),
      reference: "",
      purchaseOrderId: order && (order.order.status === "issued" || order.order.status === "closed") ? order.order.id : "",
      amountsIncludeTax: Boolean(header?.amountsIncludeTax),
      ...discount,
      ...documentSectionsInputOf(order?.order ?? { subject: receipt.subject as string | null, contentSections: receipt.content_sections }),
      goodsReceiptId: receiptId,
      known: knownOf(invoiceJob(sqlite, PURCHASE_FULFILMENT, purchaseInvoiceLinks({ purchaseOrderId: order && (order.order.status === "issued" || order.order.status === "closed") ? order.order.id : null, goodsReceiptId: receiptId }))),
    } satisfies Partial<PurchaseInvoiceInput>,
  };
}

/** The same as its form opens: the lines with the usual account and tax code where they have none. */
export function goodsReceiptBillStart(businessId: string, userId: string, receiptId: string) {
  const input = goodsReceiptBillInput(businessId, userId, receiptId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const formDefaults = getFormDefaults(businessId, userId, "purchase-invoice");
  const supplier = sqlite.prepare("SELECT country_code AS countryCode, trn FROM suppliers WHERE id = ?").get(input.initial.supplierId) as { countryCode: string | null; trn: string | null };
  const defaultTax = defaultTaxCodeId(getTaxDefaults(businessId, userId, "purchases", formDefaults.defaultTaxCodeId), getBusinessTodayIso(), supplier);
  const accountId = defaultInvoiceLineAccountId(sqlite, "purchases", formDefaults.defaultExpenseAccountId);
  return { ...input, lines: withLineAccount(input.lines, "expenseAccountId", accountId).map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTax })) };
}
