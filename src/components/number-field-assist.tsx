"use client";

import { useEffect } from "react";
import { cleanNumberText } from "@/lib/number-text";

const numberField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && (target.inputMode === "decimal" || target.dataset.number !== undefined) && !target.readOnly && !target.disabled ? target : null;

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
    // The field the pointer has just entered: the browser sets the cursor after the focus, so it is marked on release.
    let entered: HTMLInputElement | null = null;
    const onPointerDown = (event: PointerEvent) => {
      const input = numberField(event.target);
      entered = input && document.activeElement !== input ? input : null;
    };
    const onFocus = (event: FocusEvent) => numberField(event.target)?.select();
    const onClick = (event: MouseEvent) => {
      const input = numberField(event.target);
      // Dragging over part of the number chooses that part.
      if (input && input === entered && input.selectionStart === input.selectionEnd) input.select();
      entered = null;
    };
    // Before React hears of the change.
    const onInput = (event: Event) => {
      const input = numberField(event.target);
      if (!input || (event as InputEvent).isComposing) return;
      const whole = input.dataset.number === "whole";
      const cleaned = cleanNumberText(input.value, whole);
      if (cleaned === input.value) return;
      const typed = cleanNumberText(input.value.slice(0, input.selectionStart ?? input.value.length), whole);
      const before = (cleaned.includes(",") ? typed : typed.replaceAll(",", "")).length;
      setValue(input, cleaned);
      if (document.activeElement === input) input.setSelectionRange(before, before);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("click", onClick);
    window.addEventListener("input", onInput, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("click", onClick);
      window.removeEventListener("input", onInput, true);
    };
  }, []);

  return null;
}
