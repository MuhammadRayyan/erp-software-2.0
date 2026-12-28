"use client";

import { useDeferredValue, useState } from "react";

const IN_THE_PAGE = 40;
const AT_ONCE = 300;

/** How many rows of a long table with fields to draw: the page itself carries the first few, the browser adds the rest right after, and past 300 a button does. */
export function useRowLimit() {
  const [showAll, setShowAll] = useState(false);
  const limit = useDeferredValue(showAll ? Infinity : AT_ONCE, IN_THE_PAGE);
  return { limit, more: (count: number) => !showAll && count > AT_ONCE, showAll: () => setShowAll(true) };
}
