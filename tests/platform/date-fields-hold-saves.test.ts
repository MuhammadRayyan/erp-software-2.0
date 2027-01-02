import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// A date that can't be read stops every save in its form or window. The guard
// (lib/wrong-date.ts) knows a save by its button, so this finds every form and
// window with a date field and checks that the buttons that save there are known.

const { holdSave, savingElement } = await import("../../src/lib/wrong-date");
const { Button } = await import("../../src/components/ui/button");

const files = readdirSync("src", { recursive: true, encoding: "utf8" }).map((file) => path.posix.join("src", file.replaceAll("\\", "/"))).filter((file) => /\.tsx?$/.test(file));
const source = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));

type Tag = { file: string; line: number; name: string; attributes: Record<string, string>; label: string };
function tagsOf(file: string, names: string[]): Tag[] {
  const parsed = ts.createSourceFile(file, source.get(file)!, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Tag[] = [];
  const visit = (node: ts.Node) => {
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (tag && names.includes(tag.tagName.getText())) {
      const attributes = Object.fromEntries(tag.attributes.properties.flatMap((entry) => (entry.name ? [[entry.name.getText(), ts.isJsxAttribute(entry) ? entry.initializer?.getText() ?? "true" : ""]] : [])));
      const label = ts.isJsxElement(node) ? node.children.map((child) => child.getText()).join(" ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : "";
      found.push({ file, line: parsed.getLineAndCharacterOfPosition(tag.getStart()).line + 1, name: tag.tagName.getText(), attributes, label });
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

function resolve(from: string, name: string) {
  const base = name.startsWith("@/") ? `src/${name.slice(2)}` : name.startsWith(".") ? path.posix.join(path.posix.dirname(from), name) : null;
  return base ? [base, `${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`].find((file) => source.has(file)) : undefined;
}
const imports = new Map(files.map((file) => [file, [...source.get(file)!.matchAll(/(?:from|import\()\s*"([^"]+)"/g)].flatMap((match) => resolve(file, match[1]) ?? [])]));
/** Everything that shows one of these files, directly or through others. */
function shownBy(start: string[]) {
  const all = new Set(start);
  for (let before = -1; before !== all.size;) {
    before = all.size;
    for (const file of files) if (imports.get(file)!.some((used) => all.has(used))) all.add(file);
  }
  return [...all].filter((file) => file.endsWith(".tsx"));
}

const withDate = files.filter((file) => file.endsWith(".tsx") && tagsOf(file, ["Input", "input"]).some(({ attributes }) => /["']date["']/.test(attributes.type ?? "")));
const isMain = ({ name, attributes }: Tag) => name === "Button" && !attributes.asChild && (!attributes.variant || /primary|danger/.test(attributes.variant) || Boolean(attributes.permission));
const submits = ({ attributes }: Tag) => /submit/.test(attributes.type ?? "");

test("every date field is the shared one", () => {
  assert.ok(withDate.length > 40, `${withDate.length} files with a date field`);
  assert.deepEqual(files.filter((file) => file.endsWith(".tsx")).flatMap((file) => tagsOf(file, ["input"])).filter(({ attributes }) => /["']date["']/.test(attributes.type ?? "")), []);
});

test("in every form and window that can hold a date field, each button that saves is one the guard knows", () => {
  // They save nothing a date stands beside. A question of its own window, an email signature, the last step of the email settings, a window that opens.
  const KNOWN = new Set(["tax-settings-form.tsx: No", "signature-editor-card.tsx: Remove signature", "email-settings-client.tsx: Save without testing",
    // Fills in the form, switches a currency on or off, books a statement line by a rule: no typed date goes with these.
    "settlement-allocation-form.tsx: Pay the balance due and leave the rest unused", "currency-settings-form.tsx: {currency.is_active ? Disable : Enable }", "statement-line-actions.tsx: Apply rule: {matchedRule.name}",
    // In a list's row menu; the day stands in the window that deletes an entry.
    "manual-journal-actions-menu.tsx: Post",
    // Under the typed dates of a filter: it shows another period.
    "list-toolbar.tsx: Apply"]);
  const saves = ({ attributes, label }: Tag) => /\b(handleSubmit|save\w*|submit\w*)\b/i.test(attributes.onClick ?? attributes.onSelect ?? "") || /^(Save|Post|Submit|Pay|Record|Register|Update|Create|Apply|Settle|Approve)\b/.test(label);
  const missed = shownBy(withDate).flatMap((file) => tagsOf(file, ["Button", "button", "DropdownMenuItem"]))
    .filter((tag) => !tag.attributes.asChild && !isMain(tag) && !submits(tag) && saves(tag))
    .filter((tag) => !KNOWN.has(`${path.basename(tag.file)}: ${tag.label}`));
  assert.deepEqual(missed.map((tag) => `${tag.file}:${tag.line} ${tag.label}`), []);
});

test("every form and window with a date field has such a button, or is a filter", () => {
  const FILTERS = ["list-toolbar.tsx", "overview-controls.tsx"];
  // The shared ones hold a button of that kind themselves.
  const SHARED = { DocumentSaveButton: "src/components/document-form-footer.tsx", SaveBar: "src/components/ui/save-bar.tsx" };
  for (const file of Object.values(SHARED)) assert.ok(tagsOf(file, ["Button"]).some((tag) => isMain(tag) || submits(tag)), file);
  const without = withDate.filter((file) => !FILTERS.includes(path.basename(file)) && !shownBy([file]).some((place) => tagsOf(place, ["Button", "button", ...Object.keys(SHARED)]).some((tag) => tag.name in SHARED || isMain(tag) || submits(tag))));
  assert.deepEqual(without, []);
});

test("Button marks what saves", () => {
  const marked = (props: object) => renderToStaticMarkup(createElement(Button, props as never, "x")).includes("data-saves");
  assert.deepEqual([{}, { variant: "danger" }, { variant: "secondary" }, { variant: "ghost" }].map(marked), [true, true, false, false]);
});

/** A page with one date field and one button, as far as the guard looks at them. */
function page({ wrong, inDialog = false, dateElsewhere = false, button = {} }: { wrong: boolean; inDialog?: boolean; dateElsewhere?: boolean; button?: object }) {
  const log: string[] = [];
  const date = { validity: { customError: wrong }, focus: () => log.push("focus") };
  const ownerDocument = { activeElement: null as object | null, querySelectorAll: () => [date] };
  const dialog = { querySelectorAll: () => (dateElsewhere ? [] : [date]) };
  const element: Record<string, unknown> = { type: "button", form: null, dataset: {}, ownerDocument, ...button };
  element.closest = (what: string) => (what === "button" ? element : inDialog ? dialog : null);
  const send = (type = "click") => {
    log.length = 0;
    holdSave({ type, target: element, preventDefault: () => log.push("prevented"), stopImmediatePropagation: () => log.push("stopped") } as never);
    return log.join(" ");
  };
  return { send, date, ownerDocument, log, element };
}

test("a wrong date holds the save and takes the focus; Cancel and other windows go on", () => {
  const HELD = "prevented stopped focus";
  const saves = { dataset: { saves: "" } }, submit = { type: "submit", form: {} };
  assert.equal(page({ wrong: true, button: saves }).send(), HELD);
  assert.equal(page({ wrong: true, button: submit }).send(), HELD);
  assert.equal(page({ wrong: true }).send("submit"), HELD, "Enter in a field");
  assert.equal(page({ wrong: true, inDialog: true, button: saves }).send(), HELD);
  assert.equal(page({ wrong: true, inDialog: true, dateElsewhere: true, button: saves }).send(), "", "the page's date doesn't hold a window's button");
  assert.equal(page({ wrong: true }).send(), "", "Cancel, Close, Add line");
  assert.equal(page({ wrong: true, button: { type: "submit" } }).send(), "", "a button in no form");
  assert.equal(page({ wrong: false, button: saves }).send(), "");
  assert.equal(savingElement({ type: "click", target: { closest: () => null } } as never), null);
});

test("what still stands unread in the field is read first (Safari keeps the focus there)", () => {
  const form = page({ wrong: false, button: { dataset: { saves: "" } } });
  form.ownerDocument.activeElement = { dataset: { date: "" }, blur: () => { form.date.validity.customError = true; } };
  assert.equal(form.send(), "prevented stopped focus");
});
