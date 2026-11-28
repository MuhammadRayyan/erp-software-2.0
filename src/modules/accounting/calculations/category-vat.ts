import { addMinor, calculateTax, splitTaxInclusive } from "./money";

/**
 * Calculation version 2 (owner decision D3): VAT is computed once per VAT
 * category and rate on the summed line amounts, then allocated back to the
 * lines by largest remainder. Pure, so the server calculator and the form
 * previews produce identical figures.
 */
export type VatGroupInfo = { key: string; rate: number; inclusive: boolean; selfAssessed: boolean };

type VatLine = { netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number };

/** Splits `total` into integer shares proportional to `numerators / denominator` (largest remainder, stable). */
export function allocateByLargestRemainder(total: number, numerators: bigint[], denominator: bigint) {
  const floors = numerators.map((n) => n / denominator);
  let remainder = BigInt(total) - floors.reduce((a, b) => a + b, 0n);
  const order = numerators
    .map((n, index) => ({ index, fraction: n % denominator }))
    .sort((a, b) => (a.fraction === b.fraction ? a.index - b.index : a.fraction > b.fraction ? -1 : 1));
  const shares = [...floors];
  for (let i = 0; remainder > 0n && order.length > 0; i = (i + 1) % order.length) {
    shares[order[i].index] += 1n;
    remainder -= 1n;
  }
  for (let i = order.length - 1; remainder < 0n && order.length > 0; i = (i - 1 + order.length) % order.length) {
    if (shares[order[i].index] > 0n) { shares[order[i].index] -= 1n; remainder += 1n; }
  }
  return shares.map((share) => Number(share));
}

/** Mutates the lines: one VAT amount per group, allocated to its lines. */
export function allocateCategoryVat<T extends VatLine>(lines: T[], infoOf: (line: T) => VatGroupInfo) {
  const groups = new Map<string, T[]>();
  for (const line of lines) {
    const key = infoOf(line).key;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  for (const group of groups.values()) {
    const { rate, inclusive, selfAssessed } = infoOf(group[0]);
    if (rate === 0) continue;
    if (inclusive && !selfAssessed) {
      // The agreed gross stays; the category VAT is split out of the summed gross.
      const gross = addMinor(group.map((line) => line.grossAmountMinor));
      const taxTotal = splitTaxInclusive(gross, rate).taxMinor;
      const shares = allocateByLargestRemainder(taxTotal, group.map((line) => BigInt(line.grossAmountMinor) * BigInt(rate)), BigInt(10_000 + rate));
      group.forEach((line, index) => {
        line.taxAmountMinor = shares[index];
        line.netAmountMinor = line.grossAmountMinor - shares[index];
      });
    } else {
      const net = addMinor(group.map((line) => line.netAmountMinor));
      const taxTotal = calculateTax(net, rate);
      const shares = allocateByLargestRemainder(taxTotal, group.map((line) => BigInt(line.netAmountMinor) * BigInt(rate)), 10_000n);
      group.forEach((line, index) => {
        line.taxAmountMinor = shares[index];
        line.grossAmountMinor = selfAssessed ? line.netAmountMinor : addMinor([line.netAmountMinor, shares[index]]);
      });
    }
  }
  return lines;
}
