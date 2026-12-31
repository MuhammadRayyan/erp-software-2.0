import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isNavItemAllowed, primaryNav, settingsNav } from "../../src/components/app-shell/nav-items";
import { resolveDefaultLandingPath } from "../../src/components/app-shell/nav-customization";
import { PermissionsProvider } from "../../src/components/permissions-provider";
import { Button } from "../../src/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/ui/dropdown-menu";
import Link from "../../src/components/ui/link";
import { getEmptyCapabilities, getFullCapabilities, mayOpen, moduleKeys, rightsToOpen, rightToAskFor, type ActionKey, type ModuleCapabilities, type ModuleKey } from "../../src/core/permissions/module-access";
import { capabilitiesForPreset, PERMISSION_PRESETS } from "../../src/core/permissions/permission-presets";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "../../src/modules/inventory/stock-document-menu-item";
import { roleName, roleOfRights } from "../../src/modules/permissions/permission-editor";
import { actionErrorMessage, NO_LONGER_ACCESS } from "../../src/lib/action-result";
import { withMade } from "../../src/lib/way-back";

const rights = (given: Partial<Record<ModuleKey, ActionKey[]>>): ModuleCapabilities => ({ ...getEmptyCapabilities(), ...given });
const B = "/b/x";
const markup = (node: ReactNode, capabilities: ModuleCapabilities) =>
  renderToStaticMarkup(h(PermissionsProvider, { capabilities, isAdministrator: false, children: node }));
const modulesOf = (capabilities: ModuleCapabilities) => moduleKeys.filter((key) => capabilities[key].length > 0);

test("what a page takes: its module, a form the right to create or edit, a transfer the right to post", () => {
  const seller = rights({ sales: ["view", "create"] });
  const clerk = rights({ banking: ["view", "create", "edit"] });
  for (const [capabilities, path, expected] of [
    [seller, "/sales/invoices/1", true],
    [seller, "/sales/invoices/new?customerId=/edit", true],
    [seller, "/sales/invoices/1/edit", false],
    [seller, "/sales/invoices/1/edit?returnTo=%2Foverview#lines", false],
    [seller, "/purchases/goods-receipts/1", false],
    [seller, "/purchases/payments", true],
    [seller, "/purchases/payments/1", false],
    [seller, "/settings/profile", true],
    [seller, "/settings/activity-log", true],
    [seller, "/settings", false],
    [seller, "/overview", true],
    [clerk, "/banking/transactions/new", true],
    [clerk, "/banking/transfers/new?fromAccountId=1", false],
    [clerk, "/banking/transfers/1", true],
    [rights({ banking: ["view", "create", "post"] }), "/banking/transfers/new", true],
    [rights({ inventory: ["view"] }), "/sales/delivery-notes/1", true],
    [rights({ inventory: ["view"] }), "/customers/1", false],
    [rights({ settings: ["view"] }), "/settings/document-templates/new", false],
    [rights({ settings: ["view", "edit"] }), "/settings/document-templates/new", true],
    // Stock reports also take the right to Inventory.
    [rights({ reports: ["view"] }), "/reports/stock-on-hand", false],
    [rights({ reports: ["view"], inventory: ["view"] }), "/reports/stock-on-hand", true],
    [rights({ reports: ["view"] }), "/reports/general-ledger?from=2026-01-01", true],
  ] as const) assert.equal(mayOpen(capabilities, `${B}${path}`), expected, path);
  // Addresses that are no page of a business.
  for (const href of ["/businesses", "https://example.test/b/x/sales/invoices", "#lines", "/api/businesses/x/documents/1/pdf", ""]) assert.equal(rightsToOpen(href), null, href);
});

test("Sent emails: the same answer from the menu, a link and a new load, for who sells or buys; not for who does neither", () => {
  const sent = `${B}/settings/email?tab=sent-emails`;
  for (const key of ["sales", "purchases", "settings"] as const) assert.equal(mayOpen(rights({ [key]: ["view"] }), sent), true, key);
  for (const key of ["payroll", "inventory", "banking"] as const) assert.equal(mayOpen(rights({ [key]: ["view"] }), sent), false, key);
  // Only the page with tabs; its neighbours stay with Settings.
  assert.equal(mayOpen(rights({ sales: ["view"] }), `${B}/settings/email-templates`), false);
});

test("a link is plain text without the right, and a link with it", () => {
  const link = h(Link, { href: `${B}/customers/1`, className: "font-medium text-primary hover:underline", title: "Palm Court" }, "Palm Court");
  assert.match(markup(link, rights({ sales: ["view"] })), /<a [^>]*href="\/b\/x\/customers\/1"/);
  const plain = markup(link, rights({ inventory: ["view"] }));
  assert.match(plain, /^<span title="Palm Court" class="font-medium\s*">Palm Court<\/span>$/);
  // Outside a business (platform admin, sign-in) nothing is asked.
  assert.match(renderToStaticMarkup(link), /<a /);
});

test("a button or menu entry that leads where one may not go isn't there", () => {
  const button = h(Button, { asChild: true, permission: "create", permissionModule: "banking" }, h(Link, { href: `${B}/banking/transfers/new` }, "Transfer"));
  assert.equal(markup(button, rights({ banking: ["view", "create"] })), "");
  assert.match(markup(button, rights({ banking: ["view", "create", "post"] })), /Transfer/);
});

