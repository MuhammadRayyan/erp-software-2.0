import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Print fields (print-fields.ts): the registry's invariants, reading and
// writing fields on the page, new-field versioning, "auto" alignment in
// zones, and every render path printing a document's own choices alike.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-print-fields-")),
  BETTER_AUTH_SECRET: "print-fields-test-secret",
  NODE_ENV: "test",
});

const F = await import("../../src/modules/document-templates/print-fields");
const parts = await import("../../src/modules/document-templates/layout/parts");
const view = await import("../../src/modules/document-templates/layout/parts-view");
const { BLOCK_SPECS, PART_FIELDS } = await import("../../src/modules/document-templates/layout/part-fields");
const { LAYOUT_BLOCKS, renderBlockHtml, renderLayoutDocument, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const { defaultSettings, templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
const { FIELD_KEY_PATTERN, applyOverrides, parseFieldOverrides, pruneFieldChoices } = await import("../../src/modules/document-templates/field-overrides");
const { TYPE_LABELS } = await import("../../src/modules/document-templates/template-labels");
const { pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { goldenContext, goldenDocuments } = await import("./fixtures/pdf-zone-golden-data");

type Item = { type: string; props: Record<string, unknown> };
type Page = Item[];
type Settings = import("../../src/modules/document-templates/template-settings").TemplateSettings;

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const layoutSettings = (content: unknown[], extra: Partial<Settings> = {}): Settings =>
  ({ ...defaultSettings, templateType: "layout", fieldsVersion: F.PRINT_FIELDS_VERSION, ...extra, layout: { root: { props: { model: parts.PAGE_MODEL } }, content } }) as Settings;
const preset = (key: string) => layoutSettings(parts.presetPage(key).content);
const contentOf = (settings: Settings) => parseLayout(settings.layout).content as Page;
const all = (settings: Settings) => parts.allBlocks(contentOf(settings) as never) as Item[];
const ofType = (settings: Settings, type: string) => all(settings).filter((item) => item.type === type);

/** A sales invoice with every optional value filled, so each switch has something to show or hide. */
const [invoiceDoc] = goldenDocuments();
const richData = {
  ...invoiceDoc.data,
  revisedDate: "21 Aug 2026",
  supplyEmirate: "Dubai",
  deliveryNotes: "DEL-0001",
  references: [{ label: "PO", value: "PO-77" }, { label: "Our order no.", value: "SO-9", own: true }],
  extraTotals: [{ label: "Received", value: "10.00", paid: true }],
  companyWebsite: "golden.example",
  customerPhone: "+971 50 000 0000",
  lines: [{ description: "Fit-out", note: "Phase one", customFields: [{ name: "Colour", value: "Teal" }], quantity: "2", unit: "pcs", baseAmount: "AED 1.00", unitPrice: "100.00", discount: "5%", tax: "VAT 5%", amount: "190.00", project: "Tower" }],
};
const richContext = (look: Partial<Settings> = {}) => goldenContext("sales-invoice", richData as never, { signatureImageUrl: PNG, ...look });
/** The HTML a template prints for the rich invoice. */
const printed = (settings: Settings, data: unknown = richData, type = "sales-invoice") =>
  renderLayoutDocument(parts.expandPage(parseLayout(parts.normalizeTemplateSettings(settings).layout)), { data: data as never, variant: resolveDocumentVariant(type, settings, data as never), settings });
/** How many times a value prints (placeholders for empty blocks, never printed, left out). */
const count = (html: string, value: string) => withoutPlaceholders(html).split(value).length - 1;
const withoutPlaceholders = (html: string) => html.replace(/<div class="l-empty"[^>]*>[^<]*<\/div>/g, "");
const headers = (html: string) => [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);

// ---------------------------------------------------------------- registry invariants

test("registry: unique stable keys, known groups and types, retired keys never reused, versions in range", () => {
  const keys = F.PRINT_FIELDS.map((field) => field.key);
  assert.equal(new Set(keys).size, keys.length, "unique keys");
  for (const field of F.PRINT_FIELDS) {
    assert.match(field.key, FIELD_KEY_PATTERN, `${field.key}: a key documents can store`);
    assert.ok(!F.RETIRED_PRINT_FIELD_KEYS.includes(field.key), `${field.key} was retired`);
    assert.ok(Object.hasOwn(F.PRINT_GROUP_LABELS, field.group), `${field.key}: group`);
    assert.ok(field.since >= 1 && field.since <= F.PRINT_FIELDS_VERSION, `${field.key}: since`);
    assert.ok(field.targets.length > 0, `${field.key}: targets`);
    for (const type of [...(field.types ?? []), ...(field.offByDefault ?? []), ...Object.keys(field.typeLabels ?? {})]) assert.ok(Object.hasOwn(TYPE_LABELS, type), `${field.key}: ${type}`);
    assert.ok(field.label.trim() && field.label[0] === field.label[0].toUpperCase(), `${field.key}: sentence-case label`);
    if (field.panel && field.panel !== "page") assert.ok(parts.isPartType(field.panel), `${field.key}: panel`);
  }
  assert.equal(new Set(F.PRINT_FIELDS.map((field) => field.label)).size, keys.length, "labels name one field each");
  // Every v1 field leaves older templates as their page is; the place of supply (v2) is on there too (the owner asked for it).
  assert.deepEqual(F.fieldsAddedSince(0).map((field) => [field.key, field.since, field.existing]), [["details.supply-emirate", 2, true]]);
  assert.deepEqual(F.fieldsAddedSince(1).map((field) => field.key), ["details.supply-emirate"]);
  assert.deepEqual(F.fieldsAddedSince(2), []);
});

test("registry: every target names a block, prop, part or zone that exists, and every prop switch changes what prints", async () => {
  const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
  for (const field of F.PRINT_FIELDS) {
    // A statement's own fields change a statement's table, a payslip's what follows its net pay.
    const own = field.types?.every((type) => type.endsWith("-statement")) ? "customer-statement" : field.types?.every((type) => type === "payslip") ? "payslip" : null;
    const context = () => (own ? { ...richContext(), data: getSampleData(own, "Golden", null as never) } : richContext());
    for (const target of field.targets) {
      if (target.kind === "prop") {
        for (const block of target.blocks) {
          const type = block === "Signature:customer" ? "Signature" : block;
          assert.ok(Object.hasOwn(LAYOUT_BLOCKS, type), `${field.key}: ${block} draws`);
          assert.ok(Object.hasOwn(BLOCK_SPECS[type].defaults, target.prop), `${field.key}: ${block}.${target.prop} is a block option (BLOCK_SPECS)`);
          const on = renderBlockHtml({ type, props: { ...BLOCK_SPECS[type].defaults, [target.prop]: true } } as never, context());
          const off = renderBlockHtml({ type, props: { ...BLOCK_SPECS[type].defaults, [target.prop]: false } } as never, context());
          assert.notEqual(on, off, `${field.key}: ${block}.${target.prop} changes the block`);
          // The part standing for the block carries the switch too (its own props print as the block's).
          const part = (Object.entries(F.PART_BLOCK).find(([, stands]) => stands === type) ?? [])[0];
          if (part) {
            assert.ok(Object.hasOwn(parts.PART_DEFAULTS[part as "LinesPart"], target.prop), `${field.key}: ${part}.${target.prop}`);
            const expanded: Item = parts.expandItem({ type: part, props: { id: "p", [target.prop]: false } } as never, [] as never)[0];
            assert.equal(expanded.props[target.prop], false, `${field.key}: ${part} passes ${target.prop} to its block`);
          }
        }
      } else if (target.kind === "block") {
        assert.ok(Object.hasOwn(LAYOUT_BLOCKS, target.block), `${field.key}: ${target.block}`);
        if (target.home) assert.ok((parts.PART_SLOTS[target.home.part as "HeaderPart"] as readonly string[]).includes(target.home.zone), `${field.key}: home zone`);
      } else if (target.kind === "part") {
        assert.ok(parts.isPartType(target.part), `${field.key}: ${target.part}`);
      }
    }
  }
});

test("registry: the starting design shows each field's default; part panels list only registry fields (no hand-written show ticks left)", () => {
  const states = F.fieldStates(preset(parts.DEFAULT_PRESET_KEY), null);
  for (const field of F.PRINT_FIELDS) {
    assert.ok(states[field.key].available, `${field.key}: the starting design has it`);
    assert.equal(states[field.key].on, field.default, `${field.key}: default`);
  }
  const printProps = new Map<string, Set<string>>();
  for (const field of F.PRINT_FIELDS) for (const target of field.targets) if (target.kind === "prop") for (const block of target.blocks) printProps.set(block, new Set([...(printProps.get(block) ?? []), target.prop]));
  for (const [part, specs] of Object.entries(PART_FIELDS)) {
    for (const spec of specs) {
      if (spec.kind === "print") assert.ok(F.PRINT_FIELDS.some((field) => field.panel === part && field.group === spec.group), `${part}: ${spec.group} lists fields`);
      if (spec.kind !== "switch") continue;
      const blocks = "block" in spec && spec.block ? [spec.block].flat() : [F.PART_BLOCK[part as "LinesPart"] ?? ""];
      for (const block of blocks) assert.ok(!printProps.get(block)?.has(spec.key), `${part}: ${spec.key} is a print field, listed from the registry`);
    }
  }
});

// ---------------------------------------------------------------- reading and writing fields

test("apply: hiding the customer TRN changes every customer block; showing it sets the first one, so it prints once", () => {
  // A second customer box in a plain row (Advanced).
  const base = preset("modern");
  const extra = { type: "Columns", props: { id: "row", columns: 2, column1: [{ type: "Party", props: { id: "p2", showTrn: true } }], column2: [] } };
  const settings = layoutSettings([...contentOf(base), extra]);
  assert.equal(ofType(settings, "Party").length, 2);
  const off = F.applyFieldChoices(settings, { "party.trn": false });
  assert.deepEqual(ofType(off, "Party").map((item) => item.props.showTrn), [false, false]);
  assert.equal(F.fieldStates(off, "sales-invoice")["party.trn"].on, false);
  assert.ok(!printed(off).includes(richData.customerTrn ?? "never"), "no customer TRN prints");
  const on = F.applyFieldChoices(off, { "party.trn": true });
  assert.deepEqual(ofType(on, "Party").map((item) => item.props.showTrn), [true, false]);
  assert.equal(count(printed(on), String(richData.customerTrn)), 1);
  // Not a field of a purchase order (its customer TRN never prints there).
  assert.equal(F.fieldStates(settings, "purchase-order")["party.trn"], undefined);
});

test("apply: your TRN is one field over three places; off clears all, on sets the first that prints", () => {
  const twoBoxes = preset("two-boxes");
  assert.equal(ofType(twoBoxes, "CompanyBox").length, 1);
  assert.equal(F.applyFieldChoices(twoBoxes, {}), twoBoxes, "no choices: the same settings");
  const off = F.applyFieldChoices(twoBoxes, { "company.trn": false });
  assert.deepEqual([...ofType(off, "CompanyDetails"), ...ofType(off, "CompanyBox")].map((item) => item.props.showTrn), [false, false]);
  assert.deepEqual(ofType(off, "DocumentDetails").map((item) => item.props.showSellerTrn), [false]);
  assert.ok(!printed(off).includes(`TRN</td><td class="l-colon">:</td><td>${richData.sellerTrn}`) && !printed(off).includes(`TRN: ${richData.sellerTrn}`));
  const on = F.applyFieldChoices(off, { "company.trn": true });
  assert.deepEqual([...ofType(on, "CompanyDetails"), ...ofType(on, "CompanyBox")].map((item) => item.props.showTrn), [false, true], "your details box, where Two boxes prints your details");
  assert.equal(count(printed(on), String(richData.sellerTrn)), 1);
  assert.deepEqual(ofType(on, "DocumentDetails").map((item) => item.props.showSellerTrn), [false], "the second place stays as it was");
  // Your details hidden and no box: the TRN goes next to the number instead.
  const modern = view.moveElement(contentOf(preset("modern")) as never, "company", "none");
  const onlyNumber = F.applyFieldChoices(F.applyFieldChoices(layoutSettings(modern), { "company.trn": false }), { "company.trn": true });
  assert.deepEqual(ofType(onlyNumber, "DocumentDetails").map((item) => item.props.showSellerTrn), [true]);
});

test("apply: a project column prints only when a line has a project", () => {
  const settings = F.applyFieldChoices(preset("modern"), { "lines.project": true });
  assert.equal(F.fieldStates(settings, "sales-invoice")["lines.project"].on, true);
  assert.ok(headers(printed(settings)).includes("Project"));
  const noProjects = { ...richData, lines: richData.lines.map((line) => ({ ...line, project: undefined })) };
  assert.ok(!headers(printed(settings, noProjects)).includes("Project"));
});

test("apply: a lump-sum quote hides quantity, unit price and amount; totals still print, in the table too", () => {
  const lump = { "lines.quantity": false, "lines.unit-price": false, "lines.amount": false };
  for (const key of ["modern", "totals-in-table"]) {
    const settings = F.applyFieldChoices(preset(key), lump);
    const html = printed(settings);
    const th = headers(html);
    assert.ok(!th.includes("Qty") && !th.includes("Unit price") && !th.some((label) => label.startsWith("Amount")), `${key}: ${th.join(",")}`);
    assert.ok(th.includes("Description"));
    assert.ok(html.includes(String(richData.total)), `${key}: the total prints`);
    assert.ok(!html.includes(">190.00<"), `${key}: no line amount`);
  }
  // Only the description left, totals in the table: each label sits beside its value.
  const bare = F.applyFieldChoices(preset("totals-in-table"), { ...lump, "lines.number": false, "lines.unit": false, "lines.discount": false, "lines.vat": false });
  const html = printed(bare);
  assert.deepEqual(headers(html), ["Description"]);
  assert.match(html, /<tfoot><tr class=""><td style="text-align:right"><span style="font-weight:600">Total before VAT<\/span>&nbsp;&nbsp;/);
  // Line notes and line custom fields.
  const quiet = printed(F.applyFieldChoices(preset("modern"), { "lines.notes": false, "lines.custom-fields": false }));
  assert.ok(!quiet.includes("Phase one") && !quiet.includes("Colour: Teal"));
  assert.ok(printed(preset("modern")).includes("Phase one"));
});

test("apply: blocks and parts are hidden in place, shown again, or added to their home zone", () => {
  const modern = preset("modern");
  const noLogo = F.applyFieldChoices(modern, { "header.logo": false });
  assert.equal(ofType(noLogo, "Logo")[0].props.hidden, true);
  assert.equal(F.fieldStates(noLogo, null)["header.logo"].on, false);
  assert.equal(ofType(F.applyFieldChoices(noLogo, { "header.logo": true }), "Logo")[0].props.hidden, undefined);
  // Removed altogether: added to the header's left, first, with an id from the header's.
  const removed = layoutSettings(contentOf(modern).map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, left: (item.props.left as Page).filter((child) => child.type !== "Logo") } } : item)));
  assert.equal(F.fieldStates(removed, null)["header.logo"].available, true, "the header is its home");
  const added = F.applyFieldChoices(removed, { "header.logo": true });
  const header = contentOf(added).find((item) => item.type === "HeaderPart")!;
  assert.equal((header.props.left as Page)[0].type, "Logo");
  assert.ok(String((header.props.left as Page)[0].props.id).startsWith(String(header.props.id)));
  assert.equal((header.props.left as Page)[0].props.align, "auto");
  // Bank details: hidden on the starting designs, shown by the field; removed: nowhere to show them.
  assert.equal(F.fieldStates(modern, "sales-invoice")["body.bank"].on, false);
  const bank = F.applyFieldChoices(modern, { "body.bank": true });
  assert.equal(contentOf(bank).find((item) => item.type === "BankPart")!.props.hidden, undefined);
  const noBank = layoutSettings(contentOf(modern).filter((item) => item.type !== "BankPart"));
  assert.equal(F.fieldStates(noBank, "sales-invoice")["body.bank"].available, false);
  assert.deepEqual(contentOf(F.applyFieldChoices(noBank, { "body.bank": true })), contentOf(noBank));
  // Sections above and below are two fields.
  const below = F.applyFieldChoices(modern, { "body.sections-below": false });
  assert.deepEqual(contentOf(below).filter((item) => item.type === "SectionsPart").map((item) => [item.props.placement, item.props.hidden === true]), [["above", false], ["below", true]]);
  // Custom fields: hidden and shown beside the customer; missing ones are added there.
  const noFields = F.applyFieldChoices(modern, { "party.custom-fields": false });
  assert.equal(ofType(noFields, "CustomFields")[0].props.hidden, true);
  const stripped = layoutSettings(contentOf(modern).map((item) => (item.type === "PartiesPart" ? { ...item, props: { ...item.props, right: [] } } : item)));
  assert.equal(ofType(F.applyFieldChoices(stripped, { "party.custom-fields": true }), "CustomFields").length, 1);
  // A setting.
  assert.equal(F.applyFieldChoices(modern, { "page.numbers": true }).showPageNumbers, true);
  // A block inside a hidden part does not print, so the field reads off; your signature only (not the customer's).
  const hiddenFooter = layoutSettings(contentOf(modern).map((item) => (item.type === "FooterPart" ? { ...item, props: { ...item.props, hidden: true } } : item)));
  assert.equal(F.fieldStates(hiddenFooter, null)["footer.signature"].on, false);
  const twoSignatures = layoutSettings(view.applyFooterArrangement(contentOf(modern) as never, "two-signatures") as never);
  const signatureImages = (settings: Settings) => ofType(settings, "Signature").map((item) => [item.props.party ?? "own", item.props.showImage]);
  assert.deepEqual(signatureImages(twoSignatures), [["customer", false], ["own", true]]);
  assert.deepEqual(signatureImages(F.applyFieldChoices(twoSignatures, { "footer.signature-image": false })), [["customer", false], ["own", false]]);
  assert.deepEqual(signatureImages(F.applyFieldChoices(F.applyFieldChoices(twoSignatures, { "footer.signature-image": false }), { "footer.signature-image": true })), [["customer", false], ["own", true]], "the customer's line never gets your image");
  const noSignature = F.applyFieldChoices(twoSignatures, { "footer.signature": false });
  assert.deepEqual(ofType(noSignature, "Signature").map((item) => [item.props.party ?? "own", item.props.hidden === true]), [["customer", false], ["own", true]], "only your signature");
});

