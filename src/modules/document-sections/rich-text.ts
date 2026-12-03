/**
 * Formatted text for document sections (custom text blocks and terms):
 * paragraphs, bullet and numbered lists, bold, underline and one accent
 * colour. Stored as editor JSON, never as HTML, so the same value draws on the
 * PDF and on screen without any markup being trusted.
 */

export type RichMark = { type: "bold" | "underline" | "accent" };
export type RichText = { type: "text"; text: string; marks?: RichMark[] };
export type RichHardBreak = { type: "hardBreak" };
export type RichInline = RichText | RichHardBreak;
export type RichParagraph = { type: "paragraph"; content?: RichInline[] };
export type RichListItem = { type: "listItem"; content: RichBlock[] };
export type RichList = { type: "bulletList" | "orderedList"; content: RichListItem[] };
export type RichBlock = RichParagraph | RichList;
export type RichDoc = { type: "doc"; content: RichBlock[] };

/** Colour of the one highlight ("red text") on the PDF and the on-screen document. */
export const RICH_TEXT_ACCENT = "#dc2626";

const MARKS = new Set(["bold", "underline", "accent"]);
const MAX_TEXT = 20_000;
const MAX_DEPTH = 4;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanInline(node: unknown, budget: { chars: number }): RichInline | null {
  if (!isObject(node)) return null;
  if (node.type === "hardBreak") return { type: "hardBreak" };
  if (node.type !== "text" || typeof node.text !== "string" || !node.text) return null;
  const text = node.text.slice(0, Math.max(0, budget.chars));
  budget.chars -= text.length;
  if (!text) return null;
  const marks = Array.isArray(node.marks)
    ? (node.marks.filter((mark) => isObject(mark) && MARKS.has(String(mark.type))).map((mark) => ({ type: (mark as { type: RichMark["type"] }).type })) as RichMark[])
    : [];
  return marks.length ? { type: "text", text, marks } : { type: "text", text };
}

function cleanBlocks(nodes: unknown, depth: number, budget: { chars: number }): RichBlock[] {
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return [];
  const blocks: RichBlock[] = [];
  for (const node of nodes) {
    if (!isObject(node)) continue;
    if (node.type === "paragraph") {
      const content = Array.isArray(node.content) ? node.content.map((child) => cleanInline(child, budget)).filter((child): child is RichInline => child !== null) : [];
      blocks.push(content.length ? { type: "paragraph", content } : { type: "paragraph" });
    } else if (node.type === "bulletList" || node.type === "orderedList") {
      const items = (Array.isArray(node.content) ? node.content : [])
        .filter((item) => isObject(item) && item.type === "listItem")
        .map((item) => ({ type: "listItem" as const, content: cleanBlocks((item as { content?: unknown }).content, depth + 1, budget) }))
        .filter((item) => item.content.length > 0);
      if (items.length) blocks.push({ type: node.type, content: items });
    }
  }
  return blocks;
}

/** Keeps only the nodes and marks the documents can draw; anything else is dropped. */
export function sanitizeRichDoc(value: unknown): RichDoc | null {
  let input = value;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isObject(input) || input.type !== "doc") return null;
  const doc: RichDoc = { type: "doc", content: cleanBlocks(input.content, 0, { chars: MAX_TEXT }) };
  return isRichDocEmpty(doc) ? null : doc;
}

function inlineText(content: RichInline[] | undefined): string {
  return (content ?? []).map((node) => (node.type === "text" ? node.text : "\n")).join("");
}

export function isRichDocEmpty(doc: RichDoc | null | undefined): boolean {
  if (!doc) return true;
  return richDocToPlainText(doc).trim() === "";
}

/** The first non-empty line, for one-line previews. */
export function richDocFirstLine(doc: RichDoc | null | undefined): string {
  return richDocToPlainText(doc).split("\n").find((line) => line.trim()) ?? "";
}

/** Plain text with "•" / "1." list markers, e.g. for carrying terms onto an order. */
export function richDocToPlainText(doc: RichDoc | null | undefined): string {
  if (!doc) return "";
  const lines: string[] = [];
  const walk = (blocks: RichBlock[], indent: string) => {
    for (const block of blocks) {
      if (block.type === "paragraph") {
        lines.push(indent + inlineText(block.content));
      } else {
        block.content.forEach((item, index) => {
          const marker = block.type === "orderedList" ? `${index + 1}. ` : "• ";
          const start = lines.length;
          walk(item.content, indent + "   ");
          if (lines.length > start) lines[start] = indent + marker + lines[start].trimStart();
        });
      }
    }
  };
  walk(doc.content, "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const BULLET = /^\s*(?:[-*•●▪➢➤>]|\d+[.)])\s+/;

/** Turns plain text into formatted text: lines starting with "-", "•" or "1." become a bullet list. */
export function plainTextToRichDoc(text: string | null | undefined): RichDoc | null {
  const source = (text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!source) return null;
  const blocks: RichBlock[] = [];
  let list: RichList | null = null;
  for (const raw of source.split("\n")) {
    const isItem = BULLET.test(raw);
    const line = raw.replace(BULLET, "").trimEnd();
    if (isItem) {
      if (!list) {
        list = { type: "bulletList", content: [] };
        blocks.push(list);
      }
      list.content.push({ type: "listItem", content: [{ type: "paragraph", content: line ? [{ type: "text", text: line }] : undefined }] });
      continue;
    }
    list = null;
    blocks.push(line.trim() ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" });
  }
  return sanitizeRichDoc({ type: "doc", content: blocks });
}
