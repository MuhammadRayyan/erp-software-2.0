"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Puck, createUsePuck, type Config, type Data, type Field, type Fields } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import { COLUMN_SLOTS, LAYOUT_BLOCKS, ROW_TYPES, columnWidths, layoutCss, type LayoutContext, type LayoutData } from "./layout-html";

/**
 * Blocks (beta) editor: Puck with the document blocks. Each block draws with
 * the same HTML function the PDF uses (layout-html.ts), from the sample
 * document passed in `context`.
 */

const yesNo = (label: string): Field => ({
  type: "radio",
  label,
  options: [
    { label: "Show", value: true },
    { label: "Hide", value: false },
  ],
});
const alignField: Field = {
  type: "radio",
  label: "Align",
  options: [
    { label: "Left", value: "left" },
    { label: "Centre", value: "center" },
    { label: "Right", value: "right" },
  ],
};
const sizeField = (label = "Size"): Field => ({
  type: "radio",
  label,
  options: [
    { label: "Small", value: "small" },
    { label: "Medium", value: "medium" },
    { label: "Large", value: "large" },
  ],
});
const labelStyleField: Field = {
  type: "radio",
  label: "Labels",
  options: [
    { label: "Label : value", value: "table" },
    { label: "Label above", value: "stacked" },
  ],
};
const colorField = (label: string): Field => ({
  type: "custom",
  label,
  render: ({ value, onChange, id }) => (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <input id={id} type="color" value={typeof value === "string" && value ? value : "#356fd0"} onChange={(event) => onChange(event.target.value)} style={{ width: 40, height: 28, padding: 0, border: "1px solid #d1d5db", borderRadius: 4 }} />
      <span style={{ fontSize: 12, color: "#6b7280" }}>{typeof value === "string" && value ? value : "Template colour"}</span>
      {value ? (
        <button type="button" onClick={() => onChange("")} style={{ fontSize: 12, color: "#2563eb" }}>
          Reset
        </button>
      ) : null}
    </div>
  ),
});
const bordersField: Field = {
  type: "radio",
  label: "Borders",
  options: [
    { label: "Grid", value: "grid" },
    { label: "Rows", value: "rows" },
    { label: "None", value: "none" },
  ],
};
const headingStyleField: Field = {
  type: "radio",
  label: "Heading",
  options: [
    { label: "Bar", value: "bar" },
    { label: "Underline", value: "underline" },
    { label: "Plain", value: "plain" },
    { label: "None", value: "none" },
  ],
};