test("apply never throws: unknown keys, bad values, bad choice objects and custom HTML leave the template as it is", () => {
  const modern = preset("modern");
  for (const choices of [null, undefined, "x", 5, [], [true], { nope: false }, { "party.trn": "yes" }, { "party.trn": null }, { "party.trn": 1 }, { "party.trn": [] }, { constructor: false, __proto__: { "party.trn": false } }]) {
    assert.equal(F.applyFieldChoices(modern, choices), modern, JSON.stringify(choices) ?? String(choices));
  }
  const html = { ...defaultSettings, templateType: "custom-html", customHtml: "<p>{{invoiceNumber}}</p>" } as Settings;
  assert.equal(F.applyFieldChoices(html, { "party.trn": false }), html);
  assert.deepEqual(F.fieldStates(html, null), {});
  assert.equal(applyOverrides(html, { v: 1, fields: { "party.trn": false }, base: null }), html);
  // Stored JSON with bad values prints as the template.
  for (const json of ['{"v":1,"fields":{"party.trn":"yes","lines.discount":null,"lines.vat":1,"lines.unit":[]}}', "{", '{"v":1,"fields":{"party.trn":false', `{"v":1,"fields":{"party.trn":false},"pad":"${"x".repeat(30_000)}"}`]) {
    assert.equal(applyOverrides(modern, parseFieldOverrides(json)), modern, json.slice(0, 40));
  }
  // A hostile page never throws either.
  const hostile = { ...defaultSettings, templateType: "layout", layout: { root: { props: { model: parts.PAGE_MODEL } }, content: [null, 7, { type: "HeaderPart", props: { left: "x", right: [{ type: "Logo" }] } }, { type: "LinesPart" }, { type: "Columns", props: { column1: [{ type: "Party", props: null }] } }] } } as unknown as Settings;
  assert.doesNotThrow(() => F.fieldStates(hostile, null));
  for (const field of F.PRINT_FIELDS) for (const on of [true, false]) assert.doesNotThrow(() => F.applyFieldChoices(hostile, { [field.key]: on }), field.key);
});

