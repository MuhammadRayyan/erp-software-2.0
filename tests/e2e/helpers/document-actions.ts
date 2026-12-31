import { expect, type Page } from "@playwright/test";

/**
 * Document forms save drafts only ("Save draft"); issuing, posting and
 * submitting for approval are done on the document page afterwards.
 */
export async function saveDraft(page: Page) {
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page).toHaveURL(/\/[a-f0-9-]{36}(?:\?.*)?$/);
}

/** Saves the draft, then runs a page action such as "Issue Quote" or "Post Invoice". */
export async function saveDraftThen(page: Page, action: string | RegExp) {
  await saveDraft(page);
  await page.getByRole("button", { name: action }).click();
}

/** Ticks one of the "Line columns" of a document form, as Account on sales documents. */
export async function showLineColumn(page: Page, name: string) {
  await page.getByRole("button", { name: "Line columns" }).click();
  const option = page.getByRole("checkbox", { name, exact: true });
  if ((await option.getAttribute("aria-checked")) !== "true") await option.click();
  await page.keyboard.press("Escape");
}
