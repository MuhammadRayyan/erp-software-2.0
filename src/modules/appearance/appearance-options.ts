/** Personal appearance choices, saved per user account so they follow the person to any device. */
export const THEME_FONTS = ["inter", "roboto", "opensans", "lato"] as const;
export const THEME_SIZES = ["small", "normal", "large"] as const;
export const THEME_MODES = ["light", "dark", "system"] as const;
export const TABLE_DENSITIES = ["compact", "default", "comfortable"] as const;

export type ThemeFont = (typeof THEME_FONTS)[number];
export type ThemeSize = (typeof THEME_SIZES)[number];
export type ThemeMode = (typeof THEME_MODES)[number];
export type TableDensity = (typeof TABLE_DENSITIES)[number];

export interface AppearanceSettings {
  themeFont: ThemeFont;
  themeSize: ThemeSize;
  themeMode: ThemeMode;
  tableDensity: TableDensity;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeFont: "inter",
  themeSize: "normal",
  themeMode: "system",
  tableDensity: "default",
};

function pick<T extends string>(options: readonly T[], value: string | null | undefined, fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Cleans stored values (DB row or cookies), falling back to the defaults. */
export function normalizeAppearance(raw: Partial<Record<keyof AppearanceSettings, string | null | undefined>>): AppearanceSettings {
  return {
    themeFont: pick(THEME_FONTS, raw.themeFont, DEFAULT_APPEARANCE.themeFont),
    themeSize: pick(THEME_SIZES, raw.themeSize, DEFAULT_APPEARANCE.themeSize),
    themeMode: pick(THEME_MODES, raw.themeMode, DEFAULT_APPEARANCE.themeMode),
    tableDensity: pick(TABLE_DENSITIES, raw.tableDensity, DEFAULT_APPEARANCE.tableDensity),
  };
}
