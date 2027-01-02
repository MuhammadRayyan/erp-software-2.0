"use client";

import * as React from "react";
import { requestWindowClose, useUnsavedChanges } from "@/hooks/use-unsaved-changes";

/**
 * One rule for every window and side panel: whatever closes it (Escape, a
 * click beside it, the cross, Cancel) asks first while something typed in it
 * is not saved. Closing it after a save is the caller's own state and asks
 * nothing.
 */
type Guard = { setTyped: (typed: boolean) => void; close: () => void; mayLose: () => boolean };
const GuardContext = React.createContext<Guard | null>(null);

/** A search or a file picker is not text somebody wrote. */
const NOT_TYPED = "[type=search], [type=file], [cmdk-input], [role=combobox]";

/**
 * For the roots of `Dialog` and `Sheet`. `unsaved`: the caller knows whether
 * there is something to lose (also choices without typing); `false` for a
 * window that keeps its text or has none. Without it, typing decides.
 */
export function useWindowGuard({ onOpenChange, unsaved }: { onOpenChange?: (open: boolean) => void; unsaved?: boolean }) {
  const typed = React.useRef(false);
  useUnsavedChanges(Boolean(unsaved));
  const mayLose = () => unsaved ?? typed.current;
  const change = (open: boolean) => {
    if (open || !mayLose()) return onOpenChange?.(open);
    requestWindowClose(() => {
      typed.current = false;
      onOpenChange?.(false);
    });
  };
  const setTyped = React.useCallback((next: boolean) => { typed.current = next; }, []);
  const guard: Guard = { setTyped, mayLose, close: () => change(false) };
  return { change, guard };
}

export function GuardProvider({ guard, children }: { guard: Guard; children?: React.ReactNode }) {
  return <GuardContext.Provider value={guard}>{children}</GuardContext.Provider>;
}

/** Inside the panel, which is there only while the window is open: each opening starts with nothing typed. */
export function GuardStart() {
  const setTyped = React.useContext(GuardContext)?.setTyped;
  React.useEffect(() => setTyped?.(false), [setTyped]);
  return null;
}

/** For the panel: notices typing, and lets Cancel follow the same rule as the cross. */
export function useGuardedPanel() {
  const guard = React.useContext(GuardContext);
  return {
    onInputCapture: (event: React.FormEvent<HTMLElement>) => {
      if (event.target instanceof Element && !event.target.matches(NOT_TYPED)) guard?.setTyped(true);
    },
    /** True when the click was a Cancel that is asked about first. */
    asks: (event: React.MouseEvent<HTMLElement>): boolean => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!guard?.mayLose() || !button || !/^(Cancel|Close)$/.test(button.textContent?.trim() ?? "")) return false;
      guard.close();
      return true;
    },
  };
}
