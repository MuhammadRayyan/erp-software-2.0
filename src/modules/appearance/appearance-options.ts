/** Personal appearance choices, saved per user account so they follow the person to any device. */
export const THEME_FONTS = ["inter", "roboto", "opensans", "lato"] as const;
export const THEME_SIZES = ["small", "normal", "large"] as const;
export const THEME_MODES = ["light", "dark", "system"] as const;
export const TABLE_DENSITIES = ["compact", "default", "comfortable"] as const;

/** Colour styles: `data-accent` in globals.css. "paper" is plain paper greys with blue-black ink. */
export const THEME_ACCENTS = ["classic", "paper", "gulf", "palm", "plum", "graphite"] as const;
export const NAV_STYLES = ["light", "colour"] as const;
/** The last look on this browser, for the signed-out pages (sign-in). */
export const ACCENT_COOKIE = "ui-accent";
export const NAV_COOKIE = "ui-nav";

/** Row height, in the lists' Columns menu and under Appearance. */
export const ROW_HEIGHT_OPTIONS: { value: TableDensity; label: string }[] = [
  { value: "compact", label: "Small" },
  { value: "default", label: "Normal" },
  { value: "comfortable", label: "Large" },
];

export type ThemeAccent = (typeof THEME_ACCENTS)[number];
export type NavStyle = (typeof NAV_STYLES)[number];
export type ThemeFont = (typeof THEME_FONTS)[number];
export type ThemeSize = (typeof THEME_SIZES)[number];
export type ThemeMode = (typeof THEME_MODES)[number];
export type TableDensity = (typeof TABLE_DENSITIES)[number];

export interface AppearanceSettings {
  themeFont: ThemeFont;
  themeSize: ThemeSize;
  themeMode: ThemeMode;
  tableDensity: TableDensity;
  themeAccent: ThemeAccent;
  navStyle: NavStyle;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeFont: "inter",
  themeSize: "normal",
  themeMode: "system",
  tableDensity: "default",
  themeAccent: "classic",
  navStyle: "light",
};

function pick<T extends string>(options: readonly T[], value: string | null | undefined, fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function pickAccent(value: string | null | undefined): ThemeAccent {
  return pick(THEME_ACCENTS, value, DEFAULT_APPEARANCE.themeAccent);
}

export function pickNavStyle(value: string | null | undefined): NavStyle {
  return pick(NAV_STYLES, value, DEFAULT_APPEARANCE.navStyle);
}

/** Cleans stored values (DB row or cookies), falling back to the defaults. */
export function normalizeAppearance(raw: Partial<Record<keyof AppearanceSettings, string | null | undefined>>): AppearanceSettings {
  return {
    themeFont: pick(THEME_FONTS, raw.themeFont, DEFAULT_APPEARANCE.themeFont),
    themeSize: pick(THEME_SIZES, raw.themeSize, DEFAULT_APPEARANCE.themeSize),
    themeMode: pick(THEME_MODES, raw.themeMode, DEFAULT_APPEARANCE.themeMode),
    tableDensity: pick(TABLE_DENSITIES, raw.tableDensity, DEFAULT_APPEARANCE.tableDensity),
    themeAccent: pickAccent(raw.themeAccent),
    navStyle: pickNavStyle(raw.navStyle),
  };
}
