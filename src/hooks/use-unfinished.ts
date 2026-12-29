"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { keptTextKey, readKeptText, writeKeptText, type KeptText } from "@/lib/kept-text";
import { clashName, mergeTyped } from "@/lib/merge-typed";
import { RESUME } from "@/lib/way-back";

/** How long after the last change the text is kept, in case the browser itself stops. Leaving keeps it at once. */
const KEEP_AFTER_MS = 1_000;

export type Unfinished = {
  /** When the text on offer was left (null: nothing to offer). For `UnfinishedBanner`. */
  savedAt: number | null;
  resume: () => void;
  discard: () => void;
  /** What was typed and was also changed by somebody else, by name: the form shows their values until `useMine`. For `UnfinishedBanner`. */
  clash: { names: string[]; useMine: () => void; close: () => void } | null;
  /** For a page that stays open while its record is read again: what is typed goes on top of what there is now. */
  reread: (before: Record<string, unknown>, now: Record<string, unknown>) => void;
  /** How often text was put back: what follows a field by itself (default tax, item prices) then leaves the lines as they were typed. */
  putBackCount: number;
  /** The form was saved, or its text goes along to another form: nothing to keep, nothing to ask. */
  forget: () => void;
};

/** The label of a field on the screen: fields and custom fields carry their name as id. */
const labelOf = (key: string) =>
  document.querySelector(`label[for="${CSS.escape(key.replace(/^beside:/, "custom-field-"))}"]`)?.textContent?.replace(/\s*\*\s*$/, "").trim() || undefined;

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
  const [putBackCount, setPutBackCount] = useState(0);
  const [clash, setClash] = useState<{ names: string[]; shown: T; mine: T } | null>(null);
  // On a new form nobody else's work is at stake: a date or number it opens with today never wins over what was typed.
  const isNew = pathname.endsWith("/new");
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

  /** Puts typed text on the form as it is now, and says what both sides changed. */
  const putBack = useCallback((kept: Pick<KeptText, "base" | "typed">, onto: T) => {
    const { values: shown, clashes } = mergeTyped(kept, onto, isNew ? "typed" : "now");
    now.current.restore(shown);
    setPutBackCount((count) => count + 1);
    setClash(isNew || !clashes.length ? null : { names: [...new Set(clashes.map((one) => clashName(one, labelOf)))], shown, mine: mergeTyped(kept, onto, "typed").values });
  }, [isNew]);

  useUnsavedChanges(dirty, { textKept: keep });

  // What the form opened with, and what was left here before.
  useEffect(() => {
    if (!keep) return;
    base.current ??= JSON.parse(JSON.stringify(read())) as T;
    const kept = readKeptText(key);
    if (kept && resuming) return putBack(kept, read());
    offered.current = kept !== null;
    setOffer(kept);
  }, [keep, key, resuming, putBack]);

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
    if (offer) putBack(offer, read());
    offered.current = false;
    setOffer(null);
  }, [offer, putBack]);
  const discard = useCallback(() => {
    writeKeptText(key, null);
    offered.current = false;
    setOffer(null);
  }, [key]);
  const forget = useCallback(() => {
    done.current = true;
    if (keep) writeKeptText(key, null);
    setOffer(null);
    setClash(null);
  }, [keep, key]);
  const reread = useCallback((before: Record<string, unknown>, after: Record<string, unknown>) => {
    const typed = read();
    base.current = JSON.parse(JSON.stringify(after)) as T;
    putBack({ base: before, typed }, after as T);
  }, [putBack]);
  const useMine = useCallback(() => {
    // On top of the form as it is now: something may have been typed since.
    if (clash) {
      now.current.restore(mergeTyped({ base: clash.shown, typed: clash.mine }, read(), "typed").values);
      setPutBackCount((count) => count + 1);
    }
    setClash(null);
  }, [clash]);

  return useMemo(
    () => ({ savedAt: offer?.savedAt ?? null, resume, discard, clash: clash && { names: clash.names, useMine, close: () => setClash(null) }, reread, putBackCount, forget }),
    [offer, resume, discard, clash, useMine, reread, putBackCount, forget],
  );
}
