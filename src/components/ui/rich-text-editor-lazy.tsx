"use client";

import dynamic from "next/dynamic";

/** The email/signature editor (Tiptap) loads on first use; the placeholder keeps its height. */
export const RichTextEditor = dynamic(() => import("./rich-text-editor").then((module) => module.RichTextEditor), {
  ssr: false,
  loading: () => <div aria-hidden="true" className="min-h-48 rounded-md border border-border bg-surface" />,
});
