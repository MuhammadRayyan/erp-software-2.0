import type { z } from "zod";

/**
 * Formats Zod validation issues into indexed field error paths (e.g. `lines.0.taxCodeId`),
 * allowing nested array and object errors to be bound directly to specific form inputs
 * and table cells without error flattening.
 */
export function formatZodFieldErrors(error: z.ZodError): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const path = issue.path.join(".");
    if (!fieldErrors[path]) {
      fieldErrors[path] = [];
    }
    fieldErrors[path].push(issue.message);
  }
  return fieldErrors;
}

/**
 * The failure result for an action whose input did not parse: the first issue
 * as the message (small forms show only that), every issue in `fieldErrors`.
 */
export function zodActionError(error: z.ZodError, fallback = "Check the highlighted fields."): { error: string; fieldErrors: Record<string, string[]> } {
  return { error: error.issues[0]?.message ?? fallback, fieldErrors: formatZodFieldErrors(error) };
}
