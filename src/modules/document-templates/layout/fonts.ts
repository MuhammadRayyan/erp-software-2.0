/**
 * The four template fonts, as `@font-face` rules over the files in
 * public/fonts/pdf/ (the same files the Standard designs embed through
 * react-pdf). In the browser (editor canvas, paper view) they load from
 * /fonts/pdf/…; for the PDF, html-templates/render.ts swaps those URLs for
 * the files' bytes, because Chromium prints with network requests blocked.
 */
export const PDF_FONT_DIR = "/fonts/pdf/";

const FONT_FILES: Record<string, { family: string; regular: string; bold: string }> = {
  Inter: { family: "Inter", regular: "inter-400.ttf", bold: "inter-700.ttf" },
  Roboto: { family: "Roboto", regular: "roboto-400.ttf", bold: "roboto-700.ttf" },
  "Open Sans": { family: "Open Sans", regular: "opensans-400.ttf", bold: "opensans-700.ttf" },
  Lato: { family: "Lato", regular: "lato-400.ttf", bold: "lato-700.ttf" },
};

/** Every font file a template page may reference (what the PDF renderer may embed). */
export const PDF_FONT_FILE_NAMES = Object.values(FONT_FILES).flatMap((font) => [font.regular, font.bold]);

/** The CSS family list for a template font (unknown names fall back to Inter). */
export function fontFamilyCss(fontName: string | undefined) {
  const font = FONT_FILES[fontName ?? ""] ?? FONT_FILES.Inter;
  return `'${font.family}',Arial,Helvetica,sans-serif`;
}

/** `@font-face` rules (regular and bold) for one template font. */
export function fontFaceCss(fontName: string | undefined) {
  const font = FONT_FILES[fontName ?? ""] ?? FONT_FILES.Inter;
  const face = (file: string, weight: number) =>
    `@font-face{font-family:'${font.family}';font-style:normal;font-weight:${weight};font-display:block;src:url("${PDF_FONT_DIR}${file}") format("truetype")}`;
  // 600 (labels, table headings) maps to the bold file, as react-pdf does.
  return `${face(font.regular, 400)}\n${face(font.bold, 700)}`;
}
