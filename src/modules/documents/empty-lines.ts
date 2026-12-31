const blank = (value: unknown) => value === undefined || value === null || value === false || String(value).trim() === "" || value === "false";
const zero = (value: unknown) => blank(value) || Number(value) === 0;

/**
 * A line nobody filled in: no item, no words and no price. Its quantity, tax
 * code, account and project come with every new line, so they don't count. A
 * line that belongs to another document's line is never empty.
 */
export function isEmptyLine(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const line = input as Record<string, unknown>;
  return blank(line.itemId) && blank(line.description) && zero(line.unitPrice) && zero(line.unitCost)
    && (blank(line.discountType) || line.discountType === "none")
    && Object.values((line.customFields as object | null) ?? {}).every(blank)
    && Object.entries(line).every(([key, value]) => !key.endsWith("LineId") || blank(value));
}

/** The lines without the empty ones; when all are empty the first stays, so that a draft always has a line. */
export function withoutEmptyLines<T>(lines: readonly T[]): T[] {
  const filled = lines.filter((line) => !isEmptyLine(line));
  return filled.length ? filled : lines.slice(0, 1);
}
