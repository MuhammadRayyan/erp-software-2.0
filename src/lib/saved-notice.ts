/** The message after a save: one for a change, whatever was changed. */
export const CHANGES_SAVED = "Changes saved";

/** The message after copying a document; its form opens. */
export const COPIED_NOTICE = "Copied as a draft";

/** The message for a record without a draft: "Customer created", then "Changes saved". */
export const recordNotice = (label: string, isNew: boolean) => (isNew ? `${label} created` : CHANGES_SAVED);

const isOut = (status: string | undefined) => status !== undefined && status !== "draft" && status !== "pending_approval";

/**
 * The message for a document: "posted" (or "issued") only when this save did
 * that. `before`: its status until now, undefined for a new one.
 */
export function documentNotice(label: string, before: string | undefined, after: string | undefined, verb = "posted", /** What else happened to an edited one. */ more = ""): string {
  if (after === "pending_approval" && before !== after) return "Submitted for approval";
  if (isOut(after) && !isOut(before)) return `${label} ${verb}`;
  return before === undefined ? "Draft saved" : [CHANGES_SAVED, more].filter(Boolean).join(". ");
}
