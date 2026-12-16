/**
 * Page geometry shared by the layout renderer (layout-html.ts) and the PDF
 * printer (html-templates/render.ts). Kept free of other imports: the printer
 * loads it on the main thread for every batch of PDFs.
 */

/** A4 in points (CSS pt: 1pt = 4/3 px, so the on-screen sheet is 794 px wide). */
export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;
/** The strip under each page that carries "Page x of y". */
export const PAGE_NUMBER_STRIP_PT = 16;
/** A header or footer image is at most this tall (a taller image is drawn smaller, centred). */
export const MAX_FRAME_IMAGE_PT = 300;
/** Room always left for the document itself on each page. */
export const MIN_CONTENT_PT = 144;

/**
 * Marks the footer printed on the last page only. Chromium cannot place an
 * element on the last page by itself: the renderer prints once, counts the
 * pages and prints again with the footer moved there (placeLastPageFooter).
 */
export const LAST_PAGE_FOOTER = "/*l-last-page-footer*/display:none;top:0";

/** Moves the last-page footer of a printed layout page onto its last page (`pages` from the first print). */
export function placeLastPageFooter(html: string, pages: number, pageHeightPt: number) {
  const footerHeight = /data-last-page-footer="([\d.]+)"/.exec(html)?.[1];
  if (!footerHeight || !html.includes(LAST_PAGE_FOOTER)) return html;
  // A hair above the page end, so the footer never spills onto a page of its own.
  const top = Math.round((Math.max(pages, 1) * pageHeightPt - Number(footerHeight) - 0.5) * 100) / 100;
  return html.replace(LAST_PAGE_FOOTER, `top:${top}pt`);
}

/** Whether a printed layout page needs a second print to place its last-page footer. */
export function needsLastPagePlacement(html: string) {
  return html.includes(LAST_PAGE_FOOTER);
}

/** The printed height of one page's area, in points (A4 less the page-number strip). */
export function printedPageHeightPt(html: string) {
  return html.includes("data-page-numbers") ? A4_HEIGHT_PT - PAGE_NUMBER_STRIP_PT : A4_HEIGHT_PT;
}
