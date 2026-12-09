"use client";

import { useCallback } from "react";
import { useTheme } from "next-themes";
import { saveAppearanceSettings } from "@/modules/appearance/actions";
import { THEME_MODES, type ThemeMode } from "@/modules/appearance/appearance-options";

export function isThemeMode(value: string | undefined): value is ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value ?? "");
}

/** next-themes' theme, with changes also saved to the signed-in account. */
export function useAccountTheme() {
  const { theme, setTheme } = useTheme();
  const changeTheme = useCallback(
    (next: string) => {
      if (!isThemeMode(next)) return;
      setTheme(next);
      saveAppearanceSettings({ themeMode: next }).catch(() => {});
    },
    [setTheme],
  );
  return { theme, setTheme: changeTheme };
}
