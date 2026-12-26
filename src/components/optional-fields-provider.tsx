"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Settings → Document defaults → Form defaults → "Optional fields as tick boxes".
 * On (the default): each optional field hides behind its tick box. Off: every
 * optional field is always shown, with its name as a normal label.
 *
 * Apart from `reveal-field.tsx` because the business layout provides it: that
 * file brings the form library, which most pages don't need.
 */
const OptionalFieldsContext = createContext(true);

export function OptionalFieldsProvider({ asTickBoxes, children }: { asTickBoxes: boolean; children: ReactNode }) {
  return <OptionalFieldsContext.Provider value={asTickBoxes}>{children}</OptionalFieldsContext.Provider>;
}

export function useOptionalFieldsAsTickBoxes() {
  return useContext(OptionalFieldsContext);
}
