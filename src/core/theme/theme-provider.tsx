"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import { UnsavedChangesModalHost } from "@/components/unsaved-changes-modal-host";
import type { UiState } from "@/modules/appearance/ui-state";
import { AccountAppearanceSync, type AccountAppearance } from "./account-appearance-sync";
import { UiStateProvider } from "./ui-state-provider";

export function ThemeProvider({
  children,
  nonce,
  account,
  uiState,
}: {
  children: React.ReactNode;
  nonce?: string;
  /** The signed-in account's saved look; unset when signed out. */
  account?: AccountAppearance;
  /** What the signed-in account remembers of the interface; unset when signed out. */
  uiState?: UiState;
}) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
      {account && <AccountAppearanceSync account={account} />}
      <UiStateProvider initial={uiState}>{children}</UiStateProvider>
      <UnsavedChangesModalHost />
    </NextThemesProvider>
  );
}
