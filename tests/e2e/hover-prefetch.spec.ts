import { test, expect, type Page } from '@playwright/test';
import { demoBusinessId, openDemoBusiness } from './helpers/session';

// Links preload the whole page when the pointer rests on them (src/components/ui/link.tsx),
// so a click usually opens a page that is already loaded. Preloading only runs in
// production builds, which is what the browser suite serves.

/** Records when the page asks the server for one path (page data requests only). */
function watchPage(page: Page, path: string) {
  const requestedAt: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    const headers = request.headers();
    // Page data requests carry `rsc`; server action posts (`next-action`) are not page loads.
    if (url.pathname === path && headers['rsc'] && !headers['next-action']) requestedAt.push(Date.now());
  });
  return {
    count: () => requestedAt.length,
    since: (time: number) => requestedAt.filter((at) => at >= time).length,
  };
}

function sidebarLink(page: Page, name: string) {
  return page.getByRole('navigation', { name: 'Business modules' }).getByRole('link', { name, exact: true });
}

test.describe('Hover preloading', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('a link is preloaded only once the pointer rests on it, and the click uses it', async ({ page }) => {
    const projectsPath = `/b/${demoBusinessId()}/projects`;
    const requests = watchPage(page, projectsPath);
    await page.waitForTimeout(1500);
    expect(requests.count()).toBe(0);

    await sidebarLink(page, 'Projects').hover();
    // The route outline, then the full page.
    await expect.poll(() => requests.count()).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(300);

    const clickedAt = Date.now();
    await sidebarLink(page, 'Projects').click();
    await page.waitForURL((url) => url.pathname === projectsPath);
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await page.waitForTimeout(1000);
    // The click opened the preloaded page instead of asking the server again.
    expect(requests.since(clickedAt)).toBe(0);
  });

  // The lists with <LiveRefresh> stay current by themselves; a page the server has just made must not be read again.
  test('a list page asks the server once when it opens, not twice', async ({ page }) => {
    const invoicesPath = `/b/${demoBusinessId()}/sales/invoices`;
    const requests = watchPage(page, invoicesPath);
    await sidebarLink(page, 'Sales invoices').hover();
    await expect.poll(() => requests.count()).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(300);
    const clickedAt = Date.now();
    await sidebarLink(page, 'Sales invoices').click();
    await page.waitForURL((url) => url.pathname === invoicesPath);
    await page.waitForTimeout(1500);
    expect(requests.since(clickedAt)).toBe(0);
  });

  test('a save clears preloaded pages, so the next visit shows the change', async ({ page }) => {
    const projectsPath = `/b/${demoBusinessId()}/projects`;
    const requests = watchPage(page, projectsPath);

    // Open the list from a preload, so it sits in the browser's page cache.
    await sidebarLink(page, 'Projects').hover();
    await expect.poll(() => requests.count()).toBeGreaterThanOrEqual(2);
    await sidebarLink(page, 'Projects').click();
    await page.waitForURL((url) => url.pathname === projectsPath);

    // Create a project without leaving the app (no full page load).
    // "AAA" sorts it to the top of name-ordered lists.
    const projectName = `AAA Hover Fresh ${Date.now()}`;
    await page.getByRole('link', { name: /new project/i }).first().click();
    await page.waitForURL((url) => url.pathname === `${projectsPath}/new`);
    await page.locator('#name').fill(projectName);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname.startsWith(`${projectsPath}/`) && !url.pathname.endsWith('/new'), { timeout: 15_000 });

    // Back to the list: it must show the new project, not the copy cached before the save.
    await sidebarLink(page, 'Projects').hover();
    await sidebarLink(page, 'Projects').click();
    await page.waitForURL((url) => url.pathname === projectsPath);
    await expect(page.getByText(projectName).first()).toBeVisible();
  });
});
