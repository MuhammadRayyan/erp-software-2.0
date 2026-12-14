"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { parseSavedColumnChoices, type SavedColumnChoices } from "@/components/column-chooser-model";

/**
 * Saved column (or card) choices shared by list tables and dashboard widgets:
 * `true`/`false` per id, and for list tables the column order under `$order`.
 * Older saved maps hold only the booleans and read the same way.
 */
export type ColumnVisibility = SavedColumnChoices;

const STORAGE_PREFIX = "uaemanager.cols.";
/** Set while a change has not reached the server yet, so a reload keeps it over the (older) server copy. */
const UNSYNCED_PREFIX = "uaemanager.cols-unsynced.";

type StoreEntry = { base: ColumnVisibility; value: ColumnVisibility };

// Module-level external store: the saved choices per storage key plus their
// subscribers. All components using the same key re-render together.
const entries = new Map<string, StoreEntry>();
const listeners = new Map<string, Set<() => void>>();

const EMPTY: ColumnVisibility = Object.freeze({}) as ColumnVisibility;

function notify(storageKey: string) {
  listeners.get(storageKey)?.forEach((listener) => listener());
}

/** Clears the in-memory column choices store and notifies subscribers. */
export function clearColumnVisibilityCache(): void {
  entries.clear();
  for (const subscribers of listeners.values()) {
    for (const listener of subscribers) listener();
  }
}

function readLocal(storageKey: string): ColumnVisibility | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    return raw ? parseSavedColumnChoices(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

function isUnsynced(storageKey: string): boolean {
  try {
    return window.localStorage.getItem(`${UNSYNCED_PREFIX}${storageKey}`) !== null;
  } catch {
    return false;
  }
}

function writeLocal(storageKey: string, value: ColumnVisibility, unsynced: boolean) {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, JSON.stringify(value));
    if (unsynced) window.localStorage.setItem(`${UNSYNCED_PREFIX}${storageKey}`, "1");
  } catch {
    // Persistence is best-effort (private mode / quota exceeded).
  }
}

function markSynced(storageKey: string) {
  try {
    window.localStorage.removeItem(`${UNSYNCED_PREFIX}${storageKey}`);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * The choices to use for a key. With a server copy, the server wins unless
 * this browser holds a change the server has not acknowledged yet (a reload
 * right after a click, or an offline save). Without one, the browser copy is
 * used. `base` must be referentially stable between renders (the server prop
 * is) so the snapshot stays cached while nothing changes.
 */
function entryFor(storageKey: string, base: ColumnVisibility, hasServerCopy: boolean): StoreEntry {
  const existing = entries.get(storageKey);
  if (existing && existing.base === base) return existing;
  let value = base;
  if (typeof window !== "undefined") {
    const local = readLocal(storageKey);
    if (local && (!hasServerCopy || isUnsynced(storageKey))) value = local;
  }
  const entry: StoreEntry = { base, value };
  entries.set(storageKey, entry);
  return entry;
}

/** Optional server sync: choices are also saved per user and business via the preferences API. */
export type ServerSyncConfig = {
  /** Active business id — must match the URL param. */
  businessId: string;
  /**
   * Server-loaded choices for this storage key (decoded with
   * `decodeColumnSnapshots`). Used for the server render and the first
   * client render, so both agree on which columns show — no hydration
   * mismatch, no flicker.
   */
  serverSnapshot?: ColumnVisibility;
};

const SERVER_DEBOUNCE_MS = 500;

type PendingWrite = { businessId: string; preferenceKey: string; payload: string; storageKey: string; timer: ReturnType<typeof setTimeout> | null };
const pendingWrites = new Map<string, PendingWrite>();
let writeChain: Promise<void> = Promise.resolve();
let flushOnHideInstalled = false;

function sendWrite(write: PendingWrite, keepalive = false) {
  const run = async () => {
    try {
      const response = await fetch(`/api/businesses/${write.businessId}/preferences`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferences: { [write.preferenceKey]: write.payload } }),
        keepalive,
      });
      // Only clear the marker when no newer change is waiting for this key.
      if (response.ok && !pendingWrites.has(write.storageKey)) markSynced(write.storageKey);
    } catch {
      // Best-effort: the browser copy keeps the choice and stays marked
      // unsynced, so the next page load sends it again.
    }
  };
  // One save at a time keeps the preferences endpoint write-consistent.
  writeChain = writeChain.then(run, run);
}

function flushPendingWrites() {
  for (const [key, write] of pendingWrites) {
    if (write.timer) clearTimeout(write.timer);
    pendingWrites.delete(key);
    sendWrite(write, true);
  }
}

