"use client";

import { useEffect } from "react";
import { cleanNumberText, wholeNumberText } from "@/lib/number-text";

const numberField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && (target.inputMode === "decimal" || target.dataset.number !== undefined) && !target.readOnly && !target.disabled ? target : null;

/** A field whose content is marked on reaching it: numbers, and dates. */
const markedField = (target: EventTarget | null) =>
  numberField(target) ?? (target instanceof HTMLInputElement && target.dataset.date !== undefined && !target.readOnly && !target.disabled ? target : null);

/** Past React's own setter, or React would think it already knew this value and tell nobody. */
const setValue = (input: HTMLInputElement, value: string) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);

/**
 * How every amount, price and quantity behaves: reaching the field marks what
 * is in it, by mouse, tap or keyboard, so typing replaces it; "8,665.25" and
 * "AED 8 665.25" are read as they are meant. Mounted once in the root layout;
 * it covers every field with `type="number"` on `Input` or `inputMode="decimal"`.
 */
export function NumberFieldAssist() {
  useEffect(() => {
    // The field the pointer has just entered: browsers set the cursor after the focus, so it is marked when the pointer lets go.
    let entered: { input: HTMLInputElement; x: number } | null = null;
    const onPointerDown = (event: PointerEvent) => {
      const input = markedField(event.target);
      entered = input && document.activeElement !== input ? { input, x: event.clientX } : null;
    };
    const onFocus = (event: FocusEvent) => markedField(event.target)?.select();
    const onRelease = (event: MouseEvent) => {
      // Dragging over part of the number chooses that part.
      if (entered && event.target === entered.input && Math.abs(event.clientX - entered.x) < 5) {
        // Safari puts the cursor in only now, unless told not to.
        event.preventDefault();
        entered.input.select();
      }
      if (event.type === "click") entered = null;
    };
    // Before React hears of the change.
    const onInput = (event: Event) => {
      const input = numberField(event.target);
      if (!input || (event as InputEvent).isComposing) return;
      const cleaned = cleanNumberText(input.value);
      if (cleaned === input.value) return;
      const typed = cleanNumberText(input.value.slice(0, input.selectionStart ?? input.value.length));
      const before = (cleaned.includes(",") ? typed : typed.replaceAll(",", "")).length;
      setValue(input, cleaned);
      if (document.activeElement === input) input.setSelectionRange(before, before);
    };
    // Before React's own blur, so that the form checks the finished number.
    const onLeave = (event: FocusEvent) => {
      const input = numberField(event.target);
      if (input?.dataset.number !== "whole") return;
      const finished = wholeNumberText(input.value);
      if (finished === input.value) return;
      setValue(input, finished);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("mouseup", onRelease);
    document.addEventListener("click", onRelease);
    window.addEventListener("input", onInput, true);
    window.addEventListener("focusout", onLeave, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("mouseup", onRelease);
      document.removeEventListener("click", onRelease);
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("focusout", onLeave, true);
    };
  }, []);

  return null;
}
