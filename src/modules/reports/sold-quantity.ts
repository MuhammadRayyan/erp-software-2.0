/**
 * How many of an order's goods each of its invoices sold.
 *
 * An invoice line says how many it sold, unless it is a part of the ordered
 * amount: it then says which part (line-part.ts), 1 at 30% of 5 pieces sold
 * 1.5. Goods that were invoiced in part before count without that part.
 * Counted as they stand they would come to more goods than there are.
 *
 * Lines from before business schema v99 don't say it. There a part has the
 * ordered quantity at a lower price, or one unit at any price: 5 pieces at 30%,
 * then 5 at the rest.
 */
import { addMinor, multiplyMoneyByQuantity, roundMinorRatio } from "@/modules/accounting/calculations/money";

const ONE_UNIT = 10_000;

export type OrderedGoods = { quantityMicros: number; unitPriceMinor: number; netMinor: number };
export type InvoicedGoods = OrderedGoods & {
  id: string;
  invoiceId: string;
  /** Not void, credited in full or replaced: what it has is no longer left on the order. */
  counts: boolean;
  /** It says that it is a part, or that some of its goods were invoiced before. */
  saysPart?: boolean;
  /** The agreed price of what it is a part of. */
  agreedPriceMinor?: number | null;
};

/** Whether the ordered quantity at some unit price comes to this amount. */
const comesOut = (amountMinor: number, quantityMicros: number) =>
  multiplyMoneyByQuantity(roundMinorRatio(BigInt(amountMinor) * BigInt(ONE_UNIT), BigInt(quantityMicros)), quantityMicros) === amountMinor;

/**
 * The quantity of each invoice line of one of the order's goods. `ordered`: its
 * order lines (one item can be ordered at two prices); `invoiced`: all invoice
 * lines for it, in the order the invoices were made. A part takes, of the goods
 * that are left, what its amount is of the amount that is left. So the parts
 * of an order come to the ordered quantity when it is invoiced in full, and an
 * invoice never changes what the ones before it sold.
 *
 * Where a line doesn't say that it is a part, the ordered quantity at a price
 * that somebody lowered by hand is taken for one, and so is one unit at a price
 * by hand that the ordered quantity can't be divided by.
 */
export function soldQuantities(ordered: readonly OrderedGoods[], invoiced: readonly InvoicedGoods[]): Map<string, number> {
  const sold = new Map(invoiced.map((line) => [line.id, line.quantityMicros]));
  let left = ordered.filter((goods) => goods.netMinor > 0 && goods.quantityMicros > 0).map((goods) => ({ ...goods, leftMicros: goods.quantityMicros, leftMinor: goods.netMinor }));
  if (!left.length) return sold;
  const highestMinor = Math.max(...left.map((goods) => goods.unitPriceMinor));
  const several = left.filter((goods) => goods.quantityMicros !== ONE_UNIT);

  for (const lines of Map.groupBy(invoiced.filter((line) => line.netMinor > 0 && line.quantityMicros > 0), (line) => line.invoiceId).values()) {
    const before = left.map((goods) => ({ ...goods }));
    lines.forEach((line, index) => {
      const { quantityMicros, unitPriceMinor, netMinor } = line;
      const agreed = line.agreedPriceMinor ? left.find((goods) => goods.unitPriceMinor === line.agreedPriceMinor && goods.leftMinor > 0) ?? left.find((goods) => goods.unitPriceMinor === line.agreedPriceMinor) : undefined;
      const samePrice = line.saysPart ? undefined : left.find((goods) => goods.unitPriceMinor === unitPriceMinor && goods.leftMicros >= quantityMicros);
      // An invoice for a part of the whole order has its lines in the order's order.
      const own = agreed ?? (lines.length === left.length ? left[index] : left.find((goods) => goods.unitPriceMinor === unitPriceMinor) ?? left[0]);
      // Of a line that says it, the amount decides. Before: one unit was made only when the ordered quantity can't come to the amount.
      const lump = line.saysPart || (!samePrice && quantityMicros === ONE_UNIT && several.length > 0 && several.every((goods) => !comesOut(unitPriceMinor, goods.quantityMicros)));
      const part = lump || (!samePrice && (
        left.some((goods) => goods.quantityMicros === quantityMicros && unitPriceMinor < goods.unitPriceMinor)
        // More than is left, and cheaper: the last goods, without the advance that has them already.
        || (unitPriceMinor < highestMinor && quantityMicros > addMinor(left.map((goods) => Math.max(0, goods.leftMicros))))));
      if (!part) {
        const goods = samePrice ?? own;
        goods.leftMicros -= quantityMicros;
        goods.leftMinor -= netMinor;
        return;
      }
      let restMinor = netMinor;
      let micros = 0;
      const open = [own, ...left.filter((goods) => goods !== own)].filter((goods) => goods.leftMinor > 0);
      // Beyond the order's amount it is not a part of it.
      if (!open.length) return;
      for (const goods of open) {
        const minor = Math.min(restMinor, goods.leftMinor);
        const share = goods.leftMicros > 0 ? roundMinorRatio(BigInt(goods.leftMicros) * BigInt(minor), BigInt(goods.leftMinor)) : 0;
        const taken = lump ? share : Math.min(share, quantityMicros - micros);
        goods.leftMicros -= taken;
        goods.leftMinor -= minor;
        micros += taken;
        restMinor -= minor;
      }
      sold.set(line.id, micros);
    });
    if (!lines[0].counts) left = before;
  }
  return sold;
}
