import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import { toast } from "@/lib/toast";

/** Stable DOM id for a field's error message, used by `aria-describedby`. */
export function fieldErrorId(name: string) {
  return `${name.replace(/[^\w-]/g, "-")}-error`;
}

/**
 * Accessibility attributes for a form control: marks it invalid and links it
 * to its error message so screen readers announce the message with the field.
 */
export function fieldErrorProps(name: string, error: unknown) {
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? fieldErrorId(name) : undefined,
  } as const;
}

/**
 * Applies server-side validation errors (`{ field: [message, ...] }`) to a
 * react-hook-form instance and moves focus to the first invalid field.
 */
export function applyServerFieldErrors<T extends FieldValues>(
  setError: UseFormSetError<T>,
  fieldErrors: Record<string, string[] | string | undefined> | null | undefined,
) {
  let focusNext = true;
  for (const [field, messages] of Object.entries(fieldErrors ?? {})) {
    const message = Array.isArray(messages) ? messages[0] : messages;
    if (!message) continue;
    setError(field as Path<T>, { message }, { shouldFocus: focusNext });
    focusNext = false;
  }
  // The answer can be the field's alone: it is brought into view, or a refused save looks like nothing happened.
  if (!focusNext) focusFirstInvalidField(undefined);
}

/**
 * Refuses to save from inside a submit handler, with a message that belongs to
 * no field. Without an error on the form it would count as saved, and what was
 * typed would lose its recovery draft and the warning on leaving the page.
 */
export function refuseSave<T extends FieldValues>(setError: UseFormSetError<T>, show: (message: string) => void, message: string) {
  show(message);
  setError("root.serverError", { message });
}

/** Every message in react-hook-form's errors with its field's name, in the order of the form. */
function errorMessages(errors: unknown, path: string[] = []): { name: string; message: string }[] {
  if (!errors || typeof errors !== "object" || errors instanceof Node) return [];
  const { message } = errors as { message?: unknown };
  if (typeof message === "string" && message) return [{ name: path.join("."), message }];
  return Object.entries(errors).filter(([key]) => key !== "ref").flatMap(([key, value]) => errorMessages(value, [...path, key]));
}

/**
 * `onInvalid` handler for react-hook-form's `handleSubmit`: after the error
 * state renders, moves focus to the first control marked `aria-invalid` in the
 * submitted form (works for inputs, selects and combobox triggers alike). A
 * message no field shows is said in a toast: a refused save never says nothing.
 */
export function focusFirstInvalidField(errors: unknown, event?: { target?: EventTarget | null }) {
  const form = event?.target instanceof Element ? event.target.closest("form") : null;
  const focus = () => {
    const root: ParentNode = form ?? document;
    const target = root.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])');
    target?.focus();
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    const shown = [...root.querySelectorAll('.field-error, [role="alert"]')].map((element) => element.textContent).join(" ");
    const hidden = errorMessages(errors).find(({ message }) => !shown.includes(message));
    const first = hidden ?? errorMessages(errors)[0];
    const field = first && root.querySelector<HTMLInputElement>(`[name="${CSS.escape(first.name)}"]:not([type="hidden"])`);
    if (!target) field?.focus();
    if (!hidden || shown) return;
    const label = field?.labels?.[0]?.textContent ?? field?.getAttribute("aria-label");
    toast.error(label ? `${label}: ${hidden.message}` : hidden.message);
  };
  if (typeof window !== "undefined") window.requestAnimationFrame(() => window.requestAnimationFrame(focus));
}
