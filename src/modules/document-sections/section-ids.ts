/** Ids for sections, columns and rows. crypto.randomUUID needs https, so fall back on plain http. */
export function newSectionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // Not a secure context.
    }
  }
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
