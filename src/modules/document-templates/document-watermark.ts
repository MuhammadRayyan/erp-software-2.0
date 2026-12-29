/** Printed across every PDF of a trial account (and its on-screen paper view). */
export const TRIAL_WATERMARK = "TRIAL";

/**
 * Watermark printed across a document: its state when that matters to the
 * reader (a draft has no number yet; a replaced or void one no longer
 * applies), otherwise the business's own watermark text, if any. A trial
 * account's documents always say TRIAL (under the state, when there is one).
 */
export function documentWatermark(status: string | undefined, customText: string | undefined | null, trial?: boolean) {
  const state =
    status === "draft" || status === "pending_approval" ? "DRAFT"
    : status === "superseded" ? "REPLACED"
    : status === "void" ? "VOID"
    : status === "cancelled" ? "CANCELLED"
    : undefined;
  if (trial) return state ? `${state}\n${TRIAL_WATERMARK}` : TRIAL_WATERMARK;
  return state ?? (customText || undefined);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * A watermark layer for HTML that Chromium prints (template pages and custom
 * HTML designs). `position: fixed` repeats it on every printed page.
 */
export function watermarkOverlayHtml(text: string, fontFamily = "Helvetica,Arial,sans-serif") {
  return `<div data-watermark aria-hidden="true" style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:2147483647"><div style="transform:rotate(-32deg);font:700 88px/1.1 ${fontFamily.replace(/[<>"]/g, "")};letter-spacing:.08em;color:#71717a;opacity:.12;white-space:pre-line;text-align:center">${escapeHtml(text)}</div></div>`;
}

/** `html` with the watermark layer added at the end of its body (or appended). */
export function withWatermarkHtml(html: string, text: string | undefined) {
  if (!text) return html;
  const overlay = watermarkOverlayHtml(text);
  const close = html.toLowerCase().lastIndexOf("</body>");
  return close === -1 ? html + overlay : html.slice(0, close) + overlay + html.slice(close);
}

/** Papers that no longer count: they say so, and thank nobody. */
export const isWithdrawn = (status: string | undefined) => status === "void" || status === "cancelled" || status === "superseded";
