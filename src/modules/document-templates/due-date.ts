import type { DocumentTemplateData } from "./types";

/**
 * How the Standard designs (react-pdf and the paper view) have always printed
 * the second date line: "Due: 21 Dec 2026", "Valid Until: 21 Dec 2026".
 * Template pages print the sentence-case label in a label/value row instead.
 */
const STANDARD_LABELS: Record<string, string> = {
  "Due date": "Due",
  "Valid until": "Valid Until",
  "Expected date": "Expected Date",
  "Delivery date": "Delivery Date",
  "Paid from": "Paid From",
};

/** The Standard designs' wording of a second-date label ("Valid until" → "Valid Until"). */
export function standardDueLabel(label: string) {
  return STANDARD_LABELS[label] ?? label;
}

/** "Valid Until: 21 Dec 2026" (or the bare value when the data carries no label). */
export function standardDueText(data: Pick<DocumentTemplateData, "dueDate" | "dueLabel">) {
  if (!data.dueDate) return "";
  return data.dueLabel ? `${standardDueLabel(data.dueLabel)}: ${data.dueDate}` : data.dueDate;
}
