"use client";

import { createContext, useContext, type ReactNode } from "react";

/** Settings → VAT: whether the business is registered today. Without it a new document doesn't speak of prices with or without VAT. */
const VatRegisteredContext = createContext(true);

export function VatRegisteredProvider({ registered, children }: { registered: boolean; children: ReactNode }) {
  return <VatRegisteredContext.Provider value={registered}>{children}</VatRegisteredContext.Provider>;
}

export function useVatRegistered() {
  return useContext(VatRegisteredContext);
}
