import "server-only";

import { headers } from "next/headers";
import { redirect, RedirectType } from "next/navigation";
import { savedHref, type Saved } from "@/lib/way-back";

/** The query of the page this request is for, or a server action was called from (set by src/proxy.ts). */
export async function pageSearch(): Promise<string> {
  return (await headers()).get("x-search") ?? "";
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
