"use client";

import { useMemo } from "react";
import { renderLayoutDocument } from "../layout/layout-html";
import { onPage, pageLayoutOf } from "../layout/page-layout";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import { MorphFrame } from "./morph-frame";

/**
 * The paper view of a document: the PDF's own HTML in a sandboxed frame (no
 * scripts), sized to its content. Another template or a field choice changes
 * the page in place (no reload, no blank frame). A custom HTML template shows
 * the document on the default page.
 */
export function LayoutPaper({
  data,
  settings,
  variant,
}: {
  data: DocumentTemplateData;
  settings: TemplateSettings;
  variant: DocumentTemplateVariant;
}) {
  const html = useMemo(
    () => renderLayoutDocument(pageLayoutOf(onPage(settings)) ?? { content: [] }, { data, variant, settings }, { pagePadding: true }),
    [data, variant, settings],
  );
  return (
    <div className="print-document-paper mx-auto w-full max-w-[794px] bg-white shadow-sm ring-1 ring-black/5">
      <MorphFrame html={html} title="Document" className="block w-full border-0" fitHeight minHeight={1123} />
    </div>
  );
}
