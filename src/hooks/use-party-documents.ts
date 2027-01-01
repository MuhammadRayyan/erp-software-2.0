"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { actionErrorMessage } from "@/lib/action-result";

/**
 * The documents a form offers for the chosen customer or supplier. The page
 * brings those of the one it starts with (`start`); another one's are read when
 * chosen, so a business with thousands of open invoices never sends them all.
 * `of`: the same, to wait for; `retry` after an `error`, shown with `NotRead`. While they are on their way `rows` is still
 * `start`'s, so the form filters by party as it always did.
 */
export function usePartyDocuments<Rows>(partyId: string, start: { partyId: string; rows: Rows }, read?: (partyId: string) => Promise<{ rows?: Rows; error?: string }>) {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Rows>>(() => new Map());
  const [failed, setFailed] = useState<{ partyId: string; message: string } | null>(null);
  const running = useRef(new Map<string, Promise<Rows>>());
  const known = partyId === start.partyId || !partyId || !read ? start.rows : loaded.get(partyId);

  const latest = useRef({ start, read });
  useEffect(() => { latest.current = { start, read }; });
  const of = useCallback((id: string): Promise<Rows> => {
    const { start, read } = latest.current;
    if (!read || !id || id === start.partyId) return Promise.resolve(start.rows);
    const before = running.current.get(id);
    if (before) return before;
    const reading = read(id).then(({ rows, error }) => {
      if (!rows) throw new Error(error || "The documents could not be read.");
      setLoaded((all) => new Map(all).set(id, rows));
      setFailed((entry) => (entry?.partyId === id ? null : entry));
      return rows;
    });
    running.current.set(id, reading);
    reading.catch((cause) => {
      running.current.delete(id);
      setFailed({ partyId: id, message: actionErrorMessage(cause, "The documents could not be read.") });
    });
    return reading;
  }, []);

  // Also when a draft that was put back brought the party, not a click.
  useEffect(() => { of(partyId).catch(() => undefined); }, [of, partyId]);
  const error = failed && failed.partyId === partyId ? failed.message : null;
  const retry = useCallback(() => {
    setFailed(null);
    of(partyId).catch(() => undefined);
  }, [of, partyId]);
  return useMemo(() => ({ rows: known ?? start.rows, isReading: known === undefined && !error, error, of, retry }), [known, start.rows, error, of, retry]);
}
