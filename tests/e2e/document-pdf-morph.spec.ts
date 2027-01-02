import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// The document page's paper view changes in place: another template or a
// field tick morphs the page (no reload, no blank frame, no second request),
// and the Fields list sits beside the paper where there is room.
// Set PDF_MORPH_SHOTS to a folder to save screenshots.
const shotsDir = process.env.PDF_MORPH_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png` });
}

const CUSTOMER_EMAIL = "morph.accounts@example.com";

/** A posted invoice to a customer with an e-mail address, and two templates for sales invoices (Classic, Two boxes). */
async function invoiceWithTemplates() {
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { createDocumentTemplate } = await import("../../src/modules/document-templates/template-service");
  const businessId = demoBusinessId();
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { sqlite } = getBusinessDb(businessId, admin);
  const settings = sqlite.prepare("SELECT default_sales_account_id AS sales FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string };
  const stamp = Date.now();
  const customerId = createCustomer(businessId, admin, { name: `Morph ${stamp}`, email: CUSTOMER_EMAIL, defaultCurrencyCode: "AED" } as never) as unknown as string;
  const date = "2026-12-01";
  const invoiceId = createInvoice(businessId, admin, {
    customerId, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Morph work", quantity: "1", unitPrice: "100.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  }, "post");
  const classic = createDocumentTemplate(businessId, admin, { name: `Morph classic ${stamp}`, preset: "classic", documentTypes: ["sales-invoice"] });
  const boxes = createDocumentTemplate(businessId, admin, { name: `Morph boxes ${stamp}`, preset: "two-boxes", documentTypes: ["sales-invoice"] });
  return { businessId, invoiceId, classic: `Morph classic ${stamp}`, boxes: `Morph boxes ${stamp}`, templateIds: [classic, boxes], admin };
}

async function removeTemplates(businessId: string, admin: string, ids: string[]) {
  const { deleteDocumentTemplate } = await import("../../src/modules/document-templates/template-service");
  for (const id of ids) deleteDocumentTemplate(businessId, admin, id);
}

const paper = (page: Page) => page.locator('iframe[title="Document"]');

/** Marks the paper's document, so a reload (a new document) can be told from a change in place. */
async function markPaper(page: Page) {
  await paper(page).evaluate((frame: HTMLIFrameElement) => {
    (frame.contentDocument as unknown as { __morphMark: boolean }).__morphMark = true;
  });
}
const stillMarked = (page: Page) => paper(page).evaluate((frame: HTMLIFrameElement) => (frame.contentDocument as unknown as { __morphMark?: boolean }).__morphMark === true);
const paperHtml = (page: Page) => paper(page).evaluate((frame: HTMLIFrameElement) => frame.contentDocument?.documentElement.outerHTML ?? "");
const paperText = (page: Page) => paper(page).evaluate((frame: HTMLIFrameElement) => frame.contentDocument?.body?.innerText ?? "");

/** Counts the animation frames in which the paper shows no text, from now until `stop` is called. */
async function watchBlankFrames(page: Page) {
  await page.evaluate(() => {
    const state = { blank: 0, running: true };
    (window as unknown as { __blank: typeof state }).__blank = state;
    const tick = () => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Document"]');
      if (!frame?.contentDocument?.body?.innerText.trim()) state.blank += 1;
      if (state.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () => page.evaluate(() => {
    const state = (window as unknown as { __blank: { blank: number; running: boolean } }).__blank;
    state.running = false;
    return state.blank;
  });
}

test.describe("Document paper view: changes morph in place", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("switching template and ticking a field change the page in place; the Fields list docks beside the paper", async ({ page }) => {
    test.setTimeout(120_000);
    const { businessId, invoiceId, classic, boxes, templateIds, admin } = await invoiceWithTemplates();
    try {
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}`);
      await expect.poll(() => paperText(page)).toContain("Morph work");
      await markPaper(page);

      // Template: the action brings the new page back; the client asks for nothing else.
      const refreshes: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "GET" && request.url().includes("_rsc=")) refreshes.push(request.url());
      });
      const stopBlank = await watchBlankFrames(page);
      await page.getByLabel("Template").click();
      await page.getByRole("option", { name: new RegExp(classic) }).click();
      await expect(page.getByText(`Template changed to ${classic}`)).toBeVisible();
      await expect.poll(() => paperHtml(page)).toContain("#1f2937");
      await page.getByLabel("Template").click();
      await page.getByRole("option", { name: new RegExp(boxes) }).click();
      await expect.poll(() => paperHtml(page)).toContain("#1f5f6b");
      expect(await stopBlank(), "the paper never goes blank").toBe(0);
      expect(await stillMarked(page), "the paper was changed in place, not reloaded").toBe(true);
      expect(refreshes, "no second request after the action").toEqual([]);
      await shot(page, "01-template-switched");

      // Fields: a panel beside the paper at this width, with groups that fold.
      const fieldsButton = page.getByRole("button", { name: /^Fields/ });
      await fieldsButton.click();
      const panel = page.getByRole("region", { name: "Fields" });
      await expect(panel).toBeVisible();
      await expect(fieldsButton).toHaveAttribute("aria-expanded", "true");
      // Measured once the panel has slid open (the columns ease over 200ms).
      await expect
        .poll(async () => {
          const [paperBox, panelBox] = [(await paper(page).boundingBox())!, (await panel.boundingBox())!];
          return panelBox.x - (paperBox.x + paperBox.width);
        }, { message: "the panel is to the right of the paper" })
        .toBeGreaterThanOrEqual(0);
      // The first group is open, the others are folded.
      await expect(panel.getByRole("button", { name: /^Header/ })).toHaveAttribute("aria-expanded", "true");
      const customerGroup = panel.getByRole("button", { name: /^Customer/ });
      await expect(customerGroup).toHaveAttribute("aria-expanded", "false");
      await customerGroup.click();

      // A tick morphs the page at once (no reload, no blank frame) and is counted on the group.
      expect(await paperText(page)).toContain(CUSTOMER_EMAIL);
      const stopTickBlank = await watchBlankFrames(page);
      await panel.getByRole("checkbox", { name: "Customer email" }).click();
      await expect.poll(() => paperText(page)).not.toContain(CUSTOMER_EMAIL);
      await expect(fieldsButton).toHaveText(/^\s*Fields\s*$/);
      await expect(customerGroup).toContainText("1 hidden");
      expect(await stopTickBlank()).toBe(0);
      expect(await stillMarked(page)).toBe(true);
      expect(refreshes).toEqual([]);
      await shot(page, "02-field-ticked-panel");

      // The panel stays open on the next visit; a group with a change starts open.
      await page.reload();
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("button", { name: /^Customer/ })).toHaveAttribute("aria-expanded", "true");
      await expect.poll(() => paperText(page)).not.toContain(CUSTOMER_EMAIL);

      // Narrow: the list opens over the page instead.
      await page.setViewportSize({ width: 1100, height: 900 });
      await expect(panel).toBeHidden();
      await fieldsButton.click();
      const overlay = page.locator("[data-radix-popper-content-wrapper]");
      await expect(overlay.getByRole("button", { name: "Reset to template" })).toBeVisible();
      await shot(page, "03-fields-overlay");
      await overlay.getByRole("button", { name: "Reset to template" }).click();
      await expect.poll(() => paperText(page)).toContain(CUSTOMER_EMAIL);
      await expect(fieldsButton).toHaveText(/^Fields$/);
      await page.keyboard.press("Escape");

      // Closed from the panel: closed on the next visit.
      await page.setViewportSize({ width: 1600, height: 1000 });
      // Remembered in the background: a reload in the same moment would cut that off. Its own save, not that of the reset before it.
      const remembered = page.waitForResponse((response) => response.request().method() === "POST" && Boolean(response.request().postData()?.includes("pdfFieldsOpen")));
      await panel.getByRole("button", { name: "Close fields" }).click();
      await expect(fieldsButton).toHaveAttribute("aria-expanded", "false");
      await remembered;
      await page.reload();
      await expect(paper(page)).toBeVisible();
      // Closed, the panel stays in the page, folded away and switched off, so it can slide open.
      await expect(page.locator("[inert] #document-fields-panel")).toHaveCount(1);
      await expect(fieldsButton).toHaveAttribute("aria-expanded", "false");
    } finally {
      await removeTemplates(businessId, admin, templateIds);
    }
  });

  test("the template editor: the starting-design pictures redraw in place; picking a design replaces the page", async ({ page }) => {
    test.setTimeout(120_000);
    const { businessId, templateIds, admin } = await invoiceWithTemplates();
    const marked = (frames: HTMLIFrameElement[]) => frames.map((frame) => (frame.contentDocument as unknown as { __morphMark?: boolean }).__morphMark === true);
    try {
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(`/b/${businessId}/settings/document-templates/${templateIds[0]}`);
      const pictures = page.locator('iframe[title="Logo on top"], iframe[title="Modern"]');
      await expect(pictures).toHaveCount(2);
      await page.waitForTimeout(800);
      await pictures.evaluateAll((frames: HTMLIFrameElement[]) => frames.forEach((frame) => ((frame.contentDocument as unknown as { __morphMark: boolean }).__morphMark = true)));

      // Another font: the pictures take it a moment later, in the same documents (not reloaded).
      await page.getByRole("radiogroup", { name: "Font" }).getByRole("radio", { name: "Roboto" }).click();
      await expect
        .poll(() => pictures.evaluateAll((frames: HTMLIFrameElement[]) => frames.every((frame) => frame.contentDocument?.documentElement.outerHTML.includes("Roboto"))))
        .toBe(true);
      expect(await pictures.evaluateAll(marked)).toEqual([true, true]);

      // Picking a design replaces the page (a short cross-fade where the browser has it).
      const canvas = page.getByTestId("template-page");
      await page.getByRole("radio", { name: /Logo on top/ }).or(page.getByRole("button", { name: /Logo on top/ })).first().click();
      await page.getByRole("button", { name: "Replace the page" }).click();
      await expect(page.getByRole("radio", { name: /Logo on top/ }).or(page.getByRole("button", { name: /Logo on top/ })).first()).toHaveAttribute("aria-checked", "true");
      await expect.poll(() => canvas.evaluate((host) => host.shadowRoot?.innerHTML.includes("#0f766e") ?? false)).toBe(true);
      await shot(page, "04-editor-design-picked");
    } finally {
      await removeTemplates(businessId, admin, templateIds);
    }
  });
});
