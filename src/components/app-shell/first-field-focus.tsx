"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/** Fields one can type into or choose from, in the order of the page. */
const FIELDS = 'input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [aria-hidden="true"]), textarea, button[role="combobox"]';
/** A list, menu or window opened from the form. */
const OPENED = '[role="combobox"][aria-expanded="true"], [aria-haspopup][data-state="open"]';
/** A page may still be loading its form. */
const GIVE_UP_MS = 4_000;

const isEmpty = (field: HTMLElement) => (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value === "" : !field.dataset.value);

/**
 * On the page of a new record the cursor waits in the first empty field, so one
 * can type at once (on a list of names that opens its search). Not on touch
 * screens, where it would bring up the keyboard, and not once somebody has
 * clicked or typed. Fields with their own `autoFocus` keep it.
 */
export function FirstFieldFocus() {
  const pathname = usePathname();
  useEffect(() => {
    if (!/\/new$/.test(pathname) || window.matchMedia("(pointer: coarse)").matches) return;
    let timer = 0;
    const stop = () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("keydown", stop, true);
    };
    const started = Date.now();
    const look = () => {
      // Some forms (a payslip) are not a <form>; wait a little for one before taking the page.
      const form = document.querySelector("main form") ?? (Date.now() - started > 700 ? document.querySelector("main") : null);
      if ((form && form !== document.activeElement && form.contains(document.activeElement)) || Date.now() - started > GIVE_UP_MS) return stop();
      if (!form) return;
      // Opened before this could hear the click: taking the cursor would close it again.
      if (form.querySelector(OPENED)) return stop();
      const fields = [...form.querySelectorAll<HTMLElement>(FIELDS)].filter((field) => field.offsetParent !== null && !field.matches(":disabled, [readonly]"));
      const first = fields.find(isEmpty);
      // Filled in from another document: nothing to begin with.
      if (first && fields.indexOf(first) < 6) first.focus({ preventScroll: true });
      stop();
    };
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
    timer = window.setInterval(look, 60);
    return stop;
  }, [pathname]);
  return null;
}
