"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

/**
 * Settings → Currencies: whether the business uses other currencies than its
 * own (`otherCurrenciesOn` on the server). While off, nothing offers a currency
 * or a rate; a record that has another one shows it all the same.
 */
const OtherCurrenciesContext = createContext({ on: true, base: "" });

export function OtherCurrenciesProvider({ on, base, children }: { on: boolean; base: string; children: ReactNode }) {
  const value = useMemo(() => ({ on, base }), [on, base]);
  return <OtherCurrenciesContext.Provider value={value}>{children}</OtherCurrenciesContext.Provider>;
}

export const useOtherCurrencies = () => useContext(OtherCurrenciesContext).on;

/** For the currency column of a list and its export (`omit`): left out while other currencies are off and every row is in the business's own. */
export function useOnlyOwnCurrency(key = "currencyCode") {
  const { on, base } = useContext(OtherCurrenciesContext);
  return useMemo(() => (on ? undefined : (rows: readonly any[]) => rows.every((row) => row[key] === base)), [on, base, key]);
}
