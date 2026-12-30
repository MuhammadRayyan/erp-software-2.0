import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

const heading = (page: Page) => page.locator("h1.page-title");

/** "New revision" stands under More. */
async function revisionOffered(page: Page, offered: boolean) {
  if (offered) await expect(page.getByRole("button", { name: "Issue quote" })).toHaveCount(0);
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "New revision" })).toHaveCount(offered ? 1 : 0);
  await page.keyboard.press("Escape");
}

/** The revision opens in its form; Cancel leads to its own page. */
async function revise(page: Page) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "New revision" }).click();
  await expect(page).toHaveURL((url) => url.pathname.endsWith("/edit"));
  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL((url) => !url.pathname.endsWith("/edit"));
}

// Draft quotes carry a DRAFT- reference; the quote number is given when issued.
// Revisions: going back to an earlier one with "Make current", numbering forward.
test.describe("Quote draft numbering and revisions", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("draft → issue → R1 → R2 → make R1 current → R3", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/sales/quotes/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Revision flow work");
    await page.getByLabel("Line 1 unit price").fill("100");
    await page.getByRole("button", { name: "Save draft" }).click();

    // Draft: a draft reference, no New Revision.
    await expect(heading(page)).toHaveText(/^DRAFT-SQ-\d+$/);
    await revisionOffered(page, false);

    // Issued: the real number.
    await page.getByRole("button", { name: "Issue Quote" }).click();
    await expect(heading(page)).toHaveText(/^SQ-\d+$/);
    const base = (await heading(page).textContent())!.trim();
    const quoteUrl = page.url();

    // R1 is a draft beside the quote, which stays in force: whoever leaves the form has changed nothing.
    await revise(page);
    await expect(heading(page)).toHaveText(`${base}-R1`);
    const r1Url = page.url();
    await expect(page.getByText(`${base} stays in force until this revision is issued.`)).toBeVisible();
    await page.goto(quoteUrl);
    await expect(page.getByRole("button", { name: "Convert", exact: true })).toBeVisible();
    await revisionOffered(page, false);
    await page.getByText("Revision 1 is a draft").getByRole("link", { name: `${base}-R1` }).click();
    await page.getByRole("button", { name: "Issue Quote" }).click();
    await revisionOffered(page, true);

    // R2, issued.
    await revise(page);
    await expect(heading(page)).toHaveText(`${base}-R2`);
    const r2Url = page.url();
    await page.getByRole("button", { name: "Issue Quote" }).click();
    await revisionOffered(page, true);

    // The customer prefers R1: open it and make it current.
    await page.goto(r1Url);
    await revisionOffered(page, false);
    await page.getByRole("button", { name: "Make current" }).click();
    await expect(page.getByText("This version is current now")).toBeVisible();
    await expect(page.getByRole("button", { name: "Make current" })).toHaveCount(0);

    // R2 now points back to R1 as the current quote, not the newest revision.
    await page.goto(r2Url);
    await expect(page.getByText(`This is an earlier version. The current one is ${base}-R1.`)).toBeVisible();
    await page.goto(r1Url);

    // More changes: the next revision is R3 (the customer already has R2).
    await revise(page);
    await expect(heading(page)).toHaveText(`${base}-R3`);

    // Declined by mistake: Reopen takes it back.
    await page.goto(r1Url);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Decline" }).click();
    await expect(page.locator("main").getByText("Declined", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Reopen" }).click();
    await expect(page.locator("main").getByText("Sent", { exact: true })).toBeVisible();
  });
});