test("prune keeps only differences the template can print, for the document type", () => {
  const modern = preset("modern");
  assert.deepEqual(
    pruneFieldChoices({ "party.trn": false, "party.email": true, "details.supply-date": false, "lines.nope": true, "body.bank": true, "page.numbers": false }, { settings: modern, documentType: "sales-quote" }),
    { "party.trn": false, "body.bank": true },
  );
  assert.deepEqual(pruneFieldChoices({ "details.supply-date": false }, { settings: modern, documentType: "sales-invoice" }), { "details.supply-date": false });
  assert.deepEqual(pruneFieldChoices({ "party.trn": false }, { settings: modern, documentType: "purchase-order" }), {});
});

// ---------------------------------------------------------------- versioning

test("versioning: a field added later is off on templates saved before it and on for new ones; reading twice changes nothing", () => {
  const later: import("../../src/modules/document-templates/print-fields").PrintField = {
    key: "test.website-later",
    label: "Website (later)",
    group: "header",
    default: true,
    since: F.PRINT_FIELDS_VERSION + 1,
    existing: false,
    targets: [{ kind: "prop", blocks: ["CompanyDetails"], prop: "showWebsite" }],
  };
  const registry = [...F.PRINT_FIELDS, later];
  const next = F.PRINT_FIELDS_VERSION + 1;
  const withWebsite = F.applyFieldChoices(preset("modern"), { "company.website": true });
  assert.ok(printed(withWebsite).includes("· golden.example"));
  // Saved at the current version, before the field: it takes its value for existing templates (off).
  const older = F.applyFieldVersion(withWebsite, registry, next);
  assert.deepEqual(ofType(older, "CompanyDetails").map((item) => item.props.showWebsite), [false]);
  assert.ok(!printed(older).includes("· golden.example"));
  // Saved at the new version (a new template): as it is.
  assert.equal(F.applyFieldVersion({ ...withWebsite, fieldsVersion: next }, registry, next).layout, withWebsite.layout);
  assert.deepEqual(F.fieldsAddedSince(F.PRINT_FIELDS_VERSION, registry).map((field) => field.key), ["test.website-later"]);

  // The real registry: a template saved before fieldsVersion existed (0) prints as it did, and is stamped once read.
  const unstamped = { ...withWebsite } as Settings;
  delete unstamped.fieldsVersion;
  const read = parts.normalizeTemplateSettings(unstamped);
  assert.equal(read.fieldsVersion, F.PRINT_FIELDS_VERSION);
  assert.deepEqual(read.layout, unstamped.layout);
  assert.equal(parts.normalizeTemplateSettings(read), read, "reading again changes nothing");
  // The schema keeps the version, so the PDF path (schema, then normalise) does not re-apply anything over a document's choices.
  const chosen = F.applyFieldChoices(read, { "party.trn": false });
  const roundTrip = parts.normalizeTemplateSettings(templateSettingsSchema.parse(chosen));
  assert.deepEqual(roundTrip.layout, chosen.layout);
  assert.equal(templateSettingsSchema.safeParse({ ...defaultSettings, fieldsVersion: -1 }).success, false);
  assert.equal(templateSettingsSchema.safeParse({ ...defaultSettings, fieldsVersion: "1" }).success, false);
});

