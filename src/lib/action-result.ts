/**
 * The one result shape for server actions: success is the absence of
 * `error`. Extra data rides along on success (`ActionResult<{ id: string }>`).
 * `fieldErrors` maps form field names to messages (see zod-errors.ts).
 */
export type ActionResult<T extends object = object> =
  | ({ error?: undefined; fieldErrors?: undefined } & T)
  // The success fields read as `undefined` on failure, so callers can write
  // `if (result.error) …; result.id` without a type guard.
  | ({ error: string; fieldErrors?: Record<string, string[]> } & { [K in keyof T]?: undefined });

// Text that is never meant for people: network and JSON failures, the redacted
// error Next.js throws for a failed server action in production, database
// errors and runtime internals.
const TECHNICAL_MESSAGE =
  /Failed to fetch|fetch failed|NetworkError|Load failed|Unexpected (token|end of JSON)|Server Components render|NEXT_[A-Z]|SQLITE_[A-Z]|SqliteError|constraint failed|is not a function|Cannot read propert|\n\s+at /i;

/**
 * The message to show for a thrown error. Internal codes
 * ("PERMISSION_DENIED: …") stay in logs and tests, not on screen; anything
 * that is not an Error, or reads as a technical failure (network, JSON,
 * database, runtime), gets `fallback`.
 */
export function actionErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError) return fallback;
  if (TECHNICAL_MESSAGE.test(error.message)) return fallback;
  const message = error.message.replace(/^[A-Z][A-Z_]+:\s*/, "").trim();
  return message || fallback;
}
