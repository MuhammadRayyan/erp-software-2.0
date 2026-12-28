import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

// The browser objects have to be there before React is loaded.
const window = new Window({ url: "http://localhost/" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Node", "NodeFilter", "MutationObserver", "ResizeObserver", "CustomEvent", "Event", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "DocumentFragment", "DOMRect"]) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : (window as never as Record<string, unknown>)[key] });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Combobox } = await import("../../src/components/ui/combobox");

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const host = document.body.appendChild(document.createElement("div"));

async function open(options: { value: string; label: string }[]) {
  const created: string[] = [];
  const chosen: string[] = [];
  const root = createRoot(host);
  await act(async () => root.render(createElement(Combobox, {
    id: "department", options, value: "", onValueChange: (value: string) => chosen.push(value), allowClear: true, clearLabel: "None",
    createAction: { label: "New department", requiresQuery: true, onTrigger: (query: string) => created.push(query) },
  })));
  const field = document.getElementById("department") as HTMLButtonElement;
  await act(async () => field.click());
  await settle();
  const type = async (text: string) => {
    const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
  };
  const enter = async () => {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await settle();
  };
  return { created, chosen, field, type, enter, close: () => act(async () => root.unmount()) };
}

const few = [{ value: "s", label: "Sales" }, { value: "a", label: "Accounts" }];
const many = Array.from({ length: 60 }, (_, index) => ({ value: `d${index}`, label: `Department ${index}` }));

for (const [name, options, known] of [["short list", few, "Sales"], ["long list", many, null]] as const) {
  test(`${name}: Enter adds what is typed when nothing matches, and the field has the focus again`, async () => {
    const box = await open([...options]);
    await box.enter();
    assert.deepEqual(box.created, [], "nothing typed, nothing created");
    await box.close();

    const typed = await open([...options]);
    await typed.type(" Workshop ");
    await typed.enter();
    assert.deepEqual(typed.created, ["Workshop"]);
    assert.deepEqual(typed.chosen, []);
    assert.equal(document.activeElement, typed.field);
    assert.equal(typed.field.getAttribute("aria-expanded"), "false");
    await typed.close();

    if (!known) return;
    const match = await open([...options]);
    await match.type(known);
    await match.enter();
    assert.deepEqual([match.created, match.chosen], [[], ["s"]], "a match is chosen, not created again");
    await match.close();
  });
}

test("a long list with a match is never added to", async () => {
  const box = await open(many);
  await box.type("Department 1");
  await box.enter();
  assert.deepEqual(box.created, []);
  await box.close();
});

test("the button does it once and gives the focus back", async () => {
  const box = await open(few);
  await box.type("Workshop");
  const button = [...document.querySelectorAll("button")].find((entry) => entry.textContent?.includes("New department"))!;
  await act(async () => { button.focus(); button.click(); });
  await settle();
  assert.deepEqual(box.created, ["Workshop"]);
  assert.equal(document.activeElement, box.field);
  await box.close();
});