// ---------------------------------------------------------------- auto alignment in zones

/** A zone page as it was saved before "auto": every block's alignment written out (model 2). */
function asModel2(content: Page): Page {
  return content.map((item) => {
    if (!parts.isZonePart(item.type)) return item;
    const type = item.type as "HeaderPart";
    const props = { ...item.props };
    for (const zone of parts.PART_SLOTS[type]) props[zone] = ((item.props[zone] as Page) ?? []).map((child) => (child.props.align === "auto" ? { ...child, props: { ...child.props, align: parts.zoneAlign(type, zone) } } : child));
    return { ...item, props };
  });
}

test("auto alignment: zone pages saved before it convert once, print the same, and keep explicit choices", () => {
  for (const key of parts.PAGE_PRESETS.map((entry) => entry.key)) {
    const current = contentOf(preset(key));
    const legacy = asModel2(current);
    assert.ok(!JSON.stringify(legacy).includes('"auto"'));
    const stored = { ...defaultSettings, templateType: "layout", layout: { root: { props: { model: 2 } }, content: legacy } } as Settings;
    const read = parts.normalizeTemplateSettings(stored);
    assert.equal(parts.pageModelOf(parseLayout(read.layout)), parts.PAGE_MODEL);
    assert.deepEqual(contentOf(read), current, `${key}: blocks aligned as their zone follow it`);
    for (const doc of goldenDocuments()) {
      const ctx = goldenContext(doc.type, doc.data);
      assert.equal(renderLayoutDocument(parts.expandPage(parseLayout(read.layout)), ctx), renderLayoutDocument(parts.expandPage({ content: legacy } as never), ctx), `${key} / ${doc.name}`);
    }
    assert.equal(parts.normalizeTemplateSettings(read), read, `${key}: converted once`);
  }
  // A logo set Right while in the left zone stays Right.
  const explicit = asModel2(contentOf(preset("modern"))).map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, left: (item.props.left as Page).map((child) => (child.type === "Logo" ? { ...child, props: { ...child.props, align: "right" } } : child)) } } : item));
  const read = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: { root: { props: { model: 2 } }, content: explicit } } as Settings);
  assert.equal(ofType(read, "Logo")[0].props.align, "right");
});

