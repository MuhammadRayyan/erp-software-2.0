import { isDraftNumber, nameDraft } from "@/lib/document-name";
/** A document named in a sentence: its number as written there, and its page below `/b/<business>/`. */
export type DocumentLink = { number: string; path: string };

/** A refusal that names documents: the message is shown with their numbers as links. */
export class LinkedError extends Error {
  readonly links: readonly DocumentLink[];
  constructor(message: string, links: readonly DocumentLink[]) {
    super(message);
    this.name = "LinkedError";
    this.links = links;
  }
}

/** The documents a refusal names, for an action's answer; undefined when it names none. */
export const errorLinks = (error: unknown) => (error instanceof LinkedError && error.links.length ? linksInWords(error.message, error.links) : undefined);

/** The links of a sentence once `nameDraft` has put its draft in words. */
function linksInWords(text: string, links: readonly DocumentLink[]) {
  const { phrase } = nameDraft(text);
  return links.map((link) => (phrase && isDraftNumber(link.number) ? { ...link, number: phrase } : link));
}

/** The sentence cut at the numbers it names, longest first so that INV-0001 never cuts INV-00012. */
export function splitAtLinks(sentence: string, links: readonly DocumentLink[]): (string | DocumentLink)[] {
  const { text } = nameDraft(sentence);
  const byNumber = new Map(linksInWords(sentence, links).map((link) => [link.number, link]));
  const numbers = [...byNumber.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!numbers.length) return [text];
  const pattern = new RegExp(`(${numbers.map((number) => number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`);
  return text.split(pattern).filter(Boolean).map((part) => byNumber.get(part) ?? part);
}
