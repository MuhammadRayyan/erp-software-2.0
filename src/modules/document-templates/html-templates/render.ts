import { readFileSync } from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";
import { PDF_FONT_FILE_NAMES } from "../layout/fonts";
import { htmlTemplateParts, pdfTitle } from "../layout/layout-html";
import { hasPageFill, needsLastPagePlacement, placeLastPageFooter, printedPageHeightPt, withoutPageFill } from "../layout/page-frame";
import { withHtmlPdfPage } from "./browser-pool";
import { isStockThanks } from "../closing-line";
import { documentWatermark, isWithdrawn, withWatermarkHtml } from "../document-watermark";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData } from "../types";

const HTML_RENDER_TIMEOUT_MS = 15_000;
/** Where a page's head begins; without one, after its doctype. */
const HEAD_START = /<head(\s[^>]*)?>|^\s*(<!doctype[^>]*>)?\s*(<html[^>]*>)?(?![\s\S]*<head[\s>])/i;

/**
 * Renders a custom Handlebars HTML template to PDF through a pooled headless
 * Chrome instance, isolating each render in a fresh incognito browser context
 * with network requests and client scripts blocked.
 */
export async function renderHtmlTemplate(
  htmlTemplate: string,
  data: unknown,
  settings: unknown,
  /** Puts the files of the document's pictures in (the printer has no network). */
  embedImages: (html: string) => string = (html) => html,
): Promise<Buffer> {
  return printHtml(embedImages(embedPdfFonts(composeHtmlTemplate(htmlTemplate, data, settings))), { margins: pageMargins(settings) });
}

type HtmlRecord = { status?: string; trial?: boolean; noThanks?: boolean; customerAddress?: string; notes?: string; partyDetails?: { label: string; value: string }[]; consent?: { text: string; signer: string } };

/**
 * Who the employee is, and what they sign for an advance, in the places every
 * custom design has (the address, the notes), unless the design prints them itself.
 */
function payrollText(htmlTemplate: string, { customerAddress, notes, partyDetails, consent }: HtmlRecord): HtmlRecord {
  const prints = (name: string) => new RegExp(`\\{\\{[^}]*\\b${name}\\b`).test(htmlTemplate);
  return {
    ...(partyDetails?.length && !customerAddress && !prints("partyDetails") ? { customerAddress: partyDetails.map(({ label, value }) => `${label}: ${value}`).join(", ") } : {}),
    ...(consent && !prints("consent") ? { notes: [notes, consent.text, `${consent.signer}: ____________________  Date: ____________`].filter(Boolean).join("\n\n") } : {}),
  };
}

/**
 * The page a custom HTML design prints: the template filled in, plus what
 * the template cannot leave out: that a paper no longer counts
 * (CANCELLED, VOID, REPLACED), and TRIAL for a trial account.
 */
export function composeHtmlTemplate(htmlTemplate: string, data: unknown, settings: unknown): string {
  const template = Handlebars.compile(htmlTemplate);
  const record: HtmlRecord = typeof data === "object" && data !== null ? data : {};
  const words = payrollText(htmlTemplate, record);
  const given = settings as Partial<TemplateSettings> | null;
  const look = record.noThanks && isStockThanks(given?.footerText ?? "") ? { ...given, footerText: "" } : given;
  let html: string;
  if (/\b(sectionsAbove|sectionsBelow|formattedTerms|formattedDescription)\b/.test(htmlTemplate)) {
    const { css, descriptions, ...parts } = htmlTemplateParts(data as DocumentTemplateData, look as TemplateSettings);
    const safe = (value: string) => (value ? new Handlebars.SafeString(value) : "");
    html = template({
      ...record,
      ...words,
      ...Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, safe(value)])),
      lines: (data as DocumentTemplateData).lines.map((line, index) => ({ ...line, formattedDescription: safe(descriptions[index]) })),
      settings: look,
    });
    // Before the template's own styles, which win, and after its doctype, or the page is read as one without.
    html = html.replace(HEAD_START, (start) => `${start}<style>${css}</style>`);
  } else html = template({ ...record, ...words, settings: look });
  const title = pdfTitle(record as Partial<DocumentTemplateData>);
  if (title && !/<title[\s>]/i.test(html)) html = html.replace(HEAD_START, (start) => `${start}<title>${Handlebars.escapeExpression(title)}</title>`);
  return record.trial || isWithdrawn(record.status) ? withWatermarkHtml(html, documentWatermark(record.status, undefined, record.trial)) : html;
}

