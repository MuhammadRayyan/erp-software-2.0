// IMPORTANT: This module uses in-memory state and setInterval.
// It MUST only be imported by API routes (Node runtime), NEVER by middleware (Edge runtime).

const WINDOW_MS = 15 * 60 * 1000;  // 15 minutes

type Attempt = { count: number; resetAt: number };
const attempts = new Map<string, Attempt>();

type Limit = { key: string; max: number };

/**
 * Counts a try against every limit, or against none when one is used up. Called
 * before the password is checked: of many tries sent at once no more than `max`
 * get that far. Returns when a refused person may try again, or null: go ahead.
 */
export function takeAttempt(limits: readonly Limit[]): { resetAt: number } | null {
  const now = Date.now();
  const counted = limits.map(({ key, max }) => {
    const found = attempts.get(key);
    const attempt = found && now <= found.resetAt ? found : { count: 0, resetAt: now + WINDOW_MS };
    return { key, max, attempt };
  });
  const full = counted.filter(({ attempt, max }) => attempt.count >= max);
  if (full.length) return { resetAt: Math.max(...full.map(({ attempt }) => attempt.resetAt)) };
  for (const { key, attempt } of counted) {
    attempt.count += 1;
    attempts.set(key, attempt);
  }
  return null;
}

/** The try was no wrong password after all: it no longer counts. */
export function giveBackAttempt(key: string) {
  const attempt = attempts.get(key);
  if (attempt && attempt.count > 0) attempt.count -= 1;
}

export function clearAttempts(key: string) {
  attempts.delete(key);
}

// Periodic cleanup of expired entries (every 5 minutes)
// Safe here because this module only loads in the Node runtime (API routes).
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, attempt] of attempts) {
    if (now > attempt.resetAt) attempts.delete(key);
  }
}, 5 * 60 * 1000);
// Never keep the process alive just for this timer (CLI scripts import auth too).
cleanupTimer.unref?.();

/**
 * Independent fixed-window counter for actions that are not failed logins
 * (e.g. public password-reset requests). Each limiter keeps its own map.
 */
export function createFixedWindowLimiter(options: { windowMs: number; max: number }) {
  const hits = new Map<string, Attempt>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, Math.min(options.windowMs, 5 * 60 * 1000));
  sweep.unref?.();

  return {
    /** Counts one hit for `key`; returns false once the window's limit is exceeded. */
    take(key: string) {
      const now = Date.now();
      let entry = hits.get(key);
      if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + options.windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return entry.count <= options.max;
    },
  };
}
