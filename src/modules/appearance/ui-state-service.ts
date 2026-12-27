import "server-only";

import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { userSettings } from "@/core/db/system-schema";
import { mergeUiState, type UiState } from "./ui-state";
import { parseUiState } from "./ui-state-schema";

/** Merges a checked change into what the login remembers, in one step: two saves at once both stay. */
export function rememberUiState(userId: string, change: UiState) {
  getSystemDb().transaction((tx) => {
    const saved = tx.select({ json: userSettings.uiStateJson }).from(userSettings).where(eq(userSettings.userId, userId)).get();
    const uiStateJson = JSON.stringify(mergeUiState(parseUiState(saved?.json), change));
    tx.insert(userSettings).values({ userId, uiStateJson }).onConflictDoUpdate({ target: userSettings.userId, set: { uiStateJson } }).run();
  }, { behavior: "immediate" });
}
