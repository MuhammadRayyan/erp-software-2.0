"use client";

import { useEffect } from "react";
import { useTheme } from "next-themes";
import { applyTableDensity, getTableDensity } from "@/components/use-table-density";
import { saveAppearanceSettings, type AppearancePatch } from "@/modules/appearance/actions";
import { pickAccent, pickNavStyle, type TableDensity, type ThemeMode } from "@/modules/appearance/appearance-options";
import { applyColours } from "./colours";
import { isThemeMode } from "./use-account-theme";

export interface AccountAppearance {
  /** NULL until the account has a saved value. */
  themeMode: string | null;
  tableDensity: string | null;
  themeAccent: string | null;
  navStyle: string | null;
}

/**
 * Brings this browser in line with the signed-in account's theme and density,
 * so a new computer looks the same as the last one. When the account has no
 * value yet (set before these were saved per account), this browser's current
 * choice is saved to the account instead. Colours are never taken over from the
 * browser: whoever used it before may have chosen them.
 */
export function AccountAppearanceSync({ account }: { account: AccountAppearance }) {
  const { theme, setTheme } = useTheme();
  const { themeMode, tableDensity, themeAccent, navStyle } = account;

  useEffect(() => {
    const adopt: AppearancePatch = {};
    if (isThemeMode(themeMode ?? undefined)) {
      if (theme !== themeMode) setTheme(themeMode as ThemeMode);
    } else if (isThemeMode(theme)) {
      adopt.themeMode = theme;
    }
    if (tableDensity) {
      if (getTableDensity() !== tableDensity) applyTableDensity(tableDensity as TableDensity);
    } else {
      adopt.tableDensity = getTableDensity();
    }
    if (Object.keys(adopt).length > 0) saveAppearanceSettings(adopt).catch(() => {});
    // Only when the account's values change (first load, or after a font/size save refreshes the layout).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeMode, tableDensity]);

  useEffect(() => {
    applyColours({ themeAccent: pickAccent(themeAccent), navStyle: pickNavStyle(navStyle) });
  }, [themeAccent, navStyle]);

  return null;
}