test("auto alignment: a logo dragged into the right zone prints right-aligned; an explicit Left still wins; outside zones it is left", () => {
  const ctx = richContext({ logoUrl: PNG });
  const moveLogo = (content: Page, align?: string) =>
    content.map((item) => {
      if (item.type !== "HeaderPart") return item;
      const logo = (item.props.left as Page).find((child) => child.type === "Logo")!;
      const moved = align ? { ...logo, props: { ...logo.props, align } } : logo;
      return { ...item, props: { ...item.props, left: (item.props.left as Page).filter((child) => child !== logo), right: [moved, ...(item.props.right as Page)] } };
    });
  const logoHtml = (content: Page) => {
    const header = content.find((item) => item.type === "HeaderPart")!;
    const html = parts.expandItem(header as never, content as never).map((block) => renderBlockHtml(block as never, ctx)).join("");
    return html.match(/<div style="text-align:([a-z]+)"><img/)?.[1];
  };
  const modern = contentOf(preset("modern"));
  assert.equal(logoHtml(modern), "left");
  assert.equal(logoHtml(moveLogo(modern)), "right", "auto follows the right zone");
  assert.equal(logoHtml(moveLogo(modern, "left")), "left", "an explicit Left wins");
  // Not in a zone: left (the canvas reads the zone's alignment from CSS variables).
  assert.match(renderBlockHtml({ type: "Logo", props: { align: "auto" } } as never, ctx), /text-align:var\(--l-align,left\)/);
  assert.match(renderBlockHtml({ type: "DocumentDetails", props: { align: "auto" } } as never, ctx), /justify-content:var\(--l-justify,flex-start\)/);
  // New blocks follow their zone.
  for (const type of ["Logo", "CompanyDetails", "DocumentTitle", "DocumentDetails", "Text", "Signature"]) assert.equal(BLOCK_SPECS[type].defaults.align, "auto", type);
  // Swapping the customer's side keeps number and dates on the far side.
  const classic = contentOf(preset("classic"));
  const swapped = view.setCustomerSide(classic as never, "right") as Page;
  const parties = swapped.find((item) => item.type === "PartiesPart")!;
  assert.equal((parties.props.left as Page).find((child) => child.type === "DocumentDetails")!.props.align, "auto");
  const html = renderLayoutDocument(parts.expandPage({ content: swapped } as never), ctx);
  assert.match(html, /justify-content:flex-start"><div><table class="l-kv"><tr class="l-keep"><td class="l-label">Number/);
});

// ---------------------------------------------------------------- every render path prints a document's choices

test("render paths agree: paper view, single PDF (and the email attachment, which uses it) and a batch of three where one has choices", async () => {
  const { seedDemoData } = await import("../../src/core/db/seed");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getBusinessForUser } = await import("../../src/core/businesses/business-service");
  const templates = await import("../../src/modules/document-templates/template-service");
  const { getDocumentViewData, buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
  const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
  const { generateDocumentPdfsInWorker } = await import("../../src/core/workers/jobs");
  const quotes = await import("../../src/modules/sales-quotes/quote-service");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { getBusinessTodayIso } = await import("../../src/core/format");
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const userId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, userId);
  const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
  const customerId = createCustomer(businessId, userId, { name: "Lump Sum LLC", isActive: true, trn: "100000000000003" } as never) as unknown as string;
  const quote = () => quotes.saveSalesQuote(businessId, userId, { customerId, date: getBusinessTodayIso(), lines: [{ description: "Villa fit-out", quantity: "3", unitPrice: "1234.5", discountType: "none", discountValue: "0", taxCodeId: vat5 }] } as never, "draft");
  const ids = [quote(), quote(), quote()];
  const lumpSum = ids[1];
  templates.setDocumentFieldOverrides(businessId, userId, "sales-quote", lumpSum, { "lines.quantity": false, "lines.unit-price": false, "lines.amount": false, "party.address": false });

  /** The HTML each path prints, built the way each path builds it. */
  const paths = (id: string) => {
    const { data } = buildDocumentTemplateData(businessId, userId, "Demo", "AED", "sales-quote", id);
    const html = (settings: Settings) => renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant("sales-quote", settings, data), settings });
    const stored = templates.getDocumentTemplateSettings(businessId, userId, "sales-quote", id);
    return {
      // template-registry.ts renderDocumentPdf (single PDF, email attachment).
      single: html(parts.normalizeTemplateSettings(templateSettingsSchema.parse({ ...defaultSettings, ...stored }))),
      // document-pdf.worker.ts (batch).
      batch: html(templateSettingsSchema.parse(stored)),
      // The document page's paper view.
      paper: html(getDocumentViewData(businessId, userId, "Demo", "AED", "sales-quote", id).settings),
    };
  };
  for (const id of ids) {
    const { single, batch, paper } = paths(id);
    assert.equal(batch, single, `${id}: batch = single`);
    assert.equal(paper, single, `${id}: paper = single`);
    const th = headers(single);
    if (id === lumpSum) assert.ok(!th.includes("Qty") && !th.includes("Unit price") && !th.some((label) => label.startsWith("Amount")), th.join(","));
    else assert.ok(th.includes("Qty") && th.includes("Unit price") && th.some((label) => label.startsWith("Amount")), th.join(","));
  }

  // The real PDFs: single and batch (in the worker), read back as text when pdftotext is installed.
  const { preloadHtmlPdfRenderer } = await import("../../src/modules/document-templates/html-templates/browser-pool");
  await preloadHtmlPdfRenderer();
  const access = getBusinessForUser(businessId, userId)!;
  const batch = [];
  for await (const item of generateDocumentPdfsInWorker({ businessId, userId, businessName: access.business.name, baseCurrency: access.business.currency, documentType: "sales-quote", documentIds: ids })) batch.push(item);
  assert.deepEqual(batch.map((item) => [item.documentId, item.ok]), ids.map((id) => [id, true]));
  const single = await generateDocumentPdf(businessId, userId, access.business.name, access.business.currency, "sales-quote", lumpSum);
  const pdftotext = ["/usr/bin/pdftotext", "/usr/local/bin/pdftotext"].find((candidate) => existsSync(candidate));
  if (!pdftotext) return;
  const text = (pdf: Buffer) => {
    const file = path.join(process.env.ERP_DATA_DIR!, `${Math.random().toString(36).slice(2)}.pdf`);
    writeFileSync(file, pdf);
    return execFileSync(pdftotext, ["-layout", file, "-"]).toString();
  };
  const pdfs = batch.map((item) => (item.ok ? text(item.pdf) : ""));
  for (const [index, id] of ids.entries()) {
    const lump = id === lumpSum;
    assert.equal(/Unit price/.test(pdfs[index]), !lump, `batch ${index}: unit price column`);
    assert.equal(/1,234\.50/.test(pdfs[index]), !lump, `batch ${index}: unit price value`);
  }
  assert.ok(!/Unit price/.test(text(single.pdf)) && /Description/.test(text(single.pdf)), "single PDF");
});

// ---------------------------------------------------------------- review round: counts of what prints

test("one value prints once: every starting design × every field over several places, off/on at template and document level", () => {
  const values: Record<string, string> = {
    "company.address": String(richData.companyAddress),
    "company.phone": String(richData.companyPhone),
    "company.email": String(richData.companyEmail),
    "company.trn": String(richData.sellerTrn),
    "party.address": String(richData.customerAddress),
    "party.email": String(richData.customerEmail),
    "party.phone": String(richData.customerPhone),
    "party.trn": String(richData.customerTrn),
  };
  // The website also sits inside the e-mail address: count it on its own.
  const websites = (html: string) => count(html, "golden.example") - count(html, "@golden.example");
  for (const key of parts.PAGE_PRESETS.map((entry) => entry.key)) {
    const base = preset(key);
    for (const [field, value] of [...Object.entries(values), ["company.website", ""]] as [string, string][]) {
      const times = (settings: Settings) => (field === "company.website" ? websites(printed(settings)) : count(printed(settings), value));
      const label = `${key} / ${field}`;
      const available = F.fieldStates(base, "sales-invoice")[field].available;
      assert.ok(times(base) <= 1, `${label}: the design prints it at most once (${times(base)})`);
      const off = F.applyFieldChoices(base, { [field]: false });
      assert.equal(times(off), 0, `${label}: off`);
      assert.equal(times(F.applyFieldChoices(off, { [field]: true })), available ? 1 : 0, `${label}: off then on`);
      assert.equal(times(F.applyFieldChoices(base, { [field]: true })), available ? 1 : 0, `${label}: on`);
      // A document's own choices, on its template as it is and on one with the field off.
      assert.equal(times(applyOverrides(base, { v: 1, fields: { [field]: true }, base: null })), available ? 1 : 0, `${label}: document on`);
      assert.equal(times(applyOverrides(off, { v: 1, fields: { [field]: true }, base: null })), available ? 1 : 0, `${label}: document on over a template with it off`);
      assert.equal(times(applyOverrides(base, { v: 1, fields: { [field]: false }, base: null })), 0, `${label}: document off`);
    }
  }
});

