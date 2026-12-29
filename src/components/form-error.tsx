"use client";

import { useEffect, useRef } from "react";
import { markBypassBeforeUnload } from "@/hooks/use-unsaved-changes";
import { LinkedText } from "@/components/linked-text";
import type { DocumentLink } from "@/lib/document-links";
import { wayOutOf } from "@/lib/save-failure";

/** The top bar (56 px) and some air: a message under it can't be read. */
const TOP_BAR = 72;

/** What was typed is kept by the form and offered again (`useUnfinished`). */
function reload() {
  markBypassBeforeUnload();
  window.location.reload();
}

/**
 * A refusal above a form, with the way out beside it where there is one: sign
 * in again, or show what somebody else changed. Out of sight, above a long
 * form whose Save is at the bottom, it is brought into view, so a refused save
 * never looks like nothing happened (unless a field with the error has focus).
 */
export function FormError({ message, links, attempt }: { message?: string | null; /** The documents it names. */ links?: readonly DocumentLink[]; /** A new value for every refused save: the same message is brought into view again. */ attempt?: unknown }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!message) return;
    const frame = window.requestAnimationFrame(() => {
      const element = ref.current;
      if (!element || document.activeElement?.getAttribute("aria-invalid") === "true") return;
      const box = element.getBoundingClientRect();
      if (box.top < TOP_BAR || box.bottom > window.innerHeight) element.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [message, attempt]);
  if (!message) return null;
  const wayOut = wayOutOf(message);
  return (
    <p ref={ref} className="field-error" role="alert">
      <LinkedText text={message} links={links} newTab />
      {wayOut === "sign-in" && <>{" "}<a href="/login" target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">Sign in</a></>}
      {wayOut === "reload" && <>{" "}<button type="button" onClick={reload} className="font-medium underline underline-offset-2">Show the new version</button></>}
    </p>
  );
}
