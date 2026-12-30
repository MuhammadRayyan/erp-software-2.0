/**
 * The way back to the page a form was opened from. One mechanism for the
 * whole app (docs/ARCHITECTURE.md, "The way back"):
 *
 * - A link that opens a form carries the page it stands on (`DetourLink`):
 *   `returnTo` when saving should lead back there (a customer completed for an
 *   invoice), `cancelTo` when only Cancel should (a new order made from a
 *   quote opens itself once it is saved).
 * - The link at the top of the form and Cancel go there (`Breadcrumbs`,
 *   `DocumentFormFooter`); saving does (`openSaved`, `useOpenSaved`).
 * - Without an address nothing changes.
 *
 * The addresses are paths inside the same business ("/sales/invoices/…"),
 * never whole addresses, and are checked here before anything uses them.
 */
export const RETURN_TO = "returnTo";
export const CANCEL_TO = "cancelTo";
/** On the way back to a form left on purpose: what was typed is put back without asking. */
export const RESUME = "resume";
/** On the way back to a form: the record just made, "customer:<id>", for the form to choose. */
export const MADE = "made";

/** With a message on another page: the record it is about. */
export const SEE = "see";

/** On a link to a form: the field to start in (`useAskedField`). */
export const ASKED_FIELD = "field";

/** Parameters that say how a page was reached, not which page it is. */
const PASSING = [RESUME, MADE, "notice", SEE, ASKED_FIELD, "fresh", "composeEmail", "convert"];

export type WayBack = {
  /** The whole path, with the business. */
  href: string;
  /** Saving leads there too, not only Cancel. */
  afterSave: boolean;
};

const MAX_LENGTH = 2_000;
const UNSAFE = /[\\\u0000-\u001f\u007f]/;

/** Whether a path stays a path inside the business, however often it is decoded. */
function staysInside(pathname: string): boolean {
  let path = pathname;
  for (let round = 0; round < 4; round += 1) {
    if (UNSAFE.test(path) || path.includes("//") || path.split("/").some((part) => part === "." || part === "..")) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return false;
    }
    if (decoded === path) return true;
    path = decoded;
  }
  return false;
}

/** `value` when it is a path inside a business ("/customers?q=a"); otherwise null. */
export function insidePath(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_LENGTH || !value.startsWith("/") || UNSAFE.test(value)) return null;
  const [pathname] = value.split(/[?#]/, 1);
  if (pathname.length < 2 || !staysInside(pathname)) return null;
  // What a browser would make of it has to be the same path.
  const url = new URL(value, "http://app.local");
  return url.host === "app.local" && url.pathname === pathname ? `${url.pathname}${url.search}` : null;
}

/** The way back an address carries (`search`: its query), if it is a valid one. */
export function wayBackOf(search: string | URLSearchParams, businessId: string): WayBack | null {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const saved = insidePath(params.get(RETURN_TO));
  const cancelled = saved ? null : insidePath(params.get(CANCEL_TO));
  const path = saved ?? cancelled;
  return path ? { href: `/b/${businessId}${path}`, afterSave: saved !== null } : null;
}

/** `href` with parameters set (or taken out, for null). */
export function withParams(href: string, params: Record<string, string | number | null | undefined>): string {
  const mark = href.indexOf("?");
  const path = mark < 0 ? href : href.slice(0, mark);
  const search = new URLSearchParams(mark < 0 ? "" : href.slice(mark + 1));
  for (const [key, value] of Object.entries(params)) {
    if (value === null) search.delete(key);
    else if (value !== undefined) search.set(key, String(value));
  }
  return search.size ? `${path}?${search}` : path;
}

/** The business a page belongs to, "" for a page outside of one. */
export const businessOfPath = (pathname: string | null) => /^\/b\/([^/]+)/.exec(pathname ?? "")?.[1] ?? "";

/** The page someone stands on, as a way back: without its business and without what only belongs to this visit. */
export function herePath(pathname: string | null, search: string | URLSearchParams | null): string {
  const path = (pathname ?? "").replace(/^\/b\/[^/]+/, "");
  return withParams(`${path}?${search ?? ""}`, Object.fromEntries(PASSING.map((key) => [key, null])));
}

/**
 * What opening a form from another page means for its link:
 * - "save": saving and Cancel lead back here.
 * - "cancel": Cancel leads back here, saving opens the new record.
 * - "resume": like "save", from inside a form that is not saved yet: what was typed is put back.
 * - "pass": this page hands on the way back it was opened with itself, if any.
 */
export type Detour = "save" | "cancel" | "resume" | "pass";

export function detourHref(href: string, detour: Detour, pathname: string | null, search: string | URLSearchParams | null): string {
  if (detour === "pass") {
    const params = new URLSearchParams(search ?? "");
    return withParams(href, { [RETURN_TO]: insidePath(params.get(RETURN_TO)) ?? undefined, [CANCEL_TO]: insidePath(params.get(CANCEL_TO)) ?? undefined });
  }
  const here = insidePath(herePath(pathname, search));
  if (!here) return href;
  return withParams(href, detour === "cancel" ? { [CANCEL_TO]: here } : { [RETURN_TO]: detour === "resume" ? withParams(here, { [RESUME]: 1 }) : here });
}

/** The id of the record just made for a form, if it is of this kind. */
const madeOf = (made: string | undefined, kind: string) => (made?.startsWith(`${kind}:`) ? made.slice(kind.length + 1) : undefined);

/** The query of a new form with the customer, supplier or employee just added for it filled in, as if it had been opened from there. */
export function withMade<Query extends { made?: string; customerId?: string; supplierId?: string; employeeId?: string }>(query: Query): Query {
  const { made } = query;
  if (!made) return query;
  return {
    ...query,
    customerId: query.customerId || madeOf(made, "customer"),
    supplierId: query.supplierId || madeOf(made, "supplier"),
    employeeId: query.employeeId || madeOf(made, "employee"),
  };
}

export type Saved = {
  /** The saved record's page. */
  path: string;
  notice: string;
  /** A new record: the message on another page keeps a link to it, and the form it was made for chooses it ("customer:<id>"). */
  created?: boolean | string;
  /** More parameters for the record's own page. */
  params?: Record<string, string | number>;
};

/** Where a form goes once it is saved: back where it was opened from, or to the record. `search`: the form's own query. */
export function savedHref(search: string | URLSearchParams, businessId: string, { path, notice, created, params }: Saved): string {
  const back = wayBackOf(search, businessId);
  if (!back?.afterSave) return withParams(path, { ...params, notice });
  return withParams(back.href, {
    notice,
    [SEE]: created ? path.replace(`/b/${businessId}`, "") : undefined,
    [MADE]: typeof created === "string" && /\/(new|edit)(\?|$)/.test(back.href) ? created : undefined,
  });
}
