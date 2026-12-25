import type { Page } from "@playwright/test";

/**
 * The paper view of a document: the PDF's own HTML in a sandboxed frame.
 */
export const documentPaper = (page: Page) => page.frameLocator("iframe[title='Document']").locator("body");

/** The paper frame itself (for visibility and size checks). */
export const documentPaperFrame = (page: Page) => page.locator("iframe[title='Document']");

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A label-and-value row on the paper ("PO no." : "LPO-1"), found by its label. */
export const paperField = (page: Page, label: string) =>
  documentPaper(page).locator("table.l-kv tr, .l-stack").filter({ hasText: new RegExp(`^\\s*${escapeRegExp(label)}\\s*:?`) });