test("Fields list groups: hidden counts, changes, and which groups start open", () => {
  const fields = F.PRINT_FIELDS.filter((field) => F.fieldForType(field, "sales-invoice"));
  const off = new Set(["company.website", "party.email", "party.phone", "lines.project", "page.numbers"]);
  const changed = new Set(["party.email"]);
  const groups = F.fieldGroupSummaries(fields, (key) => !off.has(key), (key) => changed.has(key));
  assert.deepEqual(groups.map((entry) => entry.group), ["header", "details", "customer", "lines", "totals", "body", "footer", "page"]);
  const by = Object.fromEntries(groups.map((entry) => [entry.group, entry]));
  assert.deepEqual([by.header.hidden, by.customer.hidden, by.lines.hidden, by.page.hidden, by.totals.hidden], [1, 2, 1, 1, 0]);
  assert.equal(by.customer.changed, 1);
  // Open at first: the first group and the groups with a change; the rest are folded.
  assert.deepEqual(groups.filter((entry) => entry.open).map((entry) => entry.group), ["header", "customer"]);
  // Every field is in exactly one group, in registry order.
  assert.deepEqual(groups.flatMap((entry) => entry.fields.map((field) => field.key)), F.groupedFields(fields).flatMap((entry) => entry.fields.map((field) => field.key)));
  // No changes (the template's own list): only the first group is open; an empty list has no groups.
  assert.deepEqual(F.fieldGroupSummaries(fields, () => true).filter((entry) => entry.open).map((entry) => entry.group), ["header"]);
  assert.deepEqual(F.fieldGroupSummaries([], () => true), []);
  // A delivery note has no bank details, so its Body group does not count them.
  const delivery = F.fieldGroupSummaries(F.PRINT_FIELDS.filter((field) => F.fieldForType(field, "delivery-note")), () => false);
  assert.equal(delivery.find((entry) => entry.group === "body")!.fields.some((field) => field.key === "body.bank"), false);
});