/**
 * Prints a template page (layout/layout-html.ts renderLayoutDocument)
 * to PDF. The page sets its own A4 size and margins in CSS, so Chromium adds
 * none; its fonts are embedded; a footer meant for the last page only is
 * placed after a first print has counted the pages. Spare space fills one
 * page only: a page that takes more prints again without it, exactly as it
 * would have (so it can never add a page).
 */
export async function renderHtmlPage(html: string): Promise<Buffer> {
  let page = embedPdfFonts(html);
  let first = await printHtml(page, { cssPage: true });
  if (hasPageFill(page) && pdfPageCount(first) > 1) {
    page = withoutPageFill(page);
    first = await printHtml(page, { cssPage: true });
  }
  if (!needsLastPagePlacement(page)) return first;
  return printHtml(placeLastPageFooter(page, pdfPageCount(first), printedPageHeightPt(page)), { cssPage: true });
}

/**
 * Prints a complete HTML page (already filled in, values escaped) to an A4
 * PDF in an isolated page: client scripts off, every network request blocked.
 */
async function printHtml(html: string, options: { cssPage: true } | { margins: ReturnType<typeof pageMargins> }): Promise<Buffer> {
  return withHtmlPdfPage(async (page) => {
    // Disable client-side JavaScript inside headless Chromium to block XSS and malicious scripts entirely.
    await page.setJavaScriptEnabled(false);
    // The template renders fully offline: block any external network request
    // (images, fonts, scripts) so template HTML cannot exfiltrate data or
    // make the server call arbitrary URLs.
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = request.url();
      const isLocal =
        url.startsWith("data:") ||
        url.startsWith("about:") ||
        url.startsWith("blob:");
      if (isLocal) {
        void request.continue();
      } else {
        void request.abort();
      }
    });
    await page.setContent(html, { waitUntil: "load", timeout: HTML_RENDER_TIMEOUT_MS });
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      timeout: HTML_RENDER_TIMEOUT_MS,
      ...("cssPage" in options
        ? { preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } }
        : { margin: options.margins }),
    });
    return Buffer.from(pdf);
  });
}

/** Page margins from the template settings (in points), so custom HTML honours the margin sliders too. */
function pageMargins(settings: unknown) {
  const value = (key: string) => {
    const raw = settings && typeof settings === "object" ? (settings as Record<string, unknown>)[key] : undefined;
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? `${raw}pt` : "30pt";
  };
  return { top: value("marginTop"), right: value("marginRight"), bottom: value("marginBottom"), left: value("marginLeft") };
}

/** Pages in a PDF Chromium printed (its page objects are plain, uncompressed dictionaries). */
export function pdfPageCount(pdf: Buffer) {
  return pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 1;
}

const fontCache = new Map<string, string>();

/**
 * The template fonts (/fonts/pdf/… in layout pages, and in custom HTML that
 * uses them) as data: URLs, read once from public/fonts/pdf/. Chromium prints
 * offline, so a font it cannot fetch would fall back to a system font.
 */
export function embedPdfFonts(html: string) {
  return html.replace(/url\((["']?)\/fonts\/pdf\/([a-z0-9-]+\.ttf)\1\)/g, (whole, _quote: string, file: string) => {
    if (!PDF_FONT_FILE_NAMES.includes(file)) return whole;
    let data = fontCache.get(file);
    if (!data) {
      try {
        data = `data:font/ttf;base64,${readFileSync(path.join(process.cwd(), "public", "fonts", "pdf", file)).toString("base64")}`;
      } catch (error) {
        // The logger is loaded only when needed: this module runs on the main thread for every batch of PDFs.
        void import("@/core/logger").then(({ logger }) => logger.error("PDF font file missing", { error, metadata: { file } }));
        return whole;
      }
      fontCache.set(file, data);
    }
    return `url("${data}")`;
  });
}
