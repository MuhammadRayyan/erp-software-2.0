import { z } from "zod";
import { MAX_LINE_LAYOUTS, type UiState } from "./ui-state";

const uiStateShape = {
  sidebarCollapsed: z.boolean(),
  closedMenuGroups: z.record(z.string().max(80), z.boolean()).refine((groups) => Object.keys(groups).length <= 60),
  pdfFieldsOpen: z.boolean(),
  lineColumnWidths: z
    // The key names every visible column; custom fields make it long.
    .record(z.string().max(4000), z.record(z.string().max(80), z.number().positive().max(5000)))
    .refine((layouts) => Object.keys(layouts).length <= MAX_LINE_LAYOUTS && Object.values(layouts).every((layout) => Object.keys(layout).length <= 60)),
};

/** A change: only the parts that changed. */
export const uiStatePatchSchema = z.object(uiStateShape).partial().strict();

/** Reads the saved text; a part that is damaged or unknown is left out, the rest stays. */
export function parseUiState(json: string | null | undefined): UiState {
  if (!json) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const state: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(uiStateShape)) {
    const parsed = schema.safeParse((raw as Record<string, unknown>)[key]);
    if (parsed.success) state[key] = parsed.data;
  }
  return state as UiState;
}