test("bank details: offered and printed only on documents a customer pays from", async () => {
  const { typesThatPrint } = await import("../../src/modules/document-templates/document-capabilities");
  const field = F.printFieldByKey("body.bank")!;
  assert.deepEqual([...field.types!].sort(), [...typesThatPrint("bankAccount")].sort());
  assert.deepEqual([...field.types!].sort(), ["customer-statement", "sales-invoice", "sales-order", "sales-proforma", "sales-quote"]);
  // The template's Fields list for all documents lists it; a template for delivery notes only does not.
  assert.equal(F.fieldForTypes(field, null), true);
  assert.equal(F.fieldForTypes(field, ["delivery-note", "goods-receipt"]), false);
  assert.equal(F.fieldForTypes(field, ["delivery-note", "sales-invoice"]), true);
  const withBank = { ...F.applyFieldChoices(preset("modern"), { "body.bank": true }), paymentInstructions: "Quote the number." } as Settings;
  for (const type of ["sales-invoice", "sales-quote", "sales-order", "sales-proforma"]) assert.equal(F.fieldStates(withBank, type)["body.bank"]?.on, true, type);
  for (const type of ["sales-credit-note", "delivery-note", "purchase-invoice", "purchase-order", "debit-note", "goods-receipt"]) {
    assert.equal(F.fieldStates(withBank, type)["body.bank"], undefined, `${type}: not offered`);
    assert.deepEqual(pruneFieldChoices({ "body.bank": true }, { settings: withBank, documentType: type }), {}, `${type}: not stored`);
  }
  // Printed: the account and the note on an invoice; nothing at all (no empty block) on a credit note, even shown.
  const bank = { bankName: "Emirates NBD", accountName: "Golden", accountNumber: "1012", iban: "AE07 0331 2345 6789 0123 456", swiftBic: "EBILAEAD" };
  const page = parts.expandPage(parseLayout(withBank.layout));
  const printed = (type: string) => renderLayoutDocument(page, goldenContext(type, { ...richData, bank } as never, withBank));
  assert.match(printed("sales-invoice"), /AE07 0331/);
  assert.match(printed("sales-invoice"), /Quote the number\./);
  const credit = printed("sales-credit-note");
  assert.doesNotMatch(credit, /AE07 0331|Quote the number|Bank details/);
  const hidden = renderLayoutDocument(parts.expandPage(parseLayout(F.applyFieldChoices(withBank, { "body.bank": false }).layout)), goldenContext("sales-credit-note", { ...richData, bank } as never, withBank));
  assert.equal(credit, hidden, "shown or hidden, a credit note prints the same");
  // The editors draw a placeholder where it does not print (not in the paper view or the PDF).
  const block = { type: "BankDetails", props: { id: "b" } };
  assert.match(renderBlockHtml(block as never, goldenContext("delivery-note", richData as never, withBank)), /l-empty">Bank details \(not printed on this document\)/);
  assert.equal(renderBlockHtml(block as never, { ...goldenContext("delivery-note", richData as never, withBank), print: true }), "");
  // A document's own choice to show them cannot print them on a credit note.
  assert.equal(renderLayoutDocument(parts.expandPage(parseLayout(applyOverrides(preset("modern"), { v: 1, fields: { "body.bank": true }, base: null }).layout)), goldenContext("sales-credit-note", { ...richData, bank } as never, withBank)), hidden);
});

test("each field is offered exactly where it changes what prints, for every document type with templates", async () => {
  const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
  const { DOCUMENT_CAPABILITIES, canPrint } = await import("../../src/modules/document-templates/document-capabilities");
  const profile = { tradingName: "Golden Trading", legalName: "Golden Trading LLC", taxId: "100123456700003", addressLine1: "Office 4, Bay Square", city: "Dubai", country: "United Arab Emirates", email: "hello@golden.example", phone: "+971 4 000 0000", website: "golden.example" } as never;
  const bank = { bankName: "Emirates NBD", accountName: "Golden Trading LLC", accountNumber: "1012345678901", iban: "AE070331234567890123456", swiftBic: "EBILAEAD" };
  // Everything a template can print switched on, with every image and the payment note set.
  const everything = F.applyFieldChoices(
    preset("modern"),
    Object.fromEntries(F.PRINT_FIELDS.map((field) => [field.key, true])),
  );
  const look = { ...everything, logoUrl: PNG, signatureImageUrl: PNG, paymentInstructions: "Pay by bank transfer quoting the number." } as Settings;
  assert.ok(Object.keys(DOCUMENT_CAPABILITIES).length === Object.keys(TYPE_LABELS).length);
  for (const type of Object.keys(DOCUMENT_CAPABILITIES)) {
    const sample = getSampleData(type, "Golden", profile, "AED", canPrint(type, "bankAccount") ? bank : undefined);
    // What any document of the type can carry, plus what only some types print (the capability table, which the data, variant and bank details read).
    const data = {
      ...sample,
      customerPhone: "+971 50 000 0000",
      references: sample.references ?? [{ label: "Ref.", value: "R-1" }],
      lines: sample.lines.map((line, index) =>
        index === 0 ? { ...line, note: canPrint(type, "lineNotes") ? "Phase one" : undefined, customFields: canPrint(type, "lineDetails") ? [{ name: "Colour", value: "Teal" }] : undefined, baseAmount: canPrint(type, "supplyEmirate") ? "AED 1.00" : undefined } : line),
      notes: canPrint(type, "document") ? "Note" : undefined,
      contentSections: !canPrint(type, "content") ? undefined : [
        { id: "a", kind: "text", placement: "above", title: "Scope", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Above" }] }] }, showAsTable: false, numberRows: false, showOnPdf: true },
        { id: "b", kind: "text", placement: "below", title: "Exclusions", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Below" }] }] }, showAsTable: false, numberRows: false, showOnPdf: true },
      ],
      ...(canPrint(type, "supplyDate") ? { supplyDate: "20 Aug 2026" } : {}),
      ...(canPrint(type, "supplyEmirate") ? { supplyEmirate: "Dubai" } : {}),
      ...(canPrint(type, "deliveryNotes") ? { deliveryNotes: "DEL-0001" } : {}),
      ...(canPrint(type, "revisions") ? { revisedDate: "21 Aug 2026" } : {}),
      ...(canPrint(type, "foreign") ? { foreignDetail: "Rate: 1 USD = 3.6725 AED" } : {}),
      ...(canPrint(type, "reverseCharge") ? { reverseChargeNote: "Reverse charge applies" } : {}),
    };
    const html = (settings: Settings) =>
      withoutPlaceholders(renderLayoutDocument(parts.expandPage(parseLayout(settings.layout)), { data: data as never, variant: resolveDocumentVariant(type, settings, data as never), settings })).replaceAll('<div class="l-block"></div>', "");
    const all = html(look);
    for (const field of F.PRINT_FIELDS) {
      const changes = html(F.applyFieldChoices(look, { [field.key]: false })) !== all;
      assert.equal(F.fieldForType(field, type), changes, `${type} / ${field.key}: ${changes ? "prints but is not offered" : "offered but prints nothing"}`);
    }
  }
});

test("a block in a hidden part has nowhere to print: not offered, not stored as a choice, not changed", () => {
  const hide = (settings: Settings, type: string) => layoutSettings(contentOf(settings).map((item) => (item.type === type ? { ...item, props: { ...item.props, hidden: true } } : item)));
  const cases: [string, string][] = [["FooterPart", "footer.signature"], ["HeaderPart", "header.logo"], ["HeaderPart", "header.title"], ["PartiesPart", "party.custom-fields"]];
  for (const [part, key] of cases) {
    const settings = hide(preset("modern"), part);
    assert.equal(F.fieldStates(settings, "sales-invoice")[key].available, false, key);
    assert.deepEqual(contentOf(F.applyFieldChoices(settings, { [key]: true })), contentOf(settings), `${key}: nothing added or shown`);
    assert.deepEqual(pruneFieldChoices({ [key]: true }, { settings, documentType: "sales-invoice" }), {}, `${key}: not stored`);
  }
  // The same blocks in parts that print are offered.
  for (const [, key] of cases) assert.equal(F.fieldStates(preset("modern"), "sales-invoice")[key].available, true, key);
});

test("totals print once: a plain totals block beside the Totals part prints nothing (the first one prints)", () => {
  const ctx = richContext();
  const modern = contentOf(preset("modern"));
  const withPlain = [{ type: "Totals", props: { id: "plain-totals", width: "full" } }, ...modern];
  const html = renderLayoutDocument(parts.expandPage({ content: withPlain } as never), ctx);
  assert.equal(count(html, 'class="l-totals"'), 1);
  assert.equal(count(html, String(richData.totalInWords)), 1, "the amount in words too");
  assert.match(html, /class="l-totals" style="width:100%/, "the first one (the plain block) is the one printed");
  // Advanced draws the second one as not printed.
  const plan = parts.pagePlan(withPlain as never);
  const second = parts.expandItem(withPlain.find((item) => item.type === "TotalsPart") as never, withPlain as never)[0];
  assert.equal(parts.settleTotals(second as never, plan).props.hidden, true);
  assert.equal(parts.settleTotals(withPlain[0] as never, plan).props.hidden, undefined);
  // The plain one hidden: the part's prints.
  const hiddenPlain = [{ type: "Totals", props: { id: "plain-totals", hidden: true } }, ...modern];
  assert.equal(count(renderLayoutDocument(parts.expandPage({ content: hiddenPlain } as never), ctx), 'class="l-totals"'), 1);
});

test("Complete: every field each document type can print is on (from the registry), with the bank details, website, project column, page numbers and both signatures", () => {
  const complete = parts.presetByKey("complete");
  assert.equal(complete.key, "complete");
  const settings = { ...preset("complete"), ...complete.look } as Settings;
  const types = Object.keys(TYPE_LABELS);
  assert.equal(types.length, 18);
  for (const type of types) {
    const states = F.fieldStates(settings, type);
    for (const field of F.PRINT_FIELDS.filter((entry) => F.fieldForType(entry, type))) {
      assert.ok(states[field.key]?.available, `${type}: ${field.key} has somewhere to print`);
      assert.ok(states[field.key].on, `${type}: ${field.key} on`);
    }
  }
  assert.equal(settings.showPageNumbers, true);
  const page = contentOf(settings);
  assert.ok(!page.find((item) => item.type === "BankPart")!.props.hidden, "bank details shown");
  const signatures = all(settings).filter((item) => item.type === "Signature");
  assert.equal(signatures.filter((item) => !item.props.hidden).length, 2, "yours and the customer's");
  // It prints them: the website, the project column, the bank part's block.
  const html = printed(settings);
  assert.ok(html.includes("golden.example") && headers(html).includes("Project"));
  // The other designs are unchanged by it (still their defaults).
  assert.equal(F.fieldStates(preset("modern"), "sales-invoice")["company.website"].on, false);
});

// ---------------------------------------------------------------- fields with a default of their own on a document type

test("delivery notes and goods receipts leave out unit price, amount and totals until the template or the document turns them on", async () => {
  const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
  const AMOUNTS = ["lines.unit-price", "lines.amount", "totals.totals"];
  const on = (settings: Settings, type: string) => AMOUNTS.map((key) => F.fieldStates(settings, type)[key].on);
  // Every starting design, totals in the line table included: off on stock documents, untouched on others.
  for (const { key } of parts.PAGE_PRESETS) {
    for (const type of ["delivery-note", "goods-receipt"]) {
      const settings = F.applyTypeFields(preset(key), type);
      assert.deepEqual(on(settings, type), [false, false, false], `${key} / ${type}`);
      const html = printed(settings, getSampleData(type, "Golden", null as never), type);
      assert.ok(!html.includes("AED") && !headers(html).includes("Unit price") && !headers(html).includes("Amount"), `${key} / ${type}: no money anywhere`);
      assert.ok(headers(html).includes("Qty"), `${key} / ${type}: the quantity stays`);
    }
  }
  const base = preset("modern");
  assert.equal(F.applyTypeFields(base, "sales-invoice"), base, "a type without defaults of its own prints the template as it is");

  // Ticked in the template while previewing a delivery note: set for delivery notes alone.
  const ticked = F.setTemplateFields(base, "delivery-note", { "lines.amount": true, "lines.unit": false });
  assert.deepEqual(ticked.typeFields, { "delivery-note": { "lines.amount": true } });
  assert.equal(F.fieldStates(ticked, null)["lines.unit"].on, false, "a field without a default of its own is set on the page");
  assert.deepEqual(on(F.applyTypeFields(ticked, "delivery-note"), "delivery-note"), [false, true, false]);
  assert.deepEqual(on(F.applyTypeFields(ticked, "goods-receipt"), "goods-receipt"), [false, false, false]);
  assert.deepEqual(on(ticked, "sales-invoice"), [true, true, true]);
  assert.deepEqual(templateSettingsSchema.parse(JSON.parse(JSON.stringify(ticked))).typeFields, ticked.typeFields, "stored with the template");
  // Off again, and on where the template hides it everywhere else.
  assert.deepEqual(on(F.applyTypeFields(F.setTemplateFields(ticked, "delivery-note", { "lines.amount": false }), "delivery-note"), "delivery-note"), [false, false, false]);
  const lumpSum = F.setTemplateFields(F.applyFieldChoices(base, { "totals.totals": false, "lines.amount": false }), "delivery-note", { "totals.totals": true });
  assert.deepEqual(on(F.applyTypeFields(lumpSum, "delivery-note"), "delivery-note"), [false, false, true]);
  assert.equal(F.fieldStates(lumpSum, "sales-invoice")["totals.totals"].on, false);
  assert.equal(F.setTemplateFields(base, "sales-invoice", { "lines.amount": false }).typeFields, undefined);

  // A document's own choice wins over the type's default.
  const own = applyOverrides(F.applyTypeFields(base, "delivery-note"), { v: 1, fields: { "totals.totals": true }, base: null });
  assert.deepEqual(on(own, "delivery-note"), [false, false, true]);
  assert.deepEqual(pruneFieldChoices({ "totals.totals": true, "lines.amount": false }, { settings: F.applyTypeFields(base, "delivery-note"), documentType: "delivery-note" }), { "totals.totals": true });

  // The canvas shows or hides the totals part for the type; other parts and types on the page.
  assert.equal(F.typeFieldOfPart("TotalsPart", "delivery-note"), "totals.totals");
  assert.equal(F.typeFieldOfPart("TotalsPart", "sales-invoice"), null);
  assert.equal(F.typeFieldOfPart("NotesPart", "delivery-note"), null);
});

test("a statement has only its own fields, goes out unsigned and without aging, and always prints its table", async () => {
  const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
  const offered = (type: string) => F.PRINT_FIELDS.filter((field) => F.fieldForType(field, type)).map((field) => field.key);
  for (const type of ["customer-statement", "supplier-statement"]) {
    for (const key of ["details.number", "party.subject", "party.custom-fields", "lines.quantity", "lines.amount", "lines.number", "totals.totals", "body.notes", "body.terms", "body.sections-above"]) assert.ok(!offered(type).includes(key), `${type}: ${key} not offered`);
    for (const key of ["header.logo", "company.trn", "party.trn", "details.references", "statement.reference", "statement.aging", "footer.signature", "page.numbers"]) assert.ok(offered(type).includes(key), `${type}: ${key} offered`);
    for (const key of ["statement.reference", "statement.aging"]) assert.ok(!offered("sales-invoice").includes(key), `${key} is for statements`);
    const data = getSampleData(type, "Golden", null as never);
    for (const { key } of parts.PAGE_PRESETS) {
      const html = printed(F.applyTypeFields(preset(key), type), data, type);
      assert.ok(!html.includes("Authorized Signatory") && html.includes("Closing balance") && !html.includes("Aging"), `${key} / ${type}`);
      assert.equal(count(html, "Closing balance"), 1, `${key} / ${type}: printed once`);
    }
    const signed = F.setTemplateFields(preset("modern"), type, { "footer.signature": true });
    assert.ok(printed(F.applyTypeFields(signed, type), data, type).includes("Authorized Signatory"));
    // The aging prints once the template turns it on for this statement.
    const aged = F.setTemplateFields(preset("modern"), type, { "statement.aging": true });
    assert.ok(printed(F.applyTypeFields(aged, type), data, type).includes("Aging"));
    const plain = printed(F.applyFieldChoices(preset("modern"), { "statement.reference": false, "statement.aging": false }), data, type);
    assert.ok(!headers(plain).includes("Reference") && !plain.includes("Aging"));
    // A template that hides the lines and the totals (a lump-sum quote's), or titles its documents, still prints the statement.
    const hidden = layoutSettings(contentOf(preset("modern")).filter((item) => !["LinesPart", "TotalsPart"].includes(item.type)));
    assert.ok(printed(hidden, data, type).includes("Closing balance"));
  }
  const customer = printed(preset("modern"), getSampleData("customer-statement", "Golden", null as never), "customer-statement");
  assert.ok(customer.includes("STATEMENT OF ACCOUNT") && customer.includes("CUSTOMER") && customer.includes("Total due"));
});

test("field names follow the document: account, pay period, supplier and employee", () => {
  const label = (key: string, type: string) => F.fieldLabel(F.printFieldByKey(key)!, type);
  assert.deepEqual([label("details.due", "sales-receipt"), label("details.due", "payslip"), label("details.due", "sales-quote")], ["Account", "Pay period", "Due or valid until"]);
  assert.deepEqual([label("party.address", "supplier-payment"), label("party.address", "payslip"), label("party.address", "sales-receipt")], ["Supplier address", "Employee details", "Customer address"]);
  assert.deepEqual([F.groupLabel("customer", "payslip"), F.groupLabel("customer", "supplier-payment")], ["Employee", "Supplier"]);
  const offered = (type: string) => F.PRINT_FIELDS.filter((field) => F.fieldForType(field, type)).map((field) => field.key);
  for (const type of ["sales-receipt", "supplier-payment", "payslip"]) {
    for (const key of ["lines.quantity", "lines.unit-price", "lines.vat", "lines.discount", "party.trn", "party.subject", "body.bank", "body.terms"]) assert.ok(!offered(type).includes(key), `${type}: ${key} not offered`);
    for (const key of ["header.logo", "details.references", "totals.totals", "body.notes", "footer.signature"]) assert.ok(offered(type).includes(key), `${type}: ${key} offered`);
    // A payslip's earnings and deductions have a table of their own, and it says nothing about how to reach the employee.
    for (const key of ["lines.amount", "lines.number", "party.email", "party.phone"]) assert.equal(offered(type).includes(key), type !== "payslip", `${type}: ${key}`);
    for (const key of ["payslip.advances", "payslip.payments", "payslip.year-to-date"]) assert.equal(offered(type).includes(key), type === "payslip", `${type}: ${key}`);
  }
});
