"use client";

import NextLink from "next/link";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useMayOpen } from "@/components/permissions-provider";

type LinkProps = ComponentProps<typeof NextLink>;

/** A pointer resting this long on a link counts as intent; sweeping across a table does not. */
const HOVER_INTENT_MS = 60;

function canPrefetch(href: LinkProps["href"]): boolean {
  const path = typeof href === "string" ? href : href.pathname ?? "";
  // Only app pages. API routes (PDFs, exports) and external or hash-only links are never preloaded.
  return path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/api/");
}

/** What makes a word look like a link; without the right to follow it, it is an ordinary word. */
const LINK_LOOK = /(^|\s)(text-primary|underline|underline-offset-\d+|cursor-pointer|(group-)?(hover|focus|focus-visible|active):\S+)(?=\s|$)/g;

/**
 * The app's link. To a page of the business this person may not open it is
 * plain text (a button or menu entry isn't there at all: `ui/button`,
 * `ui/dropdown-menu`), so no link ends in a refusal and no page has to ask.
 */
export default function Link({ href, ...props }: LinkProps) {
  const mayOpen = useMayOpen();
  if (mayOpen(href)) return <OpenLink {...props} href={href} />;
  const { className, style, id, title, children } = props;
  return <span id={id} title={title} style={style} className={className?.replace(LINK_LOOK, "$1")}>{children}</span>;
}

/**
 * Every page reads live business data, so Next.js does not preload
 * them while links are merely visible. This link preloads the whole page as soon as
 * the user shows intent (hover, keyboard focus or touch), so the page is usually
 * ready by the time the click lands, with no loading placeholder.
 *
 * Preloaded pages are reused for at most `experimental.staleTimes.static` seconds
 * (next.config.ts), and any save that revalidates clears them.
 */
function OpenLink({ href, prefetch, onMouseEnter, onMouseLeave, onFocus, onTouchStart, ...props }: LinkProps) {
  const [intent, setIntent] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enabled = prefetch !== false && canPrefetch(href);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function showIntent() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setIntent(true);
  }

  return (
    <NextLink
      {...props}
      href={href}
      // Before intent: no viewport preloading (dynamic pages would gain nothing from it).
      // After intent: a full preload of the page and its data.
      prefetch={enabled && intent ? true : false}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        if (enabled && !intent && !timer.current) timer.current = setTimeout(showIntent, HOVER_INTENT_MS);
      }}
      onMouseLeave={(event) => {
        onMouseLeave?.(event);
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
      }}
      onFocus={(event) => {
        onFocus?.(event);
        if (enabled) showIntent();
      }}
      onTouchStart={(event) => {
        onTouchStart?.(event);
        if (enabled) showIntent();
      }}
    />
  );
}
