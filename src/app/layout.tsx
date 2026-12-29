import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { cookies, headers } from "next/headers";
import { ThemedToaster } from "@/components/ui/themed-toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavigationProgress } from "@/components/navigation-progress";
import { DatePickerAssist } from "@/components/date-picker-assist";
import { NumberFieldAssist } from "@/components/number-field-assist";
import { Suspense } from "react";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { ThemeProvider } from "@/core/theme/theme-provider";
import { getCurrentSession } from "@/core/auth/session";
import { getSystemDb } from "@/core/db/system";
import { userSettings } from "@/core/db/system-schema";
import { eq } from "drizzle-orm";
import { ACCENT_COOKIE, NAV_COOKIE, normalizeAppearance } from "@/modules/appearance/appearance-options";
import { parseUiState } from "@/modules/appearance/ui-state-schema";
import "./globals.css";

// Keep Inter via next/font for default rendering (prevents FOUC on first paint)
const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

const FONT_FAMILIES = {
  inter: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  roboto: "Roboto, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  opensans: "'Open Sans', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  lato: "Lato, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
} as const;

type FontKey = keyof typeof FONT_FAMILIES;

function isFontKey(value: string): value is FontKey {
  return value in FONT_FAMILIES;
}

export const metadata: Metadata = {
  title: { default: "UAE Manager", template: "%s · UAE Manager" },
  description: "Compact, modern accounting for real businesses.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = await getCurrentSession();

  // Signed in: the account's saved choices, so they follow the person to any device.
  // Signed out: the cookies left by the last save on this browser.
  const cookieStore = await cookies();
  const settings = session?.user
    ? await getSystemDb().select().from(userSettings).where(eq(userSettings.userId, session.user.id)).get()
    : undefined;
  const appearance = normalizeAppearance({
    themeFont: settings?.themeFont ?? cookieStore.get("ui-font")?.value,
    themeSize: settings?.themeSize ?? cookieStore.get("ui-size")?.value,
    tableDensity: settings?.tableDensity ?? cookieStore.get("ui-density")?.value,
    // Signed in without a choice of their own: the standard colours, not those of the last person here.
    themeAccent: session?.user ? settings?.themeAccent : cookieStore.get(ACCENT_COOKIE)?.value,
    navStyle: session?.user ? settings?.navStyle : cookieStore.get(NAV_COOKIE)?.value,
  });
  const fontKey: FontKey = isFontKey(appearance.themeFont) ? appearance.themeFont : "inter";
  const themeSize = appearance.themeSize;
  const themeDensity = appearance.tableDensity;

  const fontFamily = FONT_FAMILIES[fontKey];
  // Set by src/proxy.ts; next-themes' inline theme script needs it under the nonce CSP.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-font={fontKey}
      data-size={themeSize}
      data-table-density={themeDensity}
      data-accent={appearance.themeAccent}
      data-nav={appearance.navStyle}
      className={inter.variable}
    >
      <body style={{ fontFamily }}>
        <NuqsAdapter>
          <ThemeProvider
            nonce={nonce}
            account={session?.user ? { themeMode: settings?.themeMode ?? null, tableDensity: settings?.tableDensity ?? null, themeAccent: settings?.themeAccent ?? null, navStyle: settings?.navStyle ?? null } : undefined}
            uiState={session?.user ? parseUiState(settings?.uiStateJson) : undefined}
          >
            {/* Root provider so tooltips also work outside the business shell (/businesses, /setup, sign-in). */}
            <TooltipProvider>
              {/* useSearchParams needs a Suspense boundary on statically rendered pages. */}
              <Suspense fallback={null}>
                <NavigationProgress />
              </Suspense>
              {children}
              <ThemedToaster />
              <DatePickerAssist />
              <NumberFieldAssist />
            </TooltipProvider>
          </ThemeProvider>
        </NuqsAdapter>
      </body>
    </html>
  );
}
