import { forgetKeptText } from "@/lib/kept-text";

/**
 * Lists and the overview keep a copy of a person's choices (columns, cards,
 * period) in the browser so a page draws right at once; the login's copy on the
 * server is the real one.
 */
const PREFIXES = ["uaemanager.", "ledgerly.", "overview.range"];
/** Lists of the platform admin have no business to save under: these are the only copy, and only platform admins see them. */
const ONLY_COPY = ["uaemanager.cols.admin-", "uaemanager.cols.platform-admins"];
const LAST_LOGIN_KEY = "uae_manager_last_login";

export function forgetBrowserChoices() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (PREFIXES.some((prefix) => key.startsWith(prefix)) && !ONLY_COPY.some((prefix) => key.startsWith(prefix))) window.localStorage.removeItem(key);
    }
  } catch {
    // No storage (private window): nothing was kept.
  }
}

/** After a sign-in: when someone else used this browser last, their copies and unfinished forms must not become this person's. */
export function noteSignIn(userId: string) {
  try {
    const last = window.localStorage.getItem(LAST_LOGIN_KEY);
    if (last && last !== userId) {
      forgetBrowserChoices();
      forgetKeptText();
    }
    window.localStorage.setItem(LAST_LOGIN_KEY, userId);
  } catch {
    // No storage: nothing was kept.
  }
}