/** Fields and starting values of each block (rendering is shared with the PDF). */
const BLOCK_FIELDS: Record<string, { label: string; fields: Fields; defaultProps: Record<string, unknown> }> = {
  Logo: { label: "Logo", fields: { size: sizeField(), align: alignField }, defaultProps: { size: "medium", align: "left" } },
  CompanyDetails: {
    label: "Our details",
    fields: { showName: yesNo("Name"), showAddress: yesNo("Address"), showContact: yesNo("Phone and email"), showTrn: yesNo("TRN"), align: alignField },
    defaultProps: { showName: true, showAddress: true, showContact: true, showTrn: true, align: "left" },
  },
  CompanyBox: {
    label: "Your details box",
    fields: {
      headingStyle: headingStyleField,
      color: colorField("Heading colour"),
      box: { type: "radio", label: "Box", options: [{ label: "Border", value: "border" }, { label: "None", value: "none" }] },
      labelStyle: labelStyleField,
    },
    defaultProps: { headingStyle: "bar", color: "", box: "border", labelStyle: "table" },
  },
  DocumentTitle: {
    label: "Title",
    fields: {
      text: { type: "text", label: "Title (empty: the document's own)" },
      size: sizeField(),
      align: alignField,
      color: { type: "radio", label: "Colour", options: [{ label: "Template colour", value: "accent" }, { label: "Black", value: "text" }] },
    },
    defaultProps: { text: "", size: "medium", align: "left", color: "accent" },
  },
  DocumentDetails: {
    label: "Number and dates",
    fields: {
      numberLabel: { type: "text", label: "Number label" },
      dateLabel: { type: "text", label: "Date label" },
      revisedLabel: { type: "text", label: "Revised label" },
      dueLabel: { type: "text", label: "Due / valid until label" },
      showSellerTrn: yesNo("Our TRN"),
      labelStyle: labelStyleField,
      align: alignField,
    },
    defaultProps: { numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "Due date", showSellerTrn: false, labelStyle: "table", align: "right" },
  },
  Party: {
    label: "Customer / supplier",
    fields: {
      title: { type: "text", label: "Heading (empty: Bill to, Supplier…)" },
      headingStyle: headingStyleField,
      color: colorField("Heading colour"),
      box: { type: "radio", label: "Box", options: [{ label: "Border", value: "border" }, { label: "None", value: "none" }] },
      labelStyle: labelStyleField,
      showAddress: yesNo("Address"),
      showEmail: yesNo("Email"),
      showPhone: yesNo("Phone"),
      showTrn: yesNo("TRN"),
    },
    defaultProps: { title: "", headingStyle: "bar", color: "", box: "border", labelStyle: "table", showAddress: true, showEmail: true, showPhone: true, showTrn: true },
  },
  Subject: {
    label: "Subject",
    fields: { style: { type: "radio", label: "Style", options: [{ label: "Grey bar", value: "bar" }, { label: "Plain", value: "plain" }] } },
    defaultProps: { style: "bar" },
  },
  CustomFields: { label: "Custom fields", fields: { labelStyle: labelStyleField }, defaultProps: { labelStyle: "table" } },
  LineItems: {
    label: "Line items",
    fields: {
      headerColor: colorField("Header colour"),
      headerTextColor: colorField("Header text"),
      borders: bordersField,
      numbered: yesNo("Numbered rows"),
      showUnit: yesNo("Unit column"),
      zebra: yesNo("Shaded alternate rows"),
    },
    defaultProps: { headerColor: "", headerTextColor: "#ffffff", borders: "grid", numbered: true, showUnit: true, zebra: false },
  },
  Totals: {
    label: "Totals",
    fields: {
      title: { type: "text", label: "Heading bar text (optional)" },
      subtotalLabel: { type: "text", label: "Subtotal label" },
      taxLabel: { type: "text", label: "VAT label" },
      totalLabel: { type: "text", label: "Total label" },
      width: { type: "radio", label: "Width", options: [{ label: "Half, right", value: "half" }, { label: "Full", value: "full" }] },
      showInWords: yesNo("Amount in words"),
      wordsStyle: { type: "radio", label: "Words band", options: [{ label: "Coloured", value: "bar" }, { label: "Light", value: "light" }] },
    },
    defaultProps: { title: "", subtotalLabel: "", taxLabel: "", totalLabel: "", width: "half", showInWords: true, wordsStyle: "bar" },
  },
  Sections: {
    label: "Document sections",
    fields: {
      placement: { type: "radio", label: "Sections placed", options: [{ label: "Above lines", value: "above" }, { label: "Below lines", value: "below" }] },
      headingStyle: headingStyleField,
      headerColor: colorField("Header colour"),
      headerTextColor: colorField("Header text"),
      borders: bordersField,
      zebra: yesNo("Shaded alternate rows"),
    },
    defaultProps: { placement: "above", headingStyle: "bar", headerColor: "", headerTextColor: "#ffffff", borders: "grid", zebra: false },
  },
  BankDetails: {
    label: "Bank details",
    fields: {
      title: { type: "text", label: "Heading" },
      headingStyle: { type: "radio", label: "Heading style", options: [{ label: "Bar", value: "bar" }, { label: "Underline", value: "underline" }, { label: "Plain", value: "plain" }] },
      color: colorField("Heading colour"),
      box: { type: "radio", label: "Border", options: [{ label: "Box", value: "border" }, { label: "None", value: "none" }] },
      labelStyle: labelStyleField,
    },
    defaultProps: { title: "", headingStyle: "underline", color: "", box: "none", labelStyle: "table" },
  },
  Terms: {
    label: "Terms and conditions",
    fields: {
      title: { type: "text", label: "Title above the terms" },
      headingStyle: { type: "radio", label: "Section headings", options: [{ label: "Bar", value: "bar" }, { label: "Plain", value: "plain" }] },
      headingColor: colorField("Bar colour"),
    },
    defaultProps: { title: "TERMS & CONDITIONS", headingStyle: "bar", headingColor: "#e5e7eb" },
  },
  Text: {
    label: "Text",
    fields: { text: { type: "textarea", label: "Text" }, bold: yesNo("Bold"), boxed: yesNo("Box around it"), align: alignField },
    defaultProps: { text: "Thank you for your business.", bold: false, boxed: false, align: "left" },
  },
  Signature: { label: "Signature", fields: { label: { type: "text", label: "Label" }, align: alignField }, defaultProps: { label: "", align: "right" } },
  Spacer: { label: "Space or line", fields: { size: sizeField("Space"), line: yesNo("Line") }, defaultProps: { size: "medium", line: false } },
};

