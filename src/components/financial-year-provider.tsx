"use client";

import { createContext, useContext, type ReactNode } from "react";

/** Settings → Business details → Regional formats: the month the financial year begins (1 to 12). "This year" and "Last year" go by it. */
const FinancialYearContext = createContext(1);

export function FinancialYearProvider({ startMonth, children }: { startMonth: number; children: ReactNode }) {
  return <FinancialYearContext.Provider value={startMonth}>{children}</FinancialYearContext.Provider>;
}

export function useFinancialYearStartMonth() {
  return useContext(FinancialYearContext);
}
