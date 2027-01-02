import assert from "node:assert/strict";
import test from "node:test";

// Any order of everyday steps, "Track stock" turned on and off in between: the
// Inventory Asset account is worth what is in stock, plus what is billed and
// still to come, less what came and is not billed. TRACK_SEEDS=5000 for more,
// TRACK_SEED=123 for one of them, with its steps.
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const notes = await import("../../src/modules/debit-notes/debit-note-service");
const { noteStart } = await import("../../src/modules/documents/engine/note-rest");
const { PURCHASE_NOTES } = await import("../../src/modules/documents/engine/invoice-notes");
const proformas = await import("../../src/modules/purchase-proformas/proforma-service");
const { purchaseInvoicePart, purchaseInvoiceStart } = await import("../../src/modules/purchase-invoices/bill-start");
const { agreementsOf } = await import("../../src/modules/documents/engine/invoice-agreement");
const { PURCHASE_FULFILMENT } = await import("../../src/modules/documents/engine/order-fulfilment");
const links = await import("../../src/modules/documents/engine/delivery-links");

const seeded = await seedDemoData();
const u = seeded.admin.id;
const b = createBusiness({ name: "Random stock LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const DAY = "2026-11-10";
/** Taken out later than its own day, both days keep their entry. */
const LATER = "2026-11-20";
const STOCK = "acct-inventory-1210";
const TAX = "tax-uae-vat-5-purchases";
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const customerId = idOf(createCustomer(b, u, { name: "Any Customer" }));
const supplierId = idOf(createSupplier(b, u, { name: "Any Supplier" } as never));
let number = 0;

const ledger = () => pluck<number>("SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id AND e.status = 'posted' WHERE l.account_id = ?", STOCK);
type Doc = { id: string; orderId: string | null; billId?: string | null; status: string };
const live = (sql: string, item: string) => sqlite.prepare(sql).all(item) as Doc[];
const ordersOf = (item: string) => live("SELECT o.id, NULL AS orderId, o.status FROM purchase_orders o WHERE o.status IN ('issued', 'closed') AND EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.purchase_order_id = o.id AND l.item_id = ?) ORDER BY o.rowid", item);
const billsOf = (item: string) => live("SELECT d.id, d.purchase_order_id AS orderId, d.document_status AS status FROM purchase_invoices d WHERE d.document_status = 'posted' AND EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = d.id AND l.item_id = ?) ORDER BY d.rowid", item);
const receiptsOf = (item: string) => live("SELECT d.id, d.purchase_order_id AS orderId, d.purchase_invoice_id AS billId, d.document_status AS status FROM goods_receipts d WHERE d.document_status = 'posted' AND EXISTS (SELECT 1 FROM goods_receipt_lines l WHERE l.goods_receipt_id = d.id AND l.item_id = ?) ORDER BY d.rowid", item);
const deliveriesOf = (item: string) => live("SELECT d.id, NULL AS orderId, d.document_status AS status FROM delivery_notes d WHERE d.document_status = 'posted' AND EXISTS (SELECT 1 FROM delivery_note_lines l WHERE l.delivery_note_id = d.id AND l.item_id = ?) ORDER BY d.rowid", item);
const notesOf = (item: string) => live("SELECT d.id, NULL AS orderId, d.purchase_invoice_id AS billId, d.document_status AS status FROM debit_notes d WHERE d.document_status = 'posted' AND EXISTS (SELECT 1 FROM debit_note_lines l WHERE l.debit_note_id = d.id AND l.item_id = ?) ORDER BY d.rowid", item);

/** Goods receipts that were typed with a cost of their own. */
const ownCost = new Set<string>();

/** What the account may differ by from the stock of the item, worked out from the documents alone: [least, most]. */
function allowed(item: string): { least: number; most: number; open: boolean; documents: number; rounding: number } {
  const billRows = sqlite.prepare(`SELECT pi.id, pi.purchase_order_id AS orderId, a.type = 'asset' AS stock, SUM(l.quantity_micros) AS micros, SUM(l.net_amount_minor) AS minor, MIN((l.net_amount_minor + l.document_discount_net_minor) * 1.0 / l.quantity_micros) AS rate FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id INNER JOIN accounts a ON a.id = l.expense_account_id
      WHERE l.item_id = ? AND pi.document_status = 'posted' GROUP BY 1, 3`).all(item) as { id: string; orderId: string | null; stock: number; micros: number; minor: number; rate: number }[];
  const receiptRows = sqlite.prepare(`SELECT gr.id, COALESCE(gr.purchase_order_id, pi.purchase_order_id) AS orderId, pi.id AS billId, m.id IS NOT NULL AS stock, SUM(l.quantity_micros) AS micros, SUM(COALESCE(m.value_delta_minor, 0)) AS minor, MIN(l.unit_cost_minor) / 10000.0 AS ownPrice FROM goods_receipt_lines l INNER JOIN goods_receipts gr ON gr.id = l.goods_receipt_id
      LEFT JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id AND pi.document_status = 'posted' LEFT JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_line_id = l.id
      WHERE l.item_id = ? AND gr.document_status = 'posted' GROUP BY 1, 4`).all(item) as { id: string; orderId: string | null; billId: string | null; stock: number; micros: number; minor: number; ownPrice: number }[];
  const debited = sqlite.prepare("SELECT n.purchase_invoice_id AS id, SUM(l.quantity_micros) AS micros, SUM(l.net_amount_minor) AS minor FROM debit_note_lines l INNER JOIN debit_notes n ON n.id = l.debit_note_id WHERE l.item_id = ? AND n.document_status = 'posted' GROUP BY 1, l.id").all(item) as { id: string; micros: number; minor: number }[];
  // Billed in parts ("30% of 5 at 80.00", or the rest of it): together by what they were made from.
  const parts = sqlite.prepare(`SELECT pi.id, pi.purchase_order_id AS orderId FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
      WHERE l.item_id = ? AND pi.document_status = 'posted' AND (l.already_invoiced_minor > 0 OR (l.unit_price_minor <> l.part_unit_price_minor AND l.part_quantity_micros % 10000 = 0))`).all(item) as { id: string; orderId: string | null }[];
  const madeFrom = agreementsOf(sqlite, PURCHASE_FULFILMENT, billRows.map((row) => row.id));
  const inParts = new Set(parts.map((row) => row.orderId ?? madeFrom.get(row.id) ?? row.id));
  const flowOfBill = (row: { id: string; orderId: string | null }) => row.orderId ?? (inParts.has(madeFrom.get(row.id) ?? "") ? madeFrom.get(row.id)! : row.id);
  const billById = new Map(billRows.map((row) => [row.id, row]));
  const flowOfReceipt = (row: { id: string; orderId: string | null; billId: string | null }) => row.orderId ?? (row.billId && billById.has(row.billId) ? flowOfBill(billById.get(row.billId)!) : row.billId ?? row.id);
  const result = { least: 0, most: 0, open: false, documents: billRows.length + receiptRows.length + debited.length,
    // A receipt on an order has the order's price to the fils for each piece.
    rounding: receiptRows.filter((row) => row.orderId && !row.billId).reduce((total, row) => total + row.micros / 20_000, 0) };
  // One that is on nothing may be what a debit note's bill brought (`debitedGoodsOfBill`), of each of them: known, from before.
  const loose = receiptRows.filter((row) => !row.orderId && !row.billId && row.stock).reduce((total, row) => total + row.micros, 0);
  const flows = new Set([...billRows.map(flowOfBill), ...receiptRows.map(flowOfReceipt)]);
  for (const flow of flows) {
    const billed = billRows.filter((row) => flowOfBill(row) === flow);
    const came = receiptRows.filter((row) => flowOfReceipt(row) === flow);
    const sum = (rows: readonly { micros: number }[]) => rows.reduce((total, row) => total + row.micros, 0);
    const assets = billed.filter((row) => row.stock);
    const inStock = came.filter((row) => row.stock);
    const paper = Math.max(0, sum(came.filter((row) => !row.stock)) - sum(billed.filter((row) => !row.stock)));
    if (inParts.has(flow)) {
      const agreed = (sqlite.prepare("SELECT quantity_micros AS micros, net_amount_minor AS minor FROM purchase_order_lines WHERE purchase_order_id = @flow AND item_id = @item UNION ALL SELECT quantity_micros, net_amount_minor FROM purchase_proforma_lines WHERE proforma_id = @flow AND item_id = @item").get({ flow, item }) as { micros: number; minor: number });
      const asked = billed.reduce((total, row) => total + row.minor, 0);
      // Billed at another price or for more than was agreed, a cost by then, or taken back: nothing to go by.
      if (billed.some((row) => !row.stock || (!parts.some((part) => part.id === row.id) && Math.abs(row.minor / row.micros / (agreed.minor / agreed.micros) - 1) > 0.009)) || asked > agreed.minor * 1.001 || debited.some((row) => billed.some((bill) => bill.id === row.id))) { result.least = -Infinity; result.most = Infinity; continue; }
      const paperPart = sum(came.filter((row) => !row.stock)) / Math.max(agreed.micros, sum(came));
      const rates = [agreed.minor / agreed.micros, ...inStock.filter((row) => ownCost.has(row.id)).flatMap((row) => [row.minor / row.micros, row.ownPrice])];
      const [least, most] = [asked * (1 - paperPart) - sum(inStock) * Math.max(...rates), asked * (1 - paperPart) - sum(inStock) * Math.min(...rates)];
      result.least += least;
      result.most += most;
      result.open ||= least < -3 || most > 3;
      continue;
    }
    // More billed than ordered, or one piece, at another price: billed by amount, where the quantities say nothing (`itemsBilledByAmount`).
    const ordered = sqlite.prepare("SELECT quantity_micros AS micros, (net_amount_minor + document_discount_net_minor) * 1.0 / quantity_micros AS rate FROM purchase_order_lines WHERE purchase_order_id = ? AND item_id = ?").get(flow, item) as { micros: number; rate: number } | undefined;
    if (ordered && billed.some((row) => Math.abs(row.rate / ordered.rate - 1) > 0.009 && (sum(billed) > ordered.micros || (row.micros === 10_000 && ordered.micros > 10_000)))) { result.least = -Infinity; result.most = Infinity; continue; }
    const missing = sum(assets) - sum(inStock) - paper;
    const prices = [...[...assets, ...inStock].map((row) => row.minor / row.micros), ...inStock.map((row) => row.ownPrice)];
    const low = Math.min(...prices), high = Math.max(...prices);
    if (missing > 0) {
      // Debited below the bill's price it can also be goods that came and became cheaper.
      const debits = debited.flatMap((row) => assets.filter((bill) => bill.id === row.id).map((bill) => ({ /** One piece for much more is an amount: what is left of the line. */ micros: row.micros === 10_000 && row.minor > bill.minor / bill.micros * 14_900 ? bill.micros : row.micros, sure: row.minor / row.micros >= bill.minor / bill.micros * 0.99 && !(row.micros === 10_000 && row.minor > bill.minor / bill.micros * 14_900) })));
      const waiting = missing - Math.min(missing, sum(debits.filter((row) => row.sure)));
      const of = assets.map((row) => row.minor / row.micros);
      const perhaps = Math.min(loose, missing - waiting);
      result.most += perhaps * Math.max(...of);
      result.least += (missing - Math.min(missing, sum(debits))) * Math.min(...of);
      result.most += waiting * Math.max(...of);
      result.open ||= waiting > 0;
    } else if (missing < 0 && inStock.length) {
      // One box on the bill for its pieces on the receipt: the whole price is theirs (`isAnotherUnit`).
      if (assets.length === 1 && !assets[0].orderId && !paper && sum(assets) * 4 <= sum(came) && Math.abs(inStock.reduce((total, row) => total + row.minor, 0) - assets[0].minor) * 5 <= inStock.reduce((total, row) => total + row.minor, 0)) continue;
      // More came than is billed: which of it is billed, stock or paper, is for the program to say.
      result.least -= Math.min(sum(inStock), -missing) * high;
      result.most -= Math.max(0, sum(inStock) - sum(assets)) * low;
      result.open = true;
    }
  }
  return result;
}

function play(seed: number, log: (step: string) => void) {
  let state = seed * 2654435761 >>> 0;
  const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (most: number) => 1 + Math.floor(random() * most);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T | undefined;
  const chance = (part: number) => random() < part;
  const item = items.saveInventoryItem(b, u, { ...items.newInventoryItemInput(b, u), name: `Item ${seed}`, trackStock: chance(0.7) });
  // One price for an order and its bills; every other bill and receipt has its own.
  const price = () => (upTo(9000) / 100 + 1).toFixed(2);
  const orderPrice = price();
  const discount = chance(0.3) ? { documentDiscountType: "percentage", documentDiscountValue: "10" } : {};
  const line = (quantity: number, unitPrice: string) => ({ itemId: item, description: "Thing", quantity: String(quantity), unitPrice, taxCodeId: TAX, expenseAccountId: "x" });
  const setLines = (lines: { quantity: string }[], quantity: number) => (lines.length ? [{ ...lines[0], quantity: String(quantity) }] : []);
  const saveBill = (lines: object[], extra: object = {}, id?: string) => bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `R-${++number}`, invoiceDate: DAY, dueDate: DAY, lines, ...extra } as never, "post", id);
  const receive = (source: object, extra: object = {}) => {
    const input = { ...formData.newGoodsReceiptInput(b, u, source), supplierId, date: DAY };
    if (!input.lines.length || !input.lines[0].itemId) throw new Error("nothing to receive");
    return receipts.saveGoodsReceipt(b, u, { ...input, lines: setLines(input.lines, chance(0.5) ? Number(input.lines[0].quantity) : upTo(8)), updatesStock: chance(0.7), ...extra } as never, "post");
  };
  const proformasOf: string[] = [];
  const onADay = () => (chance(0.25) ? { day: LATER } : {});
  const steps: Record<string, () => void> = {
    track: () => items.saveInventoryItem(b, u, { ...items.inventoryItemToInput(items.getInventoryItem(b, u, item)!.item), trackStock: !items.getInventoryItem(b, u, item)!.item.track_stock } as never, item),
    order: () => { purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line(upTo(12), orderPrice)], ...discount } as never, "issue"); },
    receiveOrder: () => void receive({ orderId: pick(ordersOf(item))!.id }),
    receiveLoose: () => void ownCost.add(receive({ itemId: item }, { lines: [{ itemId: item, description: "Thing", quantity: String(upTo(8)), unitCost: price(), projectId: "" }] })),
    receiveBill: () => void receive({ invoiceId: pick(billsOf(item))!.id }),
    // Now and then the supplier bills another price, or gives a discount the order didn't have.
    billOrder: () => { saveBill([line(1 + upTo(9), chance(0.15) ? price() : orderPrice)], { purchaseOrderId: pick(ordersOf(item))!.id, ...(chance(0.15) ? { documentDiscountType: "percentage", documentDiscountValue: "25" } : discount) }); },
    proforma: () => { proformasOf.push(idOf(proformas.savePurchaseProforma(b, u, { supplierId, date: DAY, currencyCode: "AED", lines: [line(1 + upTo(9), orderPrice)] } as never, "issue"))); },
    billPart: () => {
      const orderId = pick(ordersOf(item))?.id;
      const proformaId = pick(proformasOf);
      const from = orderId && (!proformaId || chance(0.6)) ? { orderId } : proformaId ? { proformaId } : {};
      if (!Object.keys(from).length) throw new Error("nothing to bill");
      const start = purchaseInvoiceStart(b, u, from)!;
      const part = purchaseInvoicePart(b, u, from, chance(0.4) ? { mode: "remaining", value: "", amountIncludesVat: false } : { mode: "percentage", value: pick(["20", "30", "50"])!, amountIncludesVat: false });
      if (!part.lines.length) throw new Error("nothing to bill");
      bills.savePurchaseInvoice(b, u, { ...start.initial, ...part, supplierInvoiceNumber: `R-${++number}`, invoiceDate: DAY, taxDate: DAY, dueDate: DAY } as never, "post");
    },
    billReceipt: () => {
      const receipt = pick(receiptsOf(item).filter((row) => !row.billId))!;
      const quantity = pluck<number>("SELECT SUM(quantity_micros) FROM goods_receipt_lines WHERE goods_receipt_id = ?", receipt.id) / 10_000;
      saveBill([line(chance(0.6) ? quantity : upTo(10), receipt.orderId ? orderPrice : price())], { goodsReceiptId: receipt.id, purchaseOrderId: receipt.orderId ?? "", ...(receipt.orderId ? discount : {}) });
    },
    billLoose: () => { saveBill([line(upTo(10), price())], chance(0.2) ? { documentDiscountType: "percentage", documentDiscountValue: "10" } : {}); },
    deliver: () => { deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, updatesStock: chance(0.9), lines: [{ itemId: item, description: "", quantity: String(chance(0.5) ? Math.max(1, items.getInventoryItem(b, u, item)!.quantityMicros / 10_000) : upTo(8)) }] } as never, "post"); },
    empty: () => {
      const left = items.getInventoryItem(b, u, item)!.quantityMicros / 10_000;
      if (left > 0) saveStockAdjustment(b, u, { date: DAY, itemId: item, quantityChange: String(-left), reason: "Damaged" }, "post");
    },
    editBill: () => {
      const bill = sqlite.prepare("SELECT pi.id, pi.purchase_order_id AS orderId, pi.document_discount_type AS type, pi.document_discount_value AS value, l.unit_price_minor AS price, l.quantity_micros AS micros, l.part_quantity_micros AS partMicros, l.part_unit_price_minor AS partPrice FROM purchase_invoices pi INNER JOIN purchase_invoice_lines l ON l.purchase_invoice_id = pi.id WHERE pi.id = ?")
        .get(pick(billsOf(item))!.id) as { id: string; orderId: string | null; type: string | null; value: string | null; price: number; micros: number; partMicros: number | null; partPrice: number | null };
      const edited = line(upTo(10), bill.orderId || chance(0.5) ? (bill.price / 100).toFixed(2) : price());
      // The form keeps what a line says about the agreement while its amount stays.
      const same = Number(edited.quantity) * 10_000 === bill.micros && edited.unitPrice === (bill.price / 100).toFixed(2) && bill.partMicros;
      saveBill([{ ...edited, ...(same ? { partQuantity: String(bill.partMicros! / 10_000), partUnitPrice: (bill.partPrice! / 100).toFixed(2) } : {}) }], { purchaseOrderId: bill.orderId ?? "", documentDiscountType: bill.type ?? "none", documentDiscountValue: bill.value ?? "" }, bill.id);
    },
    editReceipt: () => {
      const id = pick(receiptsOf(item))!.id;
      const input = receipts.goodsReceiptToInput(receipts.getGoodsReceipt(b, u, id)!);
      receipts.saveGoodsReceipt(b, u, { ...input, updatesStock: chance(0.6) ? input.updatesStock : !input.updatesStock, lines: chance(0.5) ? input.lines : setLines(input.lines, upTo(8)) } as never, "post", id);
    },
    editDelivery: () => {
      const id = pick(deliveriesOf(item))!.id;
      const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, id)!);
      deliveries.saveDeliveryNote(b, u, { ...input, lines: setLines(input.lines, upTo(8)) } as never, "post", id);
    },
    voidBill: () => bills.voidPurchaseInvoice(b, u, pick(billsOf(item))!.id, onADay()),
    voidReceipt: () => receipts.voidGoodsReceipt(b, u, pick(receiptsOf(item))!.id, onADay()),
    voidDelivery: () => deliveries.voidDeliveryNote(b, u, pick(deliveriesOf(item))!.id, onADay()),
    debit: () => {
      const bill = pick(billsOf(item).filter((row) => !row.orderId))!;
      const start = noteStart(sqlite, PURCHASE_NOTES, bill.id);
      const left = Number(start.lines[0].quantity);
      notes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: bill.id, date: DAY, amountsIncludeTax: start.amountsIncludeTax, documentDiscountType: start.documentDiscountType, documentDiscountValue: start.documentDiscountValue,
        lines: start.lines.map((row) => ({ ...row, expenseAccountId: row.accountId, quantity: String(chance(0.4) ? left : Math.min(left, upTo(6))) })) } as never, "post");
    },
    voidDebit: () => notes.voidDebitNote(b, u, pick(notesOf(item))!.id, onADay()),
    link: () => {
      const bill = pick(billsOf(item))!;
      const free = links.listLinkableDeliveries(b, u, "goods-receipt", bill.id).rows.filter((row) => receiptsOf(item).some((receipt) => receipt.id === row.id && (!receipt.orderId || receipt.orderId === bill.orderId)));
      if (!bill.orderId || free.length) links.addDeliveriesToInvoice(b, u, "goods-receipt", bill.id, [pick(free)!.id]);
    },
    unlink: () => { const receipt = pick(receiptsOf(item).filter((row) => row.billId))!; links.removeDeliveryFromInvoice(b, u, "goods-receipt", receipt.billId!, receipt.id); },
  };
  const names = Object.keys(steps);
  // Tried more often than the others: a tick that is refused changes nothing.
  const bag = [...names, "track", "track", "empty", "deliver", "receiveOrder", "billOrder", "receiveBill", "billPart", "billPart", "billPart"];
  const start = ledger();
  let worst = 0;
  for (let count = 0, tries = 0; count < 18 && tries < 90; count++, tries++) {
    const name = pick(bag)!;
    let refused = "";
    try { steps[name](); } catch (error) {
      refused = (error as Error).message;
      // Nothing there to do it with: another step instead.
      if (error instanceof TypeError || /^nothing to/.test(refused)) {
        if (!/^nothing|reading '(id|billId|quantity|orderId)'/.test(refused)) throw error;
        count--;
        continue;
      }
    }
    const value = pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements WHERE item_id = ?", item);
    const gap = ledger() - start - value;
    const { least, most, open, documents, rounding } = allowed(item);
    const tracked = Boolean(pluck("SELECT track_stock FROM inventory_items WHERE id = ?", item));
    log(`${name.padEnd(13)} ${refused ? `refused: ${refused.slice(0, 110)}` : "done"} | tracked ${tracked} gap ${gap} allowed ${Math.round(least)}..${Math.round(most)}${open ? " open" : ""}`);
    const slack = 1 + documents + rounding;
    if (gap < least - slack || gap > most + slack || (!tracked && open)) log(JSON.stringify({
      bills: sqlite.prepare("SELECT substr(pi.id, 1, 4), substr(pi.purchase_order_id, 1, 4), l.quantity_micros / 10000, l.net_amount_minor, a.type FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id INNER JOIN accounts a ON a.id = l.expense_account_id WHERE l.item_id = ? AND pi.document_status = 'posted'").raw().all(item),
      receipts: sqlite.prepare("SELECT substr(gr.purchase_order_id, 1, 4), substr(gr.purchase_invoice_id, 1, 4), l.quantity_micros / 10000, m.value_delta_minor FROM goods_receipt_lines l INNER JOIN goods_receipts gr ON gr.id = l.goods_receipt_id LEFT JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_line_id = l.id WHERE l.item_id = ? AND gr.document_status = 'posted'").raw().all(item),
      notes: sqlite.prepare("SELECT substr(n.purchase_invoice_id, 1, 4), l.quantity_micros / 10000, l.net_amount_minor FROM debit_note_lines l INNER JOIN debit_notes n ON n.id = l.debit_note_id WHERE l.item_id = ? AND n.document_status = 'posted'").raw().all(item),
      booked: sqlite.prepare("SELECT substr(e.source_id, 1, 4), l.description, l.debit_minor - l.credit_minor FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = ? AND l.description LIKE ?").raw().all(STOCK, `%Item ${seed} %`),
    }));
    if (gap < least - slack || gap > most + slack) return `seed ${seed}, step ${count + 1} ${name}: gap ${gap}, allowed ${Math.round(least)}..${Math.round(most)}${open ? " (open)" : ""}`;
    if (!open && Number.isFinite(least)) worst = Math.max(worst, Math.abs(gap));
    if (!tracked && (open || pluck<number>("SELECT COALESCE(SUM(quantity_delta_micros), 0) FROM inventory_movements WHERE item_id = ?", item))) return `seed ${seed}, step ${count + 1} ${name}: open or in stock, and not tracked`;
    if (!refused) done.set(name, (done.get(name) ?? 0) + 1);
  }
  largest = Math.max(largest, worst);
  return null;
}

const done = new Map<string, number>();
let largest = 0;

test("the inventory account and the stock agree, whatever is done in whatever order", () => {
  const one = Number(process.env.TRACK_SEED ?? 0);
  const seeds = one ? [one] : Array.from({ length: Number(process.env.TRACK_SEEDS ?? 60) }, (_, index) => index + Number(process.env.TRACK_FROM ?? 1));
  const wrong: string[] = [];
  for (const seed of seeds) {
    const result = play(seed, one ? (step) => console.log(step) : () => {});
    if (result) wrong.push(result);
  }
  if (process.env.TRACK_SEEDS || one) console.log(`${seeds.length} seeds, ${wrong.length} wrong, largest rest with nothing open ${largest} fils`, JSON.stringify([...done].sort()));
  assert.deepEqual(wrong.slice(0, 25), []);
  reconcileBusinessDatabase(sqlite);
});
