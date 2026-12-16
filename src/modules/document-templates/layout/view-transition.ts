import { flushSync } from "react-dom";

/**
 * Runs a React state change as a view transition: the page cross-fades from
 * before to after (the length is set in globals.css). Changed at once where
 * the browser has no view transitions or the user asked for less motion.
 * Only for occasional, whole-page changes: the page ignores clicks while it
 * fades.
 */
export function withViewTransition(update: () => void) {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  if (reduced || typeof document.startViewTransition !== "function") {
    update();
    return;
  }
  quiet(document.startViewTransition(() => flushSync(update)));
}

/**
 * A transition's promises reject when a newer one skips it (or the tab is
 * hidden); the change itself is still made, so these are not errors.
 */
export function quiet(transition: ViewTransition) {
  const ignore = () => {};
  transition.ready.catch(ignore);
  transition.updateCallbackDone.catch(ignore);
  transition.finished.catch(ignore);
}