test("a menu with nothing in it for this person has no button", () => {
  const menu = (...items: ReactNode[]) => h(DropdownMenu, null,
    h(DropdownMenuTrigger, { asChild: true }, h("button", null, "More")),
    h(DropdownMenuContent, null, ...items));
  const profile = h(DropdownMenuItem, { asChild: true, key: "p" }, h(Link, { href: `${B}/customers/1` }, "Customer profile"));
  const edit = h(DropdownMenuItem, { permission: "edit", permissionModule: "sales", key: "e" }, "Edit");
  const viewer = rights({ inventory: ["view"] });
  assert.equal(markup(menu(profile, h(DropdownMenuSeparator, { key: "s" }), edit), viewer), "");
  assert.equal(markup(menu(null, false, h(StockDocumentMenuItem, { key: "d", kind: "delivery-note", businessId: "x", source: { invoiceId: "1" } }), h(AddDeliveriesMenuItem, { key: "a", kind: "delivery-note", onSelect: () => {} })), viewer), "", "entries in components of their own");
  assert.match(markup(menu(h(StockDocumentMenuItem, { kind: "delivery-note", businessId: "x", source: { invoiceId: "1" } })), rights({ inventory: ["view", "create"] })), /More/);
  assert.match(markup(menu(profile, edit), rights({ sales: ["view"] })), /More/);
  // Something it can't look into counts as an entry.
  assert.match(markup(menu(h(function Unknown() { return null; })), viewer), /More/);
});

test("every ready-made role, and every single module: the menu holds only pages that open, and so does the first page", () => {
  const people = [
    ...PERMISSION_PRESETS.map(({ id }) => [id, capabilitiesForPreset(id, moduleKeys)] as const),
    ...moduleKeys.map((key) => [`only ${key}`, rights({ [key]: ["view"] })] as const),
    ["administrator", getFullCapabilities()] as const,
  ];
  for (const [who, capabilities] of people) {
    const modules = modulesOf(capabilities);
    for (const item of [...primaryNav.flatMap((group) => group.items), settingsNav]) {
      if (isNavItemAllowed(item, modules)) assert.ok(mayOpen(capabilities, `${B}${item.path}`), `${who}: ${item.path}`);
    }
    // While approvals are off their queue is hidden, as `getHiddenNavPaths` does.
    const first = resolveDefaultLandingPath(["/approvals"], new Set(modules));
    assert.ok(mayOpen(capabilities, `${B}${first}`), `${who} starts on ${first}`);
    assert.equal(first === "/overview", modules.some((key) => ["sales", "purchases", "banking", "reports"].includes(key)), `${who}: ${first}`);
  }
  assert.equal(resolveDefaultLandingPath(["/approvals"], new Set(["inventory"])), "/sales/delivery-notes");
  assert.equal(resolveDefaultLandingPath(["/approvals"], new Set(["payroll"])), "/payroll/employees");
  assert.equal(resolveDefaultLandingPath(["/approvals"], new Set([])), "/settings/profile");
});

test("a role keeps its name until a right changes, and the user it was copied from", () => {
  const all = [...moduleKeys];
  const sales = capabilitiesForPreset("sales", all);
  const users = [{ id: "u1", name: "Sara", capabilities: rights({ banking: ["view", "create"] }) }];
  assert.equal(roleOfRights(sales, "", all, []), "preset:sales", "as it was given");
  assert.equal(roleOfRights({ ...sales, banking: ["view"] }, "preset:sales", all, []), "", "a tick more");
  assert.equal(roleOfRights(sales, "preset:accountant", all, []), "preset:sales", "ticked back by hand");
  assert.equal(roleOfRights(users[0].capabilities, "user:u1", all, users), "user:u1");
  assert.equal(roleOfRights(users[0].capabilities, "", all, users), "", "nobody was chosen");
  assert.equal(roleOfRights({ ...sales, sales: [...sales.sales].reverse() }, "", all, []), "preset:sales", "the order they were stored in doesn't count");
  assert.equal(roleOfRights(getEmptyCapabilities(), "", all, []), "");
  assert.equal(roleName(sales, all), "Sales");
  assert.equal(roleName({ ...sales, reports: ["view"] }, all), "Custom", "somebody added before keeps the rights, not the name");
});

test("the record just made is chosen, never instead of one the address names", () => {
  assert.equal(withMade({ made: "customer:c1" } as { made?: string; customerId?: string }).customerId, "c1");
  assert.equal(withMade({ made: "customer:c1", customerId: "c0" }).customerId, "c0");
  const supplier = withMade({ made: "supplier:s1" } as { made?: string; customerId?: string; supplierId?: string });
  assert.deepEqual([supplier.customerId, supplier.supplierId], [undefined, "s1"]);
  assert.deepEqual(withMade({ customerId: "c0" }), { customerId: "c0" });
});

test("refusals say whom to ask, and no code reaches the screen", () => {
  assert.equal(rightToAskFor("payroll"), "Ask an administrator for the right to view HR & payroll.");
  assert.equal(rightToAskFor("delivery-notes", "create"), "Ask an administrator for the right to create in Sales & invoicing or Inventory.");
  assert.equal(rightToAskFor(undefined), "Ask an administrator.");
  assert.equal(actionErrorMessage(new Error("BUSINESS_ACCESS_DENIED"), "x"), NO_LONGER_ACCESS);
  assert.equal(actionErrorMessage(new Error("BUSINESS_ACCESS_DENIED: Only an administrator can do this."), "x"), "Only an administrator can do this.");
});
