import type { z } from "zod";

/**
 * What a check says when its schema has no words of its own. Zod's wording
 * ("Too big: expected string to have <=100 characters") is for programmers.
 * `configureZod` sets it for the whole app, server and browser.
 */
function plainZodMessage(issue: z.core.$ZodRawIssue): string | undefined {
  if (issue.code === "too_big") {
    if (issue.origin === "string") return `Use at most ${issue.maximum} characters`;
    if (issue.origin === "number" || issue.origin === "int") return `Use ${issue.maximum} or less`;
    if (issue.origin === "array") return `Use at most ${issue.maximum}`;
  }
  if (issue.code === "too_small") {
    if (issue.origin === "string") return Number(issue.minimum) > 1 ? `Use at least ${issue.minimum} characters` : "Fill in this field";
    if (issue.origin === "number" || issue.origin === "int") return issue.inclusive === false ? `Use more than ${issue.minimum}` : `Use ${issue.minimum} or more`;
  }
  if (issue.code === "invalid_type") {
    if (issue.expected === "int" && Number.isFinite(issue.input)) return "Enter a whole number";
    if (issue.expected === "number" || issue.expected === "int") return "Enter a number";
    if (issue.expected === "string" && (issue.input === undefined || issue.input === null)) return "Fill in this field";
  }
  if (issue.code === "invalid_format") {
    if (issue.format === "email") return "Enter a valid email address";
    if (issue.format === "url") return "Enter a valid web address";
  }
  if (issue.code === "custom") return undefined;
  return issue.code === "invalid_value" ? "Choose one of the options" : "This can't be used here";
}

/** Set where zod keeps its configuration, so that nothing has to load zod for it. */
export function configureZod(more: { jitless?: boolean } = {}) {
  const zodGlobal = globalThis as { __zod_globalConfig?: object };
  Object.assign((zodGlobal.__zod_globalConfig ??= {}), { customError: plainZodMessage, ...more });
}
