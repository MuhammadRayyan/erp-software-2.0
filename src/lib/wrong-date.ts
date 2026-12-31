/**
 * Whether a date field of this page (or window) holds something that is no
 * date; it gets the focus then. Such a field counts as empty, so a save waits,
 * or an optional date would be lost without a word.
 */
export function wrongDateInTheWay() {
  const place = document.activeElement?.closest('[role="dialog"]') ?? document;
  const wrong = [...place.querySelectorAll<HTMLInputElement>("input[data-date]")].find((input) => input.validity.customError);
  wrong?.focus();
  return Boolean(wrong);
}
