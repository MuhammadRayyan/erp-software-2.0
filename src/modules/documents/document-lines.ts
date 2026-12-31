import { z } from "zod";
import { FieldInputError } from "@/lib/action-result";
import { isEmptyLine, withoutEmptyLines } from "./empty-lines";

/**
 * The `lines` of a document's input: empty ones are dropped, and a document of
 * only empty lines keeps one, without the check for its text (`assertHasLines`
 * asks for it when the document goes out). A mistake is reported at the line's
 * place in the form.
 */
export function documentLines<T extends z.ZodType>(lineSchema: T, saysWhat?: (line: z.output<T>) => boolean) {
  return z.array(z.unknown()).min(1, "Add at least one line").max(100).transform((lines, context) => {
    const kept = new Set<unknown>(withoutEmptyLines(lines));
    return lines.flatMap((input, index) => {
      if (!kept.has(input)) return [];
      const parsed = lineSchema.safeParse(input);
      for (const issue of parsed.error?.issues ?? []) context.addIssue({ code: "custom", message: issue.message, path: [index, ...issue.path] });
      if (parsed.success && saysWhat && !isEmptyLine(input) && !saysWhat(parsed.data)) {
        context.addIssue({ code: "custom", message: "Enter a description", path: [index, "description"] });
      }
      return parsed.success ? [parsed.data] : [];
    });
  }) as unknown as z.ZodType<z.output<T>[], z.input<T>[]>;
}

/** A draft may be empty; what is posted or sent for approval may not. */
export function assertHasLines(lines: readonly unknown[]) {
  if (lines.every(isEmptyLine)) throw new FieldInputError("lines.0.description", "Add at least one line with a description.");
}