function queueServerWrite(businessId: string, baseStorageKey: string, storageKey: string, value: ColumnVisibility) {
  if (!flushOnHideInstalled && typeof window !== "undefined") {
    flushOnHideInstalled = true;
    // Leaving the page within the debounce window still saves the change.
    window.addEventListener("pagehide", flushPendingWrites);
  }
  const previous = pendingWrites.get(storageKey);
  if (previous?.timer) clearTimeout(previous.timer);
  const write: PendingWrite = { businessId, preferenceKey: `cols.${baseStorageKey}`, payload: JSON.stringify(value), storageKey, timer: null };
  write.timer = setTimeout(() => {
    pendingWrites.delete(storageKey);
    sendWrite(write);
  }, SERVER_DEBOUNCE_MS);
  pendingWrites.set(storageKey, write);
}

/**
 * Saved column choices for one storage key: the browser copy under
 * `uaemanager.cols.<businessId>.<storageKey>` (fast, works offline) and, with
 * a business id, the per-user server copy under `cols.<storageKey>` so choices
 * follow the user to other devices.
 *
 * Returns the saved map as stored (only what the user changed) and `save`,
 * which replaces it (or applies an updater). Callers merge it over their own
 * defaults. The server render and the matching first client render use the
 * server copy; the browser copy is applied after hydration through
 * useSyncExternalStore, so this never causes a hydration mismatch.
 */
export function useSavedColumnChoices(baseStorageKey: string, serverSync?: ServerSyncConfig) {
  // Choices are per business (the server store is per user and business), so
  // the browser copy is too.
  const businessId = serverSync?.businessId ?? "";
  const storageKey = businessId ? `${businessId}.${baseStorageKey}` : baseStorageKey;
  const hasServerCopy = serverSync?.serverSnapshot !== undefined;
  const base = serverSync?.serverSnapshot ?? EMPTY;

  const subscribe = useCallback(
    (listener: () => void) => {
      let subscribers = listeners.get(storageKey);
      if (!subscribers) {
        subscribers = new Set();
        listeners.set(storageKey, subscribers);
      }
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    [storageKey],
  );

  const getSnapshot = useCallback(() => entryFor(storageKey, base, hasServerCopy).value, [storageKey, base, hasServerCopy]);
  const getServerSnapshot = useCallback(() => base, [base]);
  const saved = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const save = useCallback(
    (update: ColumnVisibility | ((current: ColumnVisibility) => ColumnVisibility)) => {
      const current = entryFor(storageKey, base, hasServerCopy).value;
      const next = typeof update === "function" ? update(current) : update;
      entries.set(storageKey, { base, value: next });
      writeLocal(storageKey, next, Boolean(businessId));
      if (businessId) queueServerWrite(businessId, baseStorageKey, storageKey, next);
      notify(storageKey);
    },
    [storageKey, base, hasServerCopy, businessId, baseStorageKey],
  );

  // A change that never reached the server (offline, closed tab) is sent again.
  useEffect(() => {
    if (!businessId || !isUnsynced(storageKey) || pendingWrites.has(storageKey)) return;
    const local = readLocal(storageKey);
    if (local) queueServerWrite(businessId, baseStorageKey, storageKey, local);
  }, [businessId, baseStorageKey, storageKey]);

  return { saved, save };
}

/**
 * Show/hide map for overview cards and sections: `initial` holds every id with
 * its default, saved choices override it. `toggle` flips one id (undefined
 * counts as shown); `setAll` replaces the map or applies an updater.
 */
export function useColumnVisibility(baseStorageKey: string, initial: Record<string, boolean>, serverSync?: ServerSyncConfig) {
  const { saved, save } = useSavedColumnChoices(baseStorageKey, serverSync);
  const visibility = useMemo<Record<string, boolean>>(() => {
    const merged: Record<string, boolean> = { ...initial };
    for (const [key, value] of Object.entries(saved)) if (typeof value === "boolean") merged[key] = value;
    return merged;
  }, [initial, saved]);

  const setAll = useCallback(
    (update: Record<string, boolean> | ((current: Record<string, boolean>) => Record<string, boolean>)) => {
      save((current) => {
        const merged: Record<string, boolean> = { ...initial };
        for (const [key, value] of Object.entries(current)) if (typeof value === "boolean") merged[key] = value;
        return typeof update === "function" ? update(merged) : update;
      });
    },
    [save, initial],
  );

  const toggle = useCallback((key: string) => setAll((current) => ({ ...current, [key]: current[key] === false })), [setAll]);

  return { visibility, toggle, setAll };
}
