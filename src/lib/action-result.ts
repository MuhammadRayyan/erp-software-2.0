import { nameDraft } from "@/lib/document-name";
import { connectionFailure } from "@/lib/save-failure";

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

/** Set on the server (see instrumentation.ts) to record unexpected action errors; absent in the browser. */
const ACTION_ERROR_REPORTER = Symbol.for("erp.actionErrorReporter");
type ActionErrorReporter = (error: unknown) => void;

export function setActionErrorReporter(reporter: ActionErrorReporter): void {
  (globalThis as { [ACTION_ERROR_REPORTER]?: ActionErrorReporter })[ACTION_ERROR_REPORTER] = reporter;
}

function reportUnexpected(error: unknown): void {
  // Redirects and not-found are control flow, not failures.
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR)/.test(digest)) return;
  try {
    (globalThis as { [ACTION_ERROR_REPORTER]?: ActionErrorReporter })[ACTION_ERROR_REPORTER]?.(error);
  } catch {
    // Reporting must never change what the person sees.
  }
}

/**
 * A server action that ends by opening another page (redirect) can surface the
 * redirect to the caller while the browser moves on: that is success, not an
 * error, so callers skip their error message for it.
 */
export function isRedirectError(error: unknown) {
  return error instanceof Error && (error.message === "NEXT_REDIRECT" || String((error as { digest?: unknown }).digest ?? "").startsWith("NEXT_REDIRECT"));
}

type AnyKeyOf<T> = T extends unknown ? keyof T : never;
/** A refusal in the shape of an action's own answers, so `result.id` can be read after `if (result.error)`. */
type Refused<T> = { error: string; fieldErrors?: undefined } & { [K in Exclude<AnyKeyOf<T>, "error" | "fieldErrors">]?: undefined };

/**
 * The answer of a server action called from the browser. When the request
 * itself fails (no connection, signed out, too large to send) that is a
 * refusal like any other: the form or window says so, keeps what was typed and
 * works again. Every form and window asks its action through this.
 */
export async function saveAnswer<T>(save: Promise<T>): Promise<T | Refused<T>> {
  try {
    return await save;
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, "This could not be sent. Try again; if a document has very long tables, split it into two.") } as Refused<T>;
  }
}

/** For somebody suspended from a business, on its page and when a form they had open is saved. */
export const NO_LONGER_ACCESS = "You no longer have access to this business. Ask its owner.";

/**
 * The message to show for a thrown error. Internal codes
 * ("PERMISSION_DENIED: …") stay in logs and tests, not on screen; anything
 * that is not an Error, or reads as a technical failure (JSON, database,
 * runtime), gets `fallback` and is recorded in the error log. A lost
 * connection or an ended session has its own text.
 */
export function actionErrorMessage(error: unknown, fallback: string): string {
  const failure = connectionFailure(error);
  if (failure) return failure;
  if (
    !(error instanceof Error) ||
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    TECHNICAL_MESSAGE.test(error.message)
  ) {
    reportUnexpected(error);
    return fallback;
  }
  if (error.message === "BUSINESS_ACCESS_DENIED") return NO_LONGER_ACCESS;
  const message = error.message.replace(/^[A-Z][A-Z_]+:\s*/, "").trim();
  return nameDraft(message).text || fallback;
}

/**
 * A refusal that belongs to one form field (`documentDiscountValue`,
 * `lines.1.taxCodeId`): services throw it, and save actions return it as that
 * field's error as well as the form message (`actionFieldErrors`).
 */
export class FieldInputError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = "FieldInputError";
    this.field = field;
  }
}

/** The field error a thrown `FieldInputError` carries, for an action result; undefined otherwise. */
export function actionFieldErrors(error: unknown): Record<string, string[]> | undefined {
  return error instanceof FieldInputError ? { [error.field]: [error.message] } : undefined;
}
