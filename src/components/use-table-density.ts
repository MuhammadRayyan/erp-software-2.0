"use client";

import { useCallback, useSyncExternalStore } from "react";
import { saveAppearanceSettings } from "@/modules/appearance/actions";
import { TABLE_DENSITIES, type TableDensity } from "@/modules/appearance/appearance-options";

export type { TableDensity };

const listeners = new Set<() => void>();

/** The root layout renders the account's density on <html>, so that is the source of truth on load. */
function readDocumentDensity(): TableDensity {
  const raw = document.documentElement.getAttribute("data-table-density");
  return (TABLE_DENSITIES as readonly string[]).includes(raw ?? "") ? (raw as TableDensity) : "default";
}

let currentDensity: TableDensity = typeof window === "undefined" ? "default" : readDocumentDensity();

/** Applies a density in this browser only (used when the account's value arrives). */
export function applyTableDensity(value: TableDensity) {
  currentDensity = value;
  document.documentElement.setAttribute("data-table-density", value);
  // Signed-out pages fall back to this cookie.
  document.cookie = `ui-density=${value}; path=/; max-age=31536000; SameSite=Lax`;
  listeners.forEach((listener) => listener());
}

export function getTableDensity(): TableDensity {
  return currentDensity;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Table row density, saved to the signed-in account so it follows the person to any device. */
export function useTableDensity() {
  const density = useSyncExternalStore(subscribe, getTableDensity, (): TableDensity => "default");
  const setDensity = useCallback((next: TableDensity) => {
    applyTableDensity(next);
    saveAppearanceSettings({ tableDensity: next }).catch(() => {});
  }, []);
  return { density, setDensity };
}
