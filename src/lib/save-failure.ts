/**
 * Why a save did not go through although nothing is wrong with what was typed:
 * the session ended, the connection is gone, the app was updated, or somebody
 * else changed the record. Each has one text, said the same way by every form
 * (`FormError` puts the way out beside it).
 */
export const SIGNED_OUT = "You are signed out. Sign in, then save again. What you typed is still here.";
const NO_CONNECTION = "No connection. What you typed is still here. Try again in a moment.";
const APP_UPDATED = "The app was updated. Reload the page, then continue with what you typed.";

const SIGNED_OUT_DIGEST = "ERP_SIGNED_OUT";

/** Thrown to a server action whose session has ended. The digest survives where Next.js hides an error's text. */
export class SignedOutError extends Error {
  readonly digest = SIGNED_OUT_DIGEST;
  constructor() {
    super(SIGNED_OUT);
    this.name = "SignedOutError";
  }
}

/** The text for a request that never reached the app, or that it could not take; null for any other error. */
export function connectionFailure(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if ((error as { digest?: unknown }).digest === SIGNED_OUT_DIGEST || error.message === SIGNED_OUT) return SIGNED_OUT;
  if (error.name === "UnrecognizedActionError" || /Server Action .* was not found/.test(error.message)) return APP_UPDATED;
  if (/Failed to fetch|NetworkError|Load failed|network connection was lost|ERR_(INTERNET|NETWORK|CONNECTION)/i.test(error.message)) return NO_CONNECTION;
  return null;
}

/** The end of every refusal because of somebody else's change (`assertUnchanged`). */
export const CHANGED_AFTER_OPENING = "after you opened it";

export type WayOut = "sign-in" | "reload" | "reconciliation";

/** What the person can do about a refused save, if there is one thing. */
export function wayOutOf(message: string): WayOut | null {
  if (message === SIGNED_OUT) return "sign-in";
  if (message.includes("It is in the reconciliation of ")) return "reconciliation";
  return message === APP_UPDATED || message.includes(CHANGED_AFTER_OPENING) ? "reload" : null;
}
