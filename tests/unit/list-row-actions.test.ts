import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ListRowActions } from "../../src/components/list-row-actions";
import { PermissionsProvider } from "../../src/components/permissions-provider";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import type { ModuleCapabilities } from "../../src/core/permissions/module-access";

type Props = Parameters<typeof ListRowActions>[0];
const noop = () => {};

function render(props: Props, permissions?: { readOnly?: boolean; isAdministrator?: boolean }) {
  let node: ReactNode = createElement(TooltipProvider, null, createElement(ListRowActions, props));
  if (permissions) {
    const provider: Parameters<typeof PermissionsProvider>[0] = {
      capabilities: {} as ModuleCapabilities,
      isAdministrator: permissions.isAdministrator ?? true,
      readOnly: permissions.readOnly ?? false,
      children: node,
    };
    node = createElement(PermissionsProvider, provider);
  }
  return renderToStaticMarkup(node);
}

const menu = createElement("span", null, "menu items");

test("ListRowActions: Edit, red Delete and the ⋯ menu, labelled with the row's name", () => {
  const html = render({ name: "Net 30", onEdit: noop, onDelete: noop, menu });
  assert.match(html, /<button[^>]*aria-label="Edit Net 30"/);
  assert.match(html, /<button[^>]*class="[^"]*text-danger[^"]*"[^>]*aria-label="Delete Net 30"/);
  assert.match(html, /aria-label="Actions for Net 30"[^>]*aria-haspopup="menu"/);
  // Edit, then Delete, then the menu.
  assert.ok(html.indexOf("Edit Net 30") < html.indexOf("Delete Net 30"));
  assert.ok(html.indexOf("Delete Net 30") < html.indexOf("Actions for Net 30"));
  // Never submits a surrounding form; clicks never open the row.
  assert.equal((html.match(/<button[^>]*type="button"/g) ?? []).length, 3);
  assert.match(html, /data-no-row-click/);
});

test("ListRowActions: editHref makes Edit a link to the page", () => {
  const html = render({ name: "Invoice A4", editHref: "/b/x/settings/document-templates/t1" });
  assert.match(html, /<a[^>]*aria-label="Edit Invoice A4"[^>]*href="\/b\/x\/settings\/document-templates\/t1"/);
  assert.doesNotMatch(html, /Delete Invoice A4/);
  assert.doesNotMatch(html, /Actions for/);
});

test("ListRowActions: only the actions that are given and allowed appear", () => {
  // No handlers, no menu: nothing at all.
  assert.equal(render({ name: "Kilograms" }), "");
  // can* flags hide the buttons (a built-in template) but keep its menu (Clone).
  const builtIn = render({ name: "Standard", editHref: "/t", onDelete: noop, canEdit: false, canDelete: false, menu });
  assert.doesNotMatch(builtIn, /Edit Standard|Delete Standard/);
  assert.match(builtIn, /Actions for Standard/);
  // An empty menu shows no ⋯.
  assert.doesNotMatch(render({ name: "Pieces", onEdit: noop, menu: null }), /Actions for/);
  // A row without a menu can keep the ⋯ slot so its icons line up with the rows that have one.
  assert.match(render({ name: "Pieces", onEdit: noop, reserveMenuSpace: true }), /<span class="size-8" aria-hidden="true"><\/span><\/div>$/);
  // Disabled while a row action runs.
  assert.match(render({ name: "Pieces", onEdit: noop, disabled: true }), /<button[^>]*disabled=""[^>]*aria-label="Edit Pieces"/);
});

test("ListRowActions: permissions hide Edit and Delete", () => {
  // A read-only account can view and export only.
  const readOnly = render({ name: "Net 30", onEdit: noop, onDelete: noop }, { readOnly: true });
  assert.equal(readOnly, "");
  // Lists that only need "view" (PDF templates) still show their buttons.
  const viewOnly = render({ name: "Mine", editHref: "/t", onDelete: noop, editPermission: "view", deletePermission: "view" }, { readOnly: true });
  assert.match(viewOnly, /Edit Mine/);
  assert.match(viewOnly, /Delete Mine/);
  // Delete can need its own permission (custom fields use "delete").
  const noDelete = render({ name: "Field", onEdit: noop, onDelete: noop, deletePermission: "delete" }, { isAdministrator: false });
  assert.doesNotMatch(noDelete, /Delete Field/);
});

test("Settings lists keep Edit and Delete out of the ⋯ menu", () => {
  const root = process.cwd();
  for (const file of [
    "src/components/settings-list-manager.tsx",
    "src/modules/document-templates/components/template-list.tsx",
    "src/modules/accounting/components/tax-code-manager.tsx",
    "src/modules/custom-fields/custom-field-form.tsx",
    "src/app/b/[businessId]/settings/bank-rules/bank-rules-manager.tsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.match(source, /<ListRowActions/, `${file} uses ListRowActions`);
    assert.doesNotMatch(source, /\/> Edit\s*<\/DropdownMenuItem>/, `${file} has no Edit menu item`);
    assert.doesNotMatch(source, /\/> Delete\s*<\/DropdownMenuItem>/, `${file} has no Delete menu item`);
  }
});
