"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { saveUiState } from "@/modules/appearance/actions";
import { mergeUiState, type UiState } from "@/modules/appearance/ui-state";

type UiStateValue = { state: UiState; save: (change: UiState) => void };

const UiStateContext = createContext<UiStateValue>({ state: {}, save: () => {} });

/** Holds what the signed-in person's login remembers (see `UiState`); the root layout reads it, so pages draw right the first time. */
export function UiStateProvider({ initial, children }: { /** Unset when signed out: choices then last until the page is left. */ initial?: UiState; children: React.ReactNode }) {
  const [state, setState] = useState<UiState>(initial ?? {});
  const signedIn = initial !== undefined;
  const save = useCallback(
    (change: UiState) => {
      setState((current) => mergeUiState(current, change));
      // The choice already shows; when the save fails it is only not remembered.
      if (signedIn) saveUiState(change).catch(() => {});
    },
    [signedIn],
  );
  const value = useMemo(() => ({ state, save }), [state, save]);
  return <UiStateContext.Provider value={value}>{children}</UiStateContext.Provider>;
}

/** One remembered choice and how to change it; of groups and widths, pass only what changed. */
export function useUiState<K extends keyof UiState>(key: K): [UiState[K], (next: NonNullable<UiState[K]>) => void] {
  const { state, save } = useContext(UiStateContext);
  const set = useCallback((next: NonNullable<UiState[K]>) => save({ [key]: next }), [key, save]);
  return [state[key], set];
}
