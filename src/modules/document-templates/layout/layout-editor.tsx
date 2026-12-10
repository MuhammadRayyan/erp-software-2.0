"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Puck, type Config, type Data, type Field, type Fields } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import { COLUMN_SLOTS, LAYOUT_BLOCKS, columnWidths, layoutCss, type LayoutContext, type LayoutData } from "./layout-html";

/**
 * Layout (beta) editor: Puck with the document blocks. Each block draws with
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

/** A4 at 96 dpi. */
const PAGE_WIDTH = 794;

/** Draws the A4 page at its real width, scaled down to fit the canvas like a print preview. */
function FitPage({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setZoom(Math.min(1, (entry.contentRect.width - 8) / PAGE_WIDTH)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ background: "#e5e7eb", padding: 12, minHeight: "100%" }}>
      <div style={{ zoom }}>{children}</div>
    </div>
  );
}

/** Fields and starting values of each block (rendering is shared with the PDF). */
const BLOCK_FIELDS: Record<string, { label: string; fields: Fields; defaultProps: Record<string, unknown> }> = {
  Logo: { label: "Logo", fields: { size: sizeField(), align: alignField }, defaultProps: { size: "medium", align: "left" } },
  CompanyDetails: {
    label: "Our details",
    fields: { showName: yesNo("Name"), showAddress: yesNo("Address"), showContact: yesNo("Phone and email"), showTrn: yesNo("TRN"), align: alignField },
    defaultProps: { showName: true, showAddress: true, showContact: true, showTrn: true, align: "left" },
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
    fields: { text: { type: "textarea", label: "Text" }, bold: yesNo("Bold"), align: alignField },
    defaultProps: { text: "Thank you for your business.", bold: false, align: "left" },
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
  components.Columns = {
    label: "Columns",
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
      column1: { type: "slot", disallow: ["Columns"] },
      column2: { type: "slot", disallow: ["Columns"] },
      column3: { type: "slot", disallow: ["Columns"] },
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
  };
  return {
    categories: {
      page: { title: "Page", components: ["Columns", "Spacer"] },
      header: { title: "Header", components: ["Logo", "CompanyDetails", "DocumentTitle", "DocumentDetails"] },
      parties: { title: "Customer and details", components: ["Party", "Subject", "CustomFields"] },
      body: { title: "Body", components: ["Sections", "LineItems", "Totals", "Terms"] },
      other: { title: "Other", components: ["Text", "Signature"] },
    },
    root: {
      fields: {},
      render: ({ children, puck }: { children: React.ReactNode; puck: { metadata: Record<string, unknown> } }) => {
        const context = puck.metadata.layout as LayoutContext;
        const margin = (value: number | undefined) => Math.round(((value ?? 40) * 96) / 72);
        return (
          <FitPage>
            <style>{layoutCss(context.settings)}</style>
            <div
              className="l-page"
              style={{
                background: "#fff",
                width: PAGE_WIDTH,
                minHeight: 1123,
                margin: "0 auto",
                boxShadow: "0 1px 4px rgba(0,0,0,.15)",
                padding: `${margin(context.settings.marginTop)}px ${margin(context.settings.marginRight)}px ${margin(context.settings.marginBottom)}px ${margin(context.settings.marginLeft)}px`,
              }}
            >
              {children}
            </div>
          </FitPage>
        );
      },
    },
    components,
  };
}

export default function LayoutEditor({
  value,
  context,
  onChange,
}: {
  value: LayoutData;
  /** The sample document the blocks draw, with the template's current look. */
  context: LayoutContext;
  onChange: (layout: LayoutData) => void;
}) {
  const config = useMemo(() => buildConfig(), []);
  const metadata = useMemo(() => ({ layout: context }), [context]);
  return (
    <div className="overflow-hidden rounded-xl border border-border" style={{ height: "78vh" }}>
      <Puck
        config={config}
        data={value as unknown as Data}
        metadata={metadata}
        onChange={(data) => onChange(data as unknown as LayoutData)}
        iframe={{ enabled: false }}
        overrides={{ header: () => <></> }}
        height="100%"
      />
    </div>
  );
}
