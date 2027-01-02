"use client";

import { useEffect } from "react";

export const CONFIRM_LEAVE_EVENT = "erp:confirm-leave";
/** Fired when the last form with unsaved changes is gone (saved and left, or reset). */
export const GUARD_RELEASED_EVENT = "erp:guard-released";
/** The one question before anything typed is left behind, on a page or in a window. */
export const LEAVE_QUESTION = {
  title: "Leave without saving?",
  kept: "What you typed is kept in this tab. Open this form again to continue.",
  lost: "What you typed will be lost.",
  leave: "Leave",
  stay: "Stay",
};
let bypassBeforeUnload = false;
let activeDirtyForms = 0;
/** Dirty forms whose text is kept in this tab (`useUnfinished`). */
let formsKeepingText = 0;

export type ConfirmLeaveDetail = {
  href: string;
  isSameOrigin: boolean;
  onConfirm?: () => void;
  /** The link replaces the form in the browser's history (Cancel). */
  replace?: boolean;
  /** What was typed is kept in this tab: leaving does not lose it. */
  textKept?: boolean;
};

export function markBypassBeforeUnload() {
  bypassBeforeUnload = true;
  window.setTimeout(() => {
    bypassBeforeUnload = false;
  }, 500);
}

/** Asks the same question before a window with typed text closes (`useWindowGuard`). */
export function requestWindowClose(close: () => void) {
  window.dispatchEvent(new CustomEvent<ConfirmLeaveDetail>(CONFIRM_LEAVE_EVENT, { detail: { href: "#window", isSameOrigin: true, onConfirm: close } }));
}

export function requestGuardedNavigation(href: string, navigate: () => void) {
  if (typeof window === "undefined" || activeDirtyForms <= 0) {
    navigate();
    return;
  }
  window.dispatchEvent(
    new CustomEvent<ConfirmLeaveDetail>(CONFIRM_LEAVE_EVENT, {
      detail: { href, isSameOrigin: true, onConfirm: navigate, textKept: formsKeepingText > 0 && formsKeepingText === activeDirtyForms },
    }),
  );
}

/** On a link that takes the form's place in the history (Cancel). */
export const REPLACE_ATTRIBUTE = "data-replace";

/** On a link out of a form that comes back to it (`DetourLink`, "resume"): the text is put back then, so nothing is asked. */
export const NO_QUESTION_ATTRIBUTE = "data-comes-back";

/**
 * Asks before a link, a refresh or closing the tab leaves unsaved text behind
 * (`<UnsavedChangesModalHost />` shows the question). `textKept`: the text is
 * kept in this tab, and the question says so. Forms use it through
 * `useUnfinished` or `useSaveForm`; settings pages on their own.
 */
export function useUnsavedChanges(isDirty: boolean, options: { textKept?: boolean } = {}) {
  const textKept = Boolean(options.textKept);
  useEffect(() => {
    if (!isDirty) return;
    activeDirtyForms += 1;
    if (textKept) formsKeepingText += 1;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (bypassBeforeUnload) return;
      e.preventDefault();
      e.returnValue = "";
    };

    const handleClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!(e.target instanceof Element)) return;
      const target = e.target.closest("a");
      if (!target) return;
      const href = target.getAttribute("href");
      if (
        !href ||
        href.startsWith("#") ||
        href.startsWith("javascript:") ||
        href.startsWith("mailto:") ||
        href.startsWith("tel:")
      ) {
        return;
      }
      if (target.target.toLowerCase() === "_blank" || target.hasAttribute("download")) return;
      if (textKept && target.hasAttribute(NO_QUESTION_ATTRIBUTE)) return;

      let isSameOrigin = href.startsWith("/");
      let targetHref = href;
      try {
        const parsed = new URL(target.href, window.location.href);
        if (parsed.href === window.location.href) return;
        isSameOrigin = parsed.origin === window.location.origin;
        if (isSameOrigin) {
          targetHref = `${parsed.pathname}${parsed.search}${parsed.hash}`;
        }
      } catch {
        // Keep raw href fallback
      }

      e.preventDefault();
      e.stopPropagation();

      window.dispatchEvent(
        new CustomEvent<ConfirmLeaveDetail>(CONFIRM_LEAVE_EVENT, {
          detail: { href: targetHref, isSameOrigin, textKept, replace: target.hasAttribute(REPLACE_ATTRIBUTE) },
        }),
      );
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("click", handleClick, true);

    return () => {
      activeDirtyForms = Math.max(0, activeDirtyForms - 1);
      if (textKept) formsKeepingText = Math.max(0, formsKeepingText - 1);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("click", handleClick, true);
      // A "Leave this page?" dialog raised while a save was still running must not
      // outlive the form: once nothing unsaved is left, the host closes it.
      // Checked after the current commit, so an effect re-run (cleanup then setup) doesn't count.
      queueMicrotask(() => {
        if (activeDirtyForms === 0) window.dispatchEvent(new Event(GUARD_RELEASED_EVENT));
      });
    };
  }, [isDirty, textKept]);
}
