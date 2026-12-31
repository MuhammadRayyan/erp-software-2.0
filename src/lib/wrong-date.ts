/** The date fields of the same window as `from` (or of the page) whose text can't be read, the first of them. */
function wrongDateNear(from: Element) {
  const place = from.closest('[role="dialog"], [role="alertdialog"]') ?? from.ownerDocument;
  return [...place.querySelectorAll<HTMLInputElement>("input[data-date]")].find((input) => input.validity.customError);
}

/**
 * Whether this click or submit is a save: a submitted form, its submit button,
 * or a `Button` marked `data-saves` (its main actions and whatever needs a
 * permission). Cancel, Close and the tools of a form are not.
 */
export function savingElement(event: Pick<Event, "type" | "target">): Element | null {
  const target = event.target as Element | null;
  if (event.type === "submit") return target;
  const button = target?.closest?.<HTMLButtonElement>("button") ?? null;
  return button && ((button.type === "submit" && button.form) || button.dataset.saves !== undefined) ? button : null;
}

/** Stops a save while a date near it can't be read, and goes to that date: its message stands under it. */
export function holdSave(event: Event) {
  const saving = savingElement(event);
  if (!saving) return;
  // Safari leaves the field focused when a button is clicked: what stands in it is read first.
  const active = saving.ownerDocument.activeElement as HTMLInputElement | null;
  if (active?.dataset?.date !== undefined) active.blur();
  const wrong = wrongDateNear(saving);
  if (!wrong) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  wrong.focus();
}

let watching = false;

/** Called by every date field: from the first one on, no form or window of the app saves past a wrong date. */
export function watchSaves() {
  if (watching) return;
  watching = true;
  // Before React and every form's own handler.
  window.addEventListener("click", holdSave, true);
  window.addEventListener("submit", holdSave, true);
}
