"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { renderLayoutDocument } from "../layout/layout-html";
import { onPage, pageLayoutOf } from "../layout/page-layout";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import { MorphFrame } from "./morph-frame";

/** An A4 page at 96 dots an inch. */
export const PAPER_WIDTH = 794;
const PAPER_HEIGHT = 1123;

/**
 * The paper view of a document: the PDF's own HTML in a sandboxed frame (no
 * scripts), sized to its content. Another template or a field choice changes
 * the page in place (no reload, no blank frame). A custom HTML template shows
 * the document on the default page. The page is always drawn A4 wide and then
 * made smaller or larger as a whole (`scale`), so a phone shows the real page.
 */
export function LayoutPaper({
  data,
  settings,
  variant,
  scale = 1,
}: {
  data: DocumentTemplateData;
  settings: TemplateSettings;
  variant: DocumentTemplateVariant;
  scale?: number;
}) {
  // A scaled element keeps the room of its full size: the box around it takes the size that is seen.
  const paper = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(PAPER_HEIGHT);
  useEffect(() => {
    if (!paper.current) return;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(paper.current);
    return () => observer.disconnect();
  }, []);
  const html = useMemo(
    () => renderLayoutDocument(pageLayoutOf(onPage(settings)) ?? { content: [] }, { data, variant, settings }, { pagePadding: true }),
    [data, variant, settings],
  );
  return (
    <div className="print-document-paper mx-auto shrink-0 overflow-hidden bg-white shadow-sm ring-1 ring-black/5" style={{ width: PAPER_WIDTH * scale, height: height * scale }}>
      <div ref={paper} className="origin-top-left" style={{ width: PAPER_WIDTH, transform: scale === 1 ? undefined : `scale(${scale})` }}>
        <MorphFrame html={html} title="Document" className="block w-full border-0" fitHeight minHeight={PAPER_HEIGHT} />
      </div>
    </div>
  );
}