function buildConfig(): Config {
  const components: Config["components"] = {};
  for (const [type, block] of Object.entries(BLOCK_FIELDS)) {
    const render = LAYOUT_BLOCKS[type];
    components[type] = {
      label: block.label,
      fields: block.fields,
      defaultProps: block.defaultProps,
      render: ({ puck, ...props }) => (
        <div className="l-block" dangerouslySetInnerHTML={{ __html: render(props as Record<string, unknown>, puck.metadata.layout as LayoutContext) }} />
      ),
    };
  }
  const rowConfig = (label: string): Config["components"][string] => ({
    label,
    fields: {
      columns: { type: "radio", label: "Columns", options: [{ label: "1", value: 1 }, { label: "2", value: 2 }, { label: "3", value: 3 }] },
      split: {
        type: "select",
        label: "Widths",
        options: [
          { label: "Equal", value: "equal" },
          { label: "Wide left (2 columns)", value: "wide-left" },
          { label: "Wide right (2 columns)", value: "wide-right" },
          { label: "Wide middle (3 columns)", value: "wide-middle" },
        ],
      },
      gap: { type: "radio", label: "Gap", options: [{ label: "None", value: "none" }, { label: "Medium", value: "medium" }, { label: "Large", value: "large" }] },
      verticalAlign: { type: "radio", label: "Line up", options: [{ label: "Top", value: "top" }, { label: "Middle", value: "center" }, { label: "Bottom", value: "bottom" }] },
      column1: { type: "slot", label: "Left", disallow: [...ROW_TYPES] },
      column2: { type: "slot", label: "Middle", disallow: [...ROW_TYPES] },
      column3: { type: "slot", label: "Right", disallow: [...ROW_TYPES] },
    },
    defaultProps: { columns: 2, split: "equal", gap: "medium", verticalAlign: "top", column1: [], column2: [], column3: [] },
    render: (props) => {
      const widths = columnWidths(props);
      const gap = props.gap === "none" ? 0 : props.gap === "large" ? 24 : 12;
      const align = props.verticalAlign === "center" ? "center" : props.verticalAlign === "bottom" ? "end" : "start";
      return (
        <div style={{ display: "grid", gridTemplateColumns: widths.map((w) => `minmax(0, ${w}fr)`).join(" "), columnGap: gap, alignItems: align, marginBottom: 4 }}>
          {widths.map((_, i) => {
            const Column = props[COLUMN_SLOTS[i]] as unknown as (p: { minEmptyHeight?: number }) => React.ReactNode;
            return <Column key={COLUMN_SLOTS[i]} minEmptyHeight={48} />;
          })}
        </div>
      );
    },
  });
  // Named rows show their name in the outline instead of "Columns".
  components.HeaderRow = rowConfig("Header row");
  components.DetailsRow = rowConfig("Customer row");
  components.FooterRow = rowConfig("Footer row");
  components.Columns = rowConfig("Columns");
  return {
    categories: {
      page: { title: "Rows", components: ["HeaderRow", "DetailsRow", "Columns", "FooterRow", "Spacer"] },
      header: { title: "Header", components: ["Logo", "CompanyDetails", "CompanyBox", "DocumentTitle", "DocumentDetails"] },
      parties: { title: "Customer and details", components: ["Party", "Subject", "CustomFields"] },
      body: { title: "Body", components: ["Sections", "LineItems", "Totals", "BankDetails", "Terms"] },
      other: { title: "Other", components: ["Text", "Signature"] },
    },
    root: {
      fields: {},
      render: ({ children, puck }: { children: React.ReactNode; puck: { metadata: Record<string, unknown> } }) => {
        const context = puck.metadata.layout as LayoutContext;
        const margin = (value: number | undefined) => Math.round(((value ?? 40) * 96) / 72);
        return (
          <div style={{ background: "#ffffff", minHeight: "100%" }}>
            <style>{layoutCss(context.settings)}</style>
            <div
              className="l-page"
              style={{
                minHeight: 1123,
                padding: `${margin(context.settings.marginTop)}px ${margin(context.settings.marginRight)}px ${margin(context.settings.marginBottom)}px ${margin(context.settings.marginLeft)}px`,
              }}
            >
              {children}
            </div>
          </div>
        );
      },
    },
    components,
  };
}

