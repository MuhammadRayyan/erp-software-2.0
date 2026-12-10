"use client";

import { useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { renderLayoutDocument } from "../layout/layout-html";
import { pageLayoutOf } from "../layout/page-layout";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";

/**
 * The paper view of a Blocks (beta) or Designer (beta) document: the PDF's own HTML in a
 * sandboxed frame (no scripts), sized to its content.
 */
export function LayoutPaper({
  data,
  settings,
  variant,
  className,
}: {
  data: DocumentTemplateData;
  settings: TemplateSettings;
  variant: DocumentTemplateVariant;
  className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(1123);
  const html = useMemo(
    () => renderLayoutDocument(pageLayoutOf(settings) ?? { content: [] }, { data, variant, settings }, { pagePadding: true }),
    [data, variant, settings],
  );
  return (
    <div className={cn("mx-auto w-full max-w-[794px] bg-white shadow-sm ring-1 ring-black/5", className)}>
      <iframe
        ref={frame}
        title="Document"
        srcDoc={html}
        sandbox="allow-same-origin"
        className="block w-full border-0"
        style={{ height }}
        onLoad={() => {
          const doc = frame.current?.contentDocument;
          if (doc) setHeight(Math.max(1123, doc.documentElement.scrollHeight));
        }}
      />
    </div>
  );
}
