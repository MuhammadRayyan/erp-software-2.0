"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import { z } from "zod";
import { UnsavedChangesModalHost } from "@/components/unsaved-changes-modal-host";
import { AccountAppearanceSync, type AccountAppearance } from "./account-appearance-sync";

if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

export function ThemeProvider({
  children,
  nonce,
  account,
}: {
  children: React.ReactNode;
  nonce?: string;
  /** The signed-in account's saved theme and density; unset when signed out. */
  account?: AccountAppearance;
}) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
      {account && <AccountAppearanceSync account={account} />}
      {children}
      <UnsavedChangesModalHost />
    </NextThemesProvider>
  );
}
