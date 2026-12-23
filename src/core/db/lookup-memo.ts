/**
 * Who may do what is looked up again for every command. React's `cache` spares
 * that while a page renders, but not in routes and actions, where saving
 * thousands of records in one go would repeat it thousands of times.
 *
 * Lookups wrapped in `memoLookup` are remembered while `withLookupMemo` runs
 * its work, and only then: the work is synchronous, so no other request can
 * run, or change an access right, in between.
 */
let memo: Map<string, unknown> | null = null;

export function withLookupMemo<T>(work: () => T): T {
  if (memo) return work();
  memo = new Map();
  try {
    return work();
  } finally {
    memo = null;
  }
}

/** `name` tells the lookups apart. One that throws is not remembered. */
export function memoLookup<Args extends string[], T>(name: string, lookup: (...args: Args) => T): (...args: Args) => T {
  return (...args) => {
    if (!memo) return lookup(...args);
    const key = JSON.stringify([name, ...args]);
    if (!memo.has(key)) memo.set(key, lookup(...args));
    return memo.get(key) as T;
  };
}
