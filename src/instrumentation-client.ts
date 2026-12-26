import { captureBrowserException, loadErrorTracking, loadedErrorTracking } from "@/lib/browser-error-tracking";

// Runs before the page becomes interactive, so it stays small.

// zod compiles its checks with `new Function` unless told not to, which the
// Content-Security-Policy refuses. Set where zod keeps its configuration, so
// that pages without a form don't load zod for this line.
const zodGlobal = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
zodGlobal.__zod_globalConfig = { ...zodGlobal.__zod_globalConfig, jitless: true };

// Error tracking loads when the page is done and the browser is idle. Errors
// before that are kept and sent then.
const early: unknown[] = [];
const keepError = (event: ErrorEvent) => void early.push(event.error ?? event.message);
const keepRejection = (event: PromiseRejectionEvent) => void early.push(event.reason);
window.addEventListener("error", keepError);
window.addEventListener("unhandledrejection", keepRejection);

function startErrorTracking() {
  loadErrorTracking()
    .then(() => {
      window.removeEventListener("error", keepError);
      window.removeEventListener("unhandledrejection", keepRejection);
      for (const error of early.splice(0, 10)) captureBrowserException(error);
    })
    .catch(() => undefined);
}

function whenIdle() {
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(startErrorTracking, { timeout: 5_000 });
  else window.setTimeout(startErrorTracking, 1_500);
}

if (document.readyState === "complete") whenIdle();
else window.addEventListener("load", whenIdle, { once: true });

export function onRouterTransitionStart(...args: Parameters<NonNullable<ReturnType<typeof loadedErrorTracking>>["captureRouterTransitionStart"]>) {
  loadedErrorTracking()?.captureRouterTransitionStart(...args);
}
