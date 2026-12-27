import { ACCENT_COOKIE, NAV_COOKIE, type NavStyle, type ThemeAccent } from "@/modules/appearance/appearance-options";

function keep(cookie: string, attribute: "accent" | "nav", value: string) {
  if (document.documentElement.dataset[attribute] !== value) document.documentElement.dataset[attribute] = value;
  document.cookie = `${cookie}=${value}; path=/; max-age=31536000; SameSite=Lax`;
}

/** Shows a colour or sidebar style now. The cookie keeps it for the signed-out pages of this browser. */
export function applyColours({ themeAccent, navStyle }: { themeAccent?: ThemeAccent; navStyle?: NavStyle }) {
  if (themeAccent) keep(ACCENT_COOKIE, "accent", themeAccent);
  if (navStyle) keep(NAV_COOKIE, "nav", navStyle);
}
