"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { keptTextKey, putBack, readKeptText, writeKeptText, type KeptText } from "@/lib/kept-text";
import { RESUME } from "@/lib/way-back";

/** How long after the last change the text is kept, in case the browser itself stops. Leaving keeps it at once. */
const KEEP_AFTER_MS = 1_000;

export type Unfinished = {
  /** When the text on offer was left (null: nothing to offer). For `UnfinishedBanner`. */
  savedAt: number | null;
  resume: () => void;
  discard: () => void;
  /** The form was saved, or its text goes along to another form: nothing to keep, nothing to ask. */
  forget: () => void;
};

/**
 * Nothing typed is ever lost: the text of a form with its own address is kept
 * in this tab until it is saved, and offered again when the form is opened
 * again, however it was left (a link, Back, a refresh, an ended session).
 * Leaving through a link asks first. `useSaveForm` does this for its forms;
 * a form with its own state calls it with everything that was typed as one
 * object, `values`, and `restore` to put one back. `keep: false` only asks
 * (a window, or text that must not be stored).
 */
export function useUnfinished<T extends Record<string, unknown>>({ dirty, values, restore, keep = true, name }: {
  dirty: boolean;
  values: T | (() => T);
  restore: (values: T) => void;
  keep?: boolean;
  /** On a page with several forms (settings tabs). */
  name?: string;
}): Unfinished {
  const pathname = usePathname();
  const search = useSearchParams();
  const key = keptTextKey(pathname, search, name);
  const resuming = search.has(RESUME);
  const [offer, setOffer] = useState<KeptText | null>(null);
  const base = useRef<T | null>(null);
  const done = useRef(false);
  // Older text stays on offer until the person does something in the form; what the form fills in by itself doesn't count.
  const offered = useRef(false);
  const touched = useRef(false);
  // What the browser's own events need to see, always of the last drawing.
  const now = useRef({ dirty, values, restore });
  now.current = { dirty, values, restore };

  const read = () => (typeof now.current.values === "function" ? now.current.values() : now.current.values);
  const store = useCallback(() => {
    if (!keep || !now.current.dirty || done.current || !base.current || (offered.current && !touched.current)) return;
    writeKeptText(key, { savedAt: Date.now(), base: base.current, typed: read() });
    if (offered.current) setOffer(null);
    offered.current = false;
  }, [keep, key]);

  useUnsavedChanges(dirty, { textKept: keep });

  // What the form opened with, and what was left here before.
  useEffect(() => {
    if (!keep) return;
    base.current ??= JSON.parse(JSON.stringify(read())) as T;
    const kept = readKeptText(key);
    if (kept && resuming) return now.current.restore(putBack(kept, read()));
    offered.current = kept !== null;
    setOffer(kept);
  }, [keep, key, resuming]);

  // Leaving in any way keeps the text.
  useEffect(() => {
    if (!keep) return;
    const onHide = () => { if (document.visibilityState === "hidden") store(); };
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", onHide);
      store();
    };
  }, [keep, store]);

  // While typing: a moment after the last change. Back to what was there: nothing is kept.
  const wasDirty = useRef(false);
  useEffect(() => {
    if (!keep) return;
    if (!dirty) {
      if (wasDirty.current) writeKeptText(key, null);
      wasDirty.current = false;
      return;
    }
    wasDirty.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      touched.current = true;
      clearTimeout(timer);
      timer = setTimeout(store, KEEP_AFTER_MS);
    };
    timer = setTimeout(store, KEEP_AFTER_MS);
    const events = ["input", "change", "click", "keyup"] as const;
    for (const event of events) document.addEventListener(event, later, true);
    return () => {
      clearTimeout(timer);
      for (const event of events) document.removeEventListener(event, later, true);
    };
  }, [keep, key, dirty, store]);

  const resume = useCallback(() => {
    if (offer) now.current.restore(putBack(offer, read()));
    offered.current = false;
    setOffer(null);
  }, [offer]);
  const discard = useCallback(() => {
    writeKeptText(key, null);
    offered.current = false;
    setOffer(null);
  }, [key]);
  const forget = useCallback(() => {
    done.current = true;
    if (keep) writeKeptText(key, null);
    setOffer(null);
  }, [keep, key]);

  return useMemo(() => ({ savedAt: offer?.savedAt ?? null, resume, discard, forget }), [offer, resume, discard, forget]);
}
