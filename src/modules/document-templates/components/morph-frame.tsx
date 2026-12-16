"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { cn } from "@/lib/cn";
import { reportClientError } from "@/lib/report-client-error";
import { MORPH_KEEP_ATTRIBUTE, morphDocument } from "../layout/morph-dom";
import { quiet } from "../layout/view-transition";

/** The cross-fade of a change inside the frame (its own document's view transition). */
const FRAME_CSS = "::view-transition-group(root){animation-duration:180ms;animation-timing-function:cubic-bezier(0.2,0,0.38,0.9)}";

function addFrameStyle(doc: Document) {
  if (doc.head.querySelector(`style[${MORPH_KEEP_ATTRIBUTE}]`)) return;
  const style = doc.createElement("style");
  style.setAttribute(MORPH_KEEP_ATTRIBUTE, "");
  style.textContent = FRAME_CSS;
  doc.head.appendChild(style);
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * A drawn page in a sandboxed frame (no scripts) that changes in place: the
 * first HTML is loaded once, and every later one is morphed into the frame's
 * document (layout/morph-dom.ts), with a short cross-fade where the browser
 * has view transitions and motion is allowed. The old page stays on screen
 * until the new one is drawn, so nothing blinks; with `fitHeight` the frame
 * follows its content's height and eases to the new one.
 */
export function MorphFrame({
  html,
  title,
  className,
  style,
  fitHeight = false,
  minHeight = 0,
  animate = true,
  tabIndex,
}: {
  html: string;
  title: string;
  className?: string;
  style?: CSSProperties;
  /** Sized to the content (at least `minHeight`). */
  fitHeight?: boolean;
  minHeight?: number;
  /** Cross-fade changes (off for small pictures that redraw together). */
  animate?: boolean;
  tabIndex?: number;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  // The frame loads the first HTML only; later HTML is morphed in.
  const [initial] = useState(html);
  /** The HTML the frame's document holds (null until it has loaded). */
  const shown = useRef<string | null>(null);
  const latest = useRef(html);
  /** The HTML the frame last loaded from (the first, or one it fell back to reloading). */
  const loaded = useRef(initial);
  const [height, setHeight] = useState<number | null>(null);
  const [eased, setEased] = useState(false);

  const measure = useCallback(() => {
    const body = frame.current?.contentDocument?.body;
    if (!fitHeight || !body) return;
    setHeight(Math.max(minHeight, Math.ceil(body.getBoundingClientRect().height)));
  }, [fitHeight, minHeight]);

  const apply = useCallback(
    (next: string) => {
      const doc = frame.current?.contentDocument;
      if (!doc?.body || shown.current === null || shown.current === next) return;
      shown.current = next;
      const update = () => {
        try {
          morphDocument(doc, next);
        } catch (error) {
          // Never leave a stale page: load the new one instead.
          reportClientError(error instanceof Error ? error : new Error(String(error)));
          loaded.current = next;
          if (frame.current) frame.current.srcdoc = next;
          return;
        }
        addFrameStyle(doc);
        measure();
      };
      if (animate && typeof doc.startViewTransition === "function" && !reducedMotion()) quiet(doc.startViewTransition(update));
      else update();
      void doc.fonts?.ready.then(measure);
    },
    [animate, measure],
  );

  // Re-measure whenever the page's size changes after a morph: images and fonts that load later, too.
  const resized = useRef<ResizeObserver | null>(null);
  useEffect(() => () => resized.current?.disconnect(), []);

  const ready = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body || shown.current !== null) return;
    shown.current = loaded.current;
    addFrameStyle(doc);
    measure();
    resized.current?.disconnect();
    const Observer = (doc.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (fitHeight && Observer) {
      resized.current = new Observer(() => measure());
      resized.current.observe(doc.documentElement);
    }
    void doc.fonts?.ready.then(measure);
    // Height changes ease from the next one on (the first size is not animated).
    requestAnimationFrame(() => setEased(true));
    apply(latest.current);
  }, [measure, apply, fitHeight]);

  useEffect(() => {
    latest.current = html;
    apply(html);
  }, [html, apply]);

  // A frame drawn on the server may have loaded before this page could listen.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (doc?.URL === "about:srcdoc" && doc.readyState === "complete") ready();
  }, [ready]);

  return (
    <iframe
      ref={frame}
      title={title}
      srcDoc={initial}
      sandbox="allow-same-origin"
      tabIndex={tabIndex}
      className={cn(fitHeight && eased && "transition-[height] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]", className)}
      style={fitHeight ? { ...style, height: height ?? minHeight } : style}
      onLoad={() => {
        // A (re)load: the document holds what the frame last loaded from.
        shown.current = null;
        ready();
      }}
    />
  );
}
