type ErrorTracking = typeof import("@/sentry.browser");

let loading: Promise<ErrorTracking> | undefined;
let loaded: ErrorTracking | undefined;

/** Loads error tracking (`src/sentry.browser.ts`) once. */
export function loadErrorTracking(): Promise<ErrorTracking> {
  loading ??= import("@/sentry.browser").then((tracking) => (loaded = tracking));
  return loading;
}

/** Error tracking if it is there already: for calls that can be missed. */
export const loadedErrorTracking = () => loaded;

/** Sends an error to error tracking, loading it first when needed. */
export function captureBrowserException(error: unknown): void {
  loadErrorTracking().then((tracking) => tracking.captureException(error)).catch(() => undefined);
}
