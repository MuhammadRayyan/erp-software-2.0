"use client";

import dynamic from "next/dynamic";

/**
 * The section editor (Tiptap, ~130 KB gzipped) loads on first use instead of
 * shipping with every document form. The placeholder keeps the field's height.
 */
export const RichDocField = dynamic(() => import("./rich-doc-field").then((module) => module.RichDocField), {
  ssr: false,
  loading: () => <div aria-hidden="true" className="min-h-24 rounded-md border border-border bg-surface" />,
});
