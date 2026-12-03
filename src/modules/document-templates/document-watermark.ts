/**
 * Watermark printed across a document: its state when that matters to the
 * reader (a draft has no number yet; a superseded or void one no longer
 * applies), otherwise the business's own watermark text, if any.
 */
export function documentWatermark(status: string | undefined, customText: string | undefined | null) {
  if (status === "draft" || status === "pending_approval") return "DRAFT";
  if (status === "superseded") return "SUPERSEDED";
  if (status === "void") return "VOID";
  return customText || undefined;
}
