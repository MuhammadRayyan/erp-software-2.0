import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "erp-look-per-login-")),
  BETTER_AUTH_SECRET: "look-per-login-secret-123456",
  NODE_ENV: "test",
});

const { runMigrations } = await import("../../src/core/db/migrations/runner");
const { systemMigrations } = await import("../../src/core/db/migrations/system");
const { normalizeAppearance } = await import("../../src/modules/appearance/appearance-options");
const { MAX_LINE_LAYOUTS } = await import("../../src/modules/appearance/ui-state");
const { parseUiState, uiStatePatchSchema } = await import("../../src/modules/appearance/ui-state-schema");
const { rememberUiState } = await import("../../src/modules/appearance/ui-state-service");
const { getSystemSqlite } = await import("../../src/core/db/system");
const { forgetBrowserChoices, noteSignIn } = await import("../../src/lib/browser-choices");

const columnsOf = (sqlite: Database.Database) => (sqlite.prepare(`PRAGMA table_info("user_settings")`).all() as { name: string }[]).map((column) => column.name);

test("system v18 adds the look to the login and keeps what was saved", () => {
  const sqlite = new Database(":memory:");
  runMigrations(sqlite, { label: "system database", migrations: systemMigrations.filter((migration) => migration.version <= 17) });
  assert.ok(!columnsOf(sqlite).includes("theme_accent"));
  sqlite.exec(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES ('u1', 'A', 'a@example.test', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  sqlite.exec(`INSERT INTO "user_settings" ("user_id", "theme_font", "theme_size", "theme_mode", "table_density") VALUES ('u1', 'lato', 'large', 'dark', 'compact')`);
  runMigrations(sqlite, { label: "system database", migrations: systemMigrations });
  assert.deepEqual(sqlite.prepare(`SELECT "theme_font", "theme_size", "theme_mode", "table_density", "theme_accent", "nav_style", "ui_state_json" FROM "user_settings"`).get(), {
    theme_font: "lato", theme_size: "large", theme_mode: "dark", table_density: "compact", theme_accent: null, nav_style: null, ui_state_json: null,
  });
  sqlite.close();
});

test("a colour style nobody knows, or none, is the standard one", () => {
  assert.deepEqual([normalizeAppearance({}).themeAccent, normalizeAppearance({}).navStyle], ["classic", "light"]);
  assert.deepEqual([normalizeAppearance({ themeAccent: "neon", navStyle: "<b>" }).themeAccent, normalizeAppearance({ navStyle: "<b>" }).navStyle], ["classic", "light"]);
  assert.equal(normalizeAppearance({ themeAccent: "gulf" }).themeAccent, "gulf");
});

test("damaged interface state loses only the damaged part", () => {
  for (const junk of [null, undefined, "", "{", "[]", "null", "7", '"text"']) assert.deepEqual(parseUiState(junk), {});
  assert.deepEqual(
    parseUiState(JSON.stringify({ sidebarCollapsed: true, closedMenuGroups: { Sales: "yes" }, pdfFieldsOpen: false, lineColumnWidths: { "item,qty": { item: 300, qty: 80 } }, unknown: 1 })),
    { sidebarCollapsed: true, pdfFieldsOpen: false, lineColumnWidths: { "item,qty": { item: 300, qty: 80 } } },
  );
});

test("a change carries known parts of a sensible size only", () => {
  assert.ok(uiStatePatchSchema.safeParse({ sidebarCollapsed: false }).success);
  assert.ok(!uiStatePatchSchema.safeParse({ isSuperAdmin: true }).success);
  assert.ok(!uiStatePatchSchema.safeParse({ lineColumnWidths: { a: { item: -5 } } }).success);
  const layouts = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`set-${index}`, { item: 100 }]));
  assert.ok(uiStatePatchSchema.safeParse({ lineColumnWidths: layouts(MAX_LINE_LAYOUTS) }).success);
  assert.ok(!uiStatePatchSchema.safeParse({ lineColumnWidths: layouts(MAX_LINE_LAYOUTS + 1) }).success);
});

const addUser = (id: string) =>
  getSystemSqlite().prepare(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).run(id, id, `${id}@example.test`);
const remembered = (id: string) =>
  parseUiState((getSystemSqlite().prepare(`SELECT "ui_state_json" AS json FROM "user_settings" WHERE "user_id" = ?`).get(id) as { json: string } | undefined)?.json);

test("saving one thing leaves the others, two tabs do not undo each other, and nobody sees another person's", () => {
  addUser("ada");
  addUser("bo");
  rememberUiState("ada", { sidebarCollapsed: true });
  rememberUiState("ada", { closedMenuGroups: { Sales: true } });
  // A second tab that was opened before the first change knows nothing of Sales.
  rememberUiState("ada", { closedMenuGroups: { Inventory: true } });
  rememberUiState("ada", { lineColumnWidths: { "item,qty": { item: 300, qty: 80 } } });
  rememberUiState("ada", { lineColumnWidths: { "item,price": { item: 200, price: 90 } } });
  assert.deepEqual(remembered("ada"), {
    sidebarCollapsed: true,
    closedMenuGroups: { Sales: true, Inventory: true },
    lineColumnWidths: { "item,qty": { item: 300, qty: 80 }, "item,price": { item: 200, price: 90 } },
  });
  rememberUiState("ada", { closedMenuGroups: { Sales: false }, sidebarCollapsed: false });
  assert.deepEqual([remembered("ada").closedMenuGroups, remembered("ada").sidebarCollapsed], [{ Inventory: true }, false]);
  assert.deepEqual(remembered("bo"), {});
});

test("only the layouts changed last are kept, and a long list of columns still counts", () => {
  addUser("cy");
  for (let index = 0; index < MAX_LINE_LAYOUTS + 3; index += 1) rememberUiState("cy", { lineColumnWidths: { [`set-${index}`]: { item: 100 + index } } });
  rememberUiState("cy", { lineColumnWidths: { "set-5": { item: 555 } } });
  const kept = Object.keys(remembered("cy").lineColumnWidths!);
  assert.equal(kept.length, MAX_LINE_LAYOUTS);
  assert.ok(!kept.includes("set-0"));
  assert.equal(kept.at(-1), "set-5", "changed last, so it goes last");
  const manyColumns = ["item", ...Array.from({ length: 30 }, () => `cf_${crypto.randomUUID()}`)].join(",");
  assert.ok(uiStatePatchSchema.safeParse({ lineColumnWidths: { [manyColumns]: { item: 100 } } }).success);
});

test("another login on the same browser does not inherit the lists' browser copies", () => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  // Object.keys(localStorage) lists what is stored.
  const storage = new Proxy(localStorage, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  Object.assign(globalThis, { window: { localStorage: storage } });
  try {
    store.set("uaemanager.cols.b1.sales-invoices", "{}");
    noteSignIn("ada");
    assert.ok(store.has("uaemanager.cols.b1.sales-invoices"), "the first sign-in after the update says nothing about who came before");
    noteSignIn("ada");
    assert.ok(store.has("uaemanager.cols.b1.sales-invoices"));
    store.set("uaemanager.cols.admin-accounts", "{}");
    store.set("erp.draft.invoice:new", "typed");
    noteSignIn("bo");
    assert.deepEqual([...store.keys()].sort(), ["erp.draft.invoice:new", "uae_manager_last_login", "uaemanager.cols.admin-accounts"], "unsaved forms and the platform admin's lists stay");
    store.set("uaemanager.overview.range.b1", "{}");
    forgetBrowserChoices();
    assert.ok(!store.has("uaemanager.overview.range.b1"));
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