const usePuck = createUsePuck();

/**
 * Puck scrolls a selected block into view with scrollIntoView(), which also
 * scrolls every container around the canvas, so the whole settings page
 * jumped. Inside the canvas frame, scroll only the canvas panel instead.
 */
function CanvasFrame({ children, document: frameDocument }: { children: React.ReactNode; document?: Document }) {
  useEffect(() => {
    const win = frameDocument?.defaultView as (Window & typeof globalThis) | null | undefined;
    const frame = win?.frameElement as HTMLElement | null | undefined;
    if (!win || !frame) return;
    const original = win.Element.prototype.scrollIntoView;
    win.Element.prototype.scrollIntoView = function scrollWithinCanvas(this: Element) {
      let panel = frame.parentElement;
      while (panel && !(panel.scrollHeight > panel.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(panel).overflowY))) panel = panel.parentElement;
      if (!panel || panel === document.documentElement || panel === document.body) return;
      const frameRect = frame.getBoundingClientRect();
      const scale = frame.offsetHeight ? frameRect.height / frame.offsetHeight : 1;
      const top = frameRect.top + this.getBoundingClientRect().top * scale - panel.getBoundingClientRect().top;
      panel.scrollBy({ top: top - 48, behavior: "smooth" });
    };
    return () => {
      win.Element.prototype.scrollIntoView = original;
    };
  }, [frameDocument]);
  return <>{children}</>;
}

/**
 * A block in the list: drag it onto the page, or click it to add it after
 * the selected block (or at the end of the page).
 */
function DrawerItem({ children, name }: { children: React.ReactNode; name: string }) {
  const dispatch = usePuck((s) => s.dispatch);
  const selector = usePuck((s) => s.appState.ui.itemSelector);
  const rootCount = usePuck((s) => s.appState.data.content.length);
  const down = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      onPointerDown={(event) => {
        down.current = { x: event.clientX, y: event.clientY };
      }}
      onClick={(event) => {
        const start = down.current;
        // A drag ends with a click too; only a click that did not move adds a block.
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
        const zone = selector?.zone ?? "root:default-zone";
        const index = selector ? selector.index + 1 : rootCount;
        dispatch({ type: "insert", componentType: name, destinationIndex: index, destinationZone: zone });
        dispatch({ type: "setUi", ui: { itemSelector: { index, zone } } });
      }}
    >
      {children}
    </div>
  );
}

export default function LayoutEditor({
  value,
  context,
  actions,
  onChange,
}: {
  value: LayoutData;
  /** The sample document the blocks draw, with the template's current look. */
  context: LayoutContext;
  /** Shown in the editor's bar (the template's Save button), so it is reachable in full screen. */
  actions?: React.ReactNode;
  onChange: (layout: LayoutData) => void;
}) {
  const config = useMemo(() => buildConfig(), []);
  const metadata = useMemo(() => ({ layout: context }), [context]);
  const [fullScreen, setFullScreen] = useState(false);
  return (
    <div
      className={fullScreen ? "fixed inset-0 z-50 flex flex-col bg-surface" : "flex flex-col overflow-hidden rounded-xl border border-border"}
      style={fullScreen ? undefined : { height: "82vh" }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-sm">
        <span className="font-medium text-foreground">Page layout</span>
        <div className="flex items-center gap-2">
        {actions}
        <button
          type="button"
          onClick={() => setFullScreen((on) => !on)}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground hover:bg-surface-muted hover:text-foreground"
        >
          {fullScreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          {fullScreen ? "Exit full screen" : "Full screen"}
        </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <Puck
          config={config}
          data={value as unknown as Data}
          metadata={metadata}
          onChange={(data) => onChange(data as unknown as LayoutData)}
          viewports={[{ width: 794, height: "auto", label: "A4" }]}
          overrides={{ header: () => <></>, drawerItem: DrawerItem, iframe: CanvasFrame }}
          height="100%"
        />
      </div>
    </div>
  );
}
