/**
 * What a document is called on screen and paper. Drafts of invoices, notes and
 * money are filed under a DRAFT- reference until they are posted (see the
 * numbering service); people read "Draft" instead. Pure, for pages and papers.
 */
const DRAFT_REFERENCE = /^DRAFT-/i;

/** True for the reference a draft is filed under, not a number of its own. */
export const isDraftNumber = (number: string | null | undefined) => DRAFT_REFERENCE.test(number ?? "");

/** The document's number, or "Draft" until it has one. */
export const shownNumber = (number: string) => (isDraftNumber(number) ? "Draft" : number);

/** The same in SQL. */
export const shownNumberSql = (column: string) => `CASE WHEN ${column} LIKE 'DRAFT-%' THEN 'Draft' ELSE ${column} END`;

/** For a question about one document: " INV-0004", nothing for a draft ("Delete draft?"). */
export const askedNumber = (number: string) => (isDraftNumber(number) ? "" : ` ${number}`);

/** The title of a document's page: its number, or "Draft invoice" until it has one. */
export const documentTitle = (number: string, noun: string) => (isDraftNumber(number) ? `Draft ${noun}` : number);

const REFERENCE = "DRAFT-[A-Z]+-\\d+";
const NOUN = "(?:(?:draft|sales|purchase|supplier|customer) )*(?:invoice|credit note|debit note|receipt|payment|refund) ";
const NAMED = new RegExp(`(\\b(?:on|to|with|from|by|in|of|for) )?(\\b${NOUN})?${REFERENCE}( is a draft\\b)?`, "gi");

/**
 * A sentence that names one draft by the reference it is filed under, in
 * people's words: "is on sales invoice DRAFT-INV-0002" becomes "is on a draft
 * sales invoice". `phrase` is what now stands for the reference, for a link.
 * Two different drafts keep their references: only those tell them apart.
 */
export function nameDraft(text: string): { text: string; phrase?: string } {
  if (new Set(text.match(new RegExp(REFERENCE, "gi"))).size !== 1) return { text };
  let phrase: string | undefined;
  const named = text.replace(NAMED, (_, before: string | undefined, noun: string | undefined, isDraft: string | undefined, at: number) => {
    const what = (noun ?? "").trim().replace(/^draft /i, "").replace(/^./, (letter) => letter.toLowerCase());
    const first = !before && (at === 0 || /^[A-Z]/.test(noun ?? ""));
    const a = first ? "A" : "a";
    if (isDraft) return `${before ?? ""}${a} ${(phrase = what || "document")}${isDraft}`;
    if (!what) return `${before ?? ""}${a} ${(phrase = "draft")}`;
    return `${before ? `${before}a ` : ""}${(phrase = `${first ? "Draft" : "draft"} ${what}`)}`;
  });
  return { text: named, phrase };
}
