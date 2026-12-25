"use client";

import { Component, useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react";

/**
 * The app's one way to show things changing place: rows slide from where they
 * were to where they are now (sorted lists, moved lines, dragged rows), and
 * rows that are new fade in. Short enough never to be waited for, and off for
 * people who ask their system for less motion. Times and curve are Carbon's
 * for sorting table rows; a row that was dragged settles a little softer.
 */
const MOVE: KeyframeAnimationOptions = { duration: 200, easing: "cubic-bezier(0.2, 0, 0.38, 0.9)" };
const SETTLE: KeyframeAnimationOptions = { duration: 240, easing: "cubic-bezier(0.22, 1.18, 0.36, 1)" };
const ENTER: KeyframeAnimationOptions = { duration: 160, easing: "ease-out" };
/** How a row in the hand looks ([data-dragging] in globals.css); it fades as the row settles. */
const LIFTED = { boxShadow: "0 8px 24px rgb(15 23 42 / 0.16)", scale: "1.012" };
/** A row from far away slides in from this far, so a long list does not fly past. */
const FURTHEST_PX = 260;
/** Beyond this many rows nothing moves: measuring them would cost more than it shows. */
const MOST_ROWS = 200;

const running = new WeakMap<Element, Animation>();

export function reducedMotion() {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Places = Map<Element, DOMRect>;

/** Where each row is seen now, mid-animation or mid-drag included. */
export function measurePlaces(container: Element | null | undefined): Places {
  const places: Places = new Map();
  if (!container || container.childElementCount > MOST_ROWS) return places;
  for (const child of container.children) places.set(child, child.getBoundingClientRect());
  return places;
}

/** Ends what is still moving, so the rows are where the page has them. */
export function settlePlaces(container: Element) {
  for (const row of container.children) running.get(row)?.cancel();
}

/** Slides the rows from `before` to where they are now. `settled`: the row just let go of. */
export function playFrom(before: Places, container: Element | null | undefined, settled?: Element) {
  if (!container || !before.size || reducedMotion()) return;
  const rows = [...container.children];
  settlePlaces(container);
  // Nothing stayed (another page of the list): it is a new list, not a new order.
  if (!rows.some((row) => before.has(row))) return;
  const moves = rows.map((row) => ({ row, from: before.get(row), to: row.getBoundingClientRect() }));
  for (const { row, from, to } of moves) {
    const seen = to.bottom > 0 && to.top < window.innerHeight;
    if (!from) {
      if (seen) start(row, [{ opacity: 0 }, { opacity: 1 }], ENTER);
      continue;
    }
    const wasSeen = from.bottom > 0 && from.top < window.innerHeight;
    // By the middle: a lifted row is a touch wider than its place.
    const x = Math.round(from.left + from.width / 2 - to.left - to.width / 2);
    const y = Math.max(-FURTHEST_PX, Math.min(FURTHEST_PX, Math.round(from.top - to.top)));
    if (row === settled) {
      const { boxShadow, scale } = LIFTED;
      start(row, [{ transform: `translate(${x}px, ${y}px)`, boxShadow, scale }, { transform: "none", boxShadow: "0 0 0 transparent", scale: "1" }], SETTLE);
    } else if ((x || y) && (seen || wasSeen)) {
      start(row, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], MOVE);
    }
  }
}

function start(row: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
  const animation = row.animate(frames, timing);
  running.set(row, animation);
  row.setAttribute("data-moving", "");
  const done = () => {
    if (running.get(row) !== animation) return;
    running.delete(row);
    row.removeAttribute("data-moving");
  };
  animation.onfinish = done;
  animation.oncancel = done;
}

type SmoothOrderProps = {
  /** The element whose children are the rows. */
  container: RefObject<Element | null>;
  /** Changes when the rows or their order do, such as their ids joined. */
  order: string;
  children: ReactNode;
};

/**
 * Put it inside the element that holds the rows (a tbody, a list): when `order`
 * changes, rows that stayed slide to their new place. Rows need stable keys.
 * A class, because only a class can look at the page right before React changes it.
 */
export class SmoothOrder extends Component<SmoothOrderProps> {
  getSnapshotBeforeUpdate(previous: SmoothOrderProps): Places | null {
    const container = this.props.container.current;
    // A drop plays its own ending (useDragReorder).
    if (previous.order === this.props.order || container?.hasAttribute("data-dropping")) return null;
    return measurePlaces(container);
  }

  componentDidUpdate(_props: SmoothOrderProps, _state: unknown, before: Places | null) {
    if (before) playFrom(before, this.props.container.current);
  }

  render() {
    return this.props.children;
  }
}

/** A `tbody` whose rows slide to their new place when `order` changes. */
export function SmoothRows({ order, children, ...props }: HTMLAttributes<HTMLTableSectionElement> & { order: string }) {
  const body = useRef<HTMLTableSectionElement>(null);
  return (
    <tbody ref={body} {...props}>
      <SmoothOrder container={body} order={order}>{children}</SmoothOrder>
    </tbody>
  );
}
