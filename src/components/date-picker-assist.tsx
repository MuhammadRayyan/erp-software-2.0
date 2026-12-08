"use client";

import { useEffect } from "react";

const PICKER_TYPES = new Set(["date", "month", "time", "datetime-local", "week"]);
/** Room kept for the browser's own calendar/clock button at the right edge. */
const NATIVE_BUTTON_WIDTH = 28;
/** Extra slack after the text so a click just past the last digit still edits it. */
const TEXT_SLACK = 6;

let canvas: HTMLCanvasElement | null = null;

/** The widest text the browser shows in the field for this type and locale. */
function sampleText(type: string) {
  const sample = new Date(2000, 8, 28, 22, 58); // a long month name and two-digit parts
  switch (type) {
    case "month":
      return sample.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    case "time":
      return sample.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    case "datetime-local":
      return `${sample.toLocaleDateString()}, ${sample.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
    case "week":
      return "Week 52, 2000";
    default:
      return sample.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "numeric" });
  }
}

function textWidth(input: HTMLInputElement) {
  canvas ??= document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return 0;
  const style = getComputedStyle(input);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return context.measureText(sampleText(input.type)).width;
}

/**
 * Native date/time fields only open their picker from the small calendar
 * button. This lets a click anywhere in the empty part of the field open it
 * too, while a click on the date text still selects the day/month/year to
 * type over. Mounted once in the root layout, so it covers every such field,
 * the shared `Input` and plain `<input>` alike.
 */
export function DatePickerAssist() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !PICKER_TYPES.has(input.type)) return;
      if (input.disabled || input.readOnly || event.button !== 0 || typeof input.showPicker !== "function") return;
      const rect = input.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const paddingLeft = parseFloat(getComputedStyle(input).paddingLeft) || 0;
      const textEnd = paddingLeft + textWidth(input) + TEXT_SLACK;
      // On the text: leave the segment editing alone. On the browser's own
      // button: it already opens the picker.
      if (x <= textEnd || x >= rect.width - NATIVE_BUTTON_WIDTH) return;
      try {
        input.showPicker();
      } catch {
        // Not allowed here (e.g. inside a cross-origin frame); the button still works.
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return null;
}
