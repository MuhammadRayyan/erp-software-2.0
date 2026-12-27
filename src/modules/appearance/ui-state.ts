/**
 * Small things the app remembers about how a person left it: the narrow
 * sidebar, closed menu groups, the PDF fields panel, dragged column widths.
 * Saved per login (`user_settings.ui_state_json`), so they follow the person
 * to any browser and stay apart from whoever else uses this one. What may be
 * saved is checked in ui-state-schema.ts (kept apart: pages don't need it).
 */
export type UiState = {
  sidebarCollapsed?: boolean;
  /** Sidebar groups by key: true = closed. */
  closedMenuGroups?: Record<string, boolean>;
  /** The Fields panel beside a document's PDF. */
  pdfFieldsOpen?: boolean;
  /** Widths of a document's line columns, one layout per set of visible columns. */
  lineColumnWidths?: Record<string, Record<string, number>>;
};

/** Dragged layouts a login keeps; the ones changed longest ago go first. */
export const MAX_LINE_LAYOUTS = 24;

/**
 * Puts a change into what is saved. A change carries only what changed: one
 * group, one layout. So two tabs, or two quick clicks, never undo each other.
 */
export function mergeUiState(saved: UiState, change: UiState): UiState {
  const next = { ...saved, ...change };
  if (change.closedMenuGroups) {
    const groups = { ...saved.closedMenuGroups, ...change.closedMenuGroups };
    next.closedMenuGroups = Object.fromEntries(Object.entries(groups).filter(([, closed]) => closed));
  }
  if (change.lineColumnWidths) {
    const changed = change.lineColumnWidths;
    const others = Object.entries(saved.lineColumnWidths ?? {}).filter(([key]) => !(key in changed));
    next.lineColumnWidths = Object.fromEntries([...others, ...Object.entries(changed)].slice(-MAX_LINE_LAYOUTS));
  }
  return next;
}
