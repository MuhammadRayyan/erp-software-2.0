import "server-only";

import { headers } from "next/headers";
import { redirect, RedirectType } from "next/navigation";
import { savedHref, type Saved } from "@/lib/way-back";

/** The query of the page this request is for, or a server action was called from (set by src/proxy.ts). */
export async function pageSearch(): Promise<string> {
  return (await headers()).get("x-search") ?? "";
}

/** Where a save goes, for a form that still has something to do with the new record before it leaves (its files). */
export type SavedAnswer = { id: string; href: string; /** The record's own page. */ page: string };

/** The same as `openSaved`, as an answer: the form opens the page itself. */
export async function savedAnswer(businessId: string, id: string, saved: Saved): Promise<SavedAnswer> {
  return { id, href: savedHref(await pageSearch(), businessId, saved), page: savedHref("", businessId, saved) };
}

/**
 * How a save action ends: back where the form was opened from, or on the saved
 * record (src/lib/way-back.ts). It takes the form's place in the browser's
 * history, so Back never opens a used form. Outside of any `try`, like
 * `redirect` itself.
 */
export async function openSaved(businessId: string, saved: Saved): Promise<never> {
  redirect(savedHref(await pageSearch(), businessId, saved), RedirectType.replace);
}
