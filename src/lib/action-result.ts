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

/**
 * The message to show for a thrown error. Internal codes
 * ("PERMISSION_DENIED: …") stay in logs and tests, not on screen; anything
 * that is not an Error gets `fallback`.
 */
export function actionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message.replace(/^[A-Z][A-Z_]+:\s*/, "") : fallback;
}
