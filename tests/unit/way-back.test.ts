import assert from "node:assert/strict";
import test from "node:test";
import { detourHref, herePath, insidePath, savedHref, wayBackOf, withParams } from "../../src/lib/way-back";
import { keptTextKey, putBack } from "../../src/lib/kept-text";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

test("only a path inside the same business is a way back", () => {
  for (const path of ["/sales/invoices/a1", "/sales/invoices/a1?tab=einvoice", "/customers?q=Al%20Noor&page=2", "/settings/einvoicing", "/sales/quotes?q=http%3A%2F%2Fevil.example"]) {
    assert.equal(insidePath(path), path.replace("%20", "%20"), path);
  }
  for (const path of [
    "", null, undefined, "/", "sales/invoices", "https://evil.example", "//evil.example", "/\\evil.example", "\\\\evil.example", "javascript:alert(1)",
    "/../../b/other/overview", "/sales/../../../evil", "/%2e%2e/%2e%2e/evil", "/%252e%252e/evil", "/..%2f..%2fevil", "/%2f%2fevil.example", "/%252f%252fevil.example", "/%5cevil.example", "/%255cevil.example",
    "/sales\n/invoices", "/sales%0ainvoices", "/%", `/${"a".repeat(3_000)}`,
  ]) assert.equal(insidePath(path), null, String(path));
});

test("saving and Cancel lead back for one kind of link, only Cancel for the other", () => {
  assert.deepEqual(wayBackOf(query({ returnTo: "/sales/invoices/a1" }), BUSINESS), { href: `/b/${BUSINESS}/sales/invoices/a1`, afterSave: true });
  assert.deepEqual(wayBackOf(query({ cancelTo: "/sales/quotes/q1" }), BUSINESS), { href: `/b/${BUSINESS}/sales/quotes/q1`, afterSave: false });
  assert.equal(wayBackOf(query({ returnTo: "//evil.example" }), BUSINESS), null);
  assert.equal(wayBackOf("", BUSINESS), null);

  const saved = { path: `/b/${BUSINESS}/customers/c1`, notice: "Changes saved" };
  assert.equal(savedHref("", BUSINESS, saved), `/b/${BUSINESS}/customers/c1?notice=Changes+saved`);
  assert.equal(savedHref(query({ cancelTo: "/sales/quotes/q1" }), BUSINESS, saved), `/b/${BUSINESS}/customers/c1?notice=Changes+saved`);
  assert.equal(savedHref(query({ returnTo: "https://evil.example" }), BUSINESS, saved), `/b/${BUSINESS}/customers/c1?notice=Changes+saved`);
  assert.equal(savedHref(query({ returnTo: "/sales/invoices/a1?tab=einvoice" }), BUSINESS, saved), `/b/${BUSINESS}/sales/invoices/a1?tab=einvoice&notice=Changes+saved`);
});

test("a new record is named on the page one comes back to, and chosen by the form it was made for", () => {
  const made = { path: `/b/${BUSINESS}/customers/c1`, notice: "Customer created", created: "customer:c1" };
  const toForm = new URL(savedHref(query({ returnTo: "/sales/invoices/new?resume=1" }), BUSINESS, made), "http://x").searchParams;
  assert.deepEqual([toForm.get("made"), toForm.get("see"), toForm.get("resume")], ["customer:c1", "/customers/c1", "1"]);
  assert.equal(new URL(savedHref(query({ returnTo: "/customers?q=a" }), BUSINESS, made), "http://x").searchParams.get("made"), null);
});

test("a link carries the page it stands on, without what belonged to the visit", () => {
  const here = `/b/${BUSINESS}/sales/invoices`;
  assert.equal(herePath(here, "q=pump&notice=Draft+saved&see=%2Fx&fresh=1&made=customer%3A1"), "/sales/invoices?q=pump");
  const edit = detourHref(`${here}/a1/edit?section=einvoicing`, "save", here, "q=pump&page=3");
  assert.equal(new URL(edit, "http://x").searchParams.get("returnTo"), "/sales/invoices?q=pump&page=3");
  assert.equal(new URL(edit, "http://x").searchParams.get("section"), "einvoicing");
  assert.equal(new URL(detourHref("/b/x/customers/new", "resume", `${here}/new`, ""), "http://x").searchParams.get("returnTo"), "/sales/invoices/new?resume=1");
  // A record's page hands on what it was opened with, and adds nothing of its own.
  assert.equal(detourHref("/b/x/customers/c1/edit", "pass", "/b/x/customers/c1", ""), "/b/x/customers/c1/edit");
  assert.equal(new URL(detourHref("/b/x/customers/c1/edit", "pass", "/b/x/customers/c1", query({ returnTo: "/sales/invoices/a1" })), "http://x").searchParams.get("returnTo"), "/sales/invoices/a1");
  assert.equal(detourHref("/b/x/customers/c1/edit", "pass", "/b/x/customers/c1", query({ returnTo: "//evil.example" })), "/b/x/customers/c1/edit");
  assert.equal(withParams("/a?b=1&c=what%3F", { b: null, d: "x y" }), "/a?c=what%3F&d=x+y");
});

test("each form keeps its own text, however it was reached", () => {
  const form = `/b/${BUSINESS}/sales/invoices/new`;
  assert.equal(keptTextKey(form, ""), keptTextKey(form, query({ returnTo: "/customers", resume: "1", made: "customer:1", notice: "x", fresh: "1" })));
  assert.notEqual(keptTextKey(form, ""), keptTextKey(form, "orderId=o1"));
  assert.notEqual(keptTextKey(form, "orderId=o1"), keptTextKey(form, "orderId=o2"));
  assert.notEqual(keptTextKey(form, "", "vat"), keptTextKey(form, "", "einvoicing"));
  assert.equal(keptTextKey(form, "orderId=o1&part=all"), keptTextKey(form, "part=all&orderId=o1"));
});

test("putting text back keeps what somebody else changed meanwhile", () => {
  const kept = { base: { version: "1", phone: "04", city: "Dubai", lines: [{ price: "1" }] }, typed: { version: "1", phone: "05", city: "Dubai", lines: [{ price: "1" }] } };
  assert.deepEqual(putBack(kept, { version: "2", phone: "04", city: "Sharjah", lines: [{ price: "9" }] }), { version: "2", phone: "05", city: "Sharjah", lines: [{ price: "9" }] });
  // Another currency takes the rate there is now, not the one there was; the business's own currency has none.
  const rate = (currencyCode: string, exchangeRateToBase: string, exchangeRateSource: string) => ({ currencyCode, exchangeRateToBase, exchangeRateSource });
  assert.deepEqual(putBack({ base: rate("AED", "1", "Base"), typed: rate("USD", "3.6", "Manual") }, rate("AED", "1", "Base")), rate("USD", "", ""));
  assert.deepEqual(putBack({ base: rate("USD", "3.6", "Manual"), typed: rate("AED", "1", "Base") }, rate("USD", "3.7", "CBUAE")), rate("AED", "1", "Base"));
  // An emptied field is a change too, and a field the form no longer knows of comes back only if it was changed.
  assert.deepEqual(putBack({ base: { phone: "04" }, typed: { phone: "" } }, { phone: "04" }), { phone: "" });
});
