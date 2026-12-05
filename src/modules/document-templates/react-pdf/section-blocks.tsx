import { Polygon, Rect, Svg, Text, View } from "@react-pdf/renderer";
import type { Style } from "@react-pdf/types";
import { RICH_TEXT_ACCENT, bulletStyleOf, type BulletStyle, type RichBlock, type RichDoc, type RichInline } from "@/modules/document-sections/rich-text";
import { NUMBER_COLUMN_WIDTH, TERMS_HEADING, TOTAL_LABEL, resolveColumnWidths, tableTotalRow, type ContentSection, type DocumentTermsSection, type TableSection, type TextSection } from "@/modules/document-sections/sections";
import { colors } from "./primitives";

/**
 * Quote sections on the PDF: custom tables, text blocks and terms &
 * conditions. Shared by all three built-in designs; colours follow the
 * design's accent colour.
 */


type Theme = { accent: string; body: number; small: number; bordered?: boolean };

function inlineStyle(node: RichInline): Style {
  if (node.type !== "text" || !node.marks) return {};
  const style: Style = {};
  for (const mark of node.marks) {
    if (mark.type === "bold") style.fontWeight = 700;
    if (mark.type === "underline") style.textDecoration = "underline";
    if (mark.type === "accent") style.color = RICH_TEXT_ACCENT;
  }
  return style;
}

/**
 * A bullet. The arrow (➢) and square (▪) are drawn, not typed, so they print
 * the same whatever font the design uses.
 */
function BulletMarker({ style, size }: { style: BulletStyle; size: number }) {
  const box = size * 0.62;
  const shape = (child: React.ReactNode) => (
    <View style={{ width: 10, height: size * 1.25, justifyContent: "center" }}>
      <Svg width={box} height={box} viewBox="0 0 10 10">{child}</Svg>
    </View>
  );
  // Word's ➢: an arrowhead with a notch, slightly shaded on its lower half.
  if (style === "arrow") return shape(<><Polygon points="0,0.5 10,5 0,9.5 3,5" fill="#1f2937" /><Polygon points="3,5 10,5 0,9.5" fill="#4b5563" /></>);
  if (style === "square") return shape(<Rect x="2" y="2" width="5.5" height="5.5" fill="#1f2937" />);
  return <Text style={{ fontSize: size, width: 10 }}>{style === "dash" ? "–" : "•"}</Text>;
}

function Blocks({ blocks, size }: { blocks: RichBlock[]; size: number }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === "paragraph") {
          return (
            <Text key={index} style={{ fontSize: size, marginBottom: 2, minHeight: size }}>
              {(block.content ?? []).map((node, n) => (
                <Text key={n} style={inlineStyle(node)}>
                  {node.type === "text" ? node.text : "\n"}
                </Text>
              ))}
            </Text>
          );
        }
        return (
          <View key={index} style={{ marginBottom: 2 }}>
            {block.content.map((item, n) => (
              <View key={n} style={{ flexDirection: "row" }}>
                {block.type === "orderedList"
                  ? <Text style={{ fontSize: size, width: 14 }}>{`${n + 1}.`}</Text>
                  : <BulletMarker style={bulletStyleOf(block)} size={size} />}
                <View style={{ flex: 1 }}>
                  <Blocks blocks={item.content} size={size} />
                </View>
              </View>
            ))}
          </View>
        );
      })}
    </>
  );
}

export function PdfRichText({ doc, size }: { doc: RichDoc | null; size: number }) {
  if (!doc) return null;
  return <Blocks blocks={doc.content} size={size} />;
}

function SectionTitle({ title, theme }: { title: string; theme: Theme }) {
  if (!title.trim()) return null;
  return (
    <Text
      style={{ fontSize: theme.body + 0.5, fontWeight: 700, color: theme.accent, borderBottomWidth: 1, borderBottomColor: theme.accent, paddingBottom: 2, marginBottom: 4 }}
      minPresenceAhead={30}
    >
      {title.trim()}
    </Text>
  );
}

const textAlign = (align: string) => (align === "right" ? "right" : align === "center" ? "center" : "left") as Style["textAlign"];

function PdfTable({ table, theme }: { table: TableSection; theme: Theme }) {
  const widths = resolveColumnWidths(table);
  const hasHeader = table.columns.some((column) => column.label.trim());
  const totals = table.totalRow ? tableTotalRow(table) : null;
  const border = theme.bordered ? colors.borderStrong : colors.border;
  const cell: Style = { paddingVertical: 3, paddingHorizontal: 4, fontSize: theme.small, borderRightWidth: 0.5, borderRightColor: border };
  const rowStyle: Style = { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: border };
  const numberCell = (content: string, extra?: Style) =>
    table.numberRows ? <Text style={[cell, { width: `${widths.numberColumn}%`, textAlign: "center", color: colors.muted }, extra ?? {}]}>{content}</Text> : null;
  return (
    <View style={{ borderTopWidth: 0.5, borderLeftWidth: 0.5, borderColor: border }}>
      {hasHeader ? (
        <View style={[rowStyle, { backgroundColor: colors.surfaceMuted }]} fixed={false} wrap={false}>
          {numberCell("#", { fontWeight: 700, color: colors.text })}
          {table.columns.map((column, index) => (
            <Text key={column.id} style={[cell, { width: `${widths.columns[index]}%`, fontWeight: 700, textAlign: textAlign(column.align) }]}>
              {column.label}
            </Text>
          ))}
        </View>
      ) : null}
      {table.rows.map((row, rowIndex) => (
        // A row taller than a page must be allowed to break.
        <View key={row.id} style={rowStyle} wrap={row.cells.join("").length > 600}>
          {numberCell(String(rowIndex + 1))}
          {table.columns.map((column, index) => (
            <Text key={column.id} style={[cell, { width: `${widths.columns[index]}%`, textAlign: textAlign(column.align) }]}>
              {row.cells[index] ?? ""}
            </Text>
          ))}
        </View>
      ))}
      {totals ? (
        <View style={[rowStyle, { backgroundColor: colors.surface }]} wrap={false}>
          {numberCell(totals.label === "number" ? TOTAL_LABEL : "", { fontWeight: 700, color: colors.text })}
          {table.columns.map((column, index) => (
            <Text key={column.id} style={[cell, { width: `${widths.columns[index]}%`, fontWeight: 700, textAlign: textAlign(column.align) }]}>
              {totals.label === index ? TOTAL_LABEL : totals.cells[index]}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A text block printed as a table: the title in the first row, the text in the second. */
function PdfTextTable({ section, theme }: { section: TextSection; theme: Theme }) {
  const border = theme.bordered ? colors.borderStrong : colors.border;
  const cell: Style = { paddingVertical: 3, paddingHorizontal: 4, borderRightWidth: 0.5, borderRightColor: border };
  const rowStyle: Style = { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: border };
  const numberWidth = `${NUMBER_COLUMN_WIDTH}%`;
  const textWidth = section.numberRows ? `${100 - NUMBER_COLUMN_WIDTH}%` : "100%";
  return (
    <View style={{ borderTopWidth: 0.5, borderLeftWidth: 0.5, borderColor: border }}>
      {section.title.trim() ? (
        <View style={[rowStyle, { backgroundColor: colors.surfaceMuted }]} wrap={false}>
          {section.numberRows ? <Text style={[cell, { width: numberWidth, fontSize: theme.small, fontWeight: 700, textAlign: "center" }]}>#</Text> : null}
          <Text style={[cell, { width: textWidth, fontSize: theme.small + 0.5, fontWeight: 700 }]}>{section.title.trim()}</Text>
        </View>
      ) : null}
      <View style={rowStyle}>
        {section.numberRows ? <Text style={[cell, { width: numberWidth, fontSize: theme.small, color: colors.muted, textAlign: "center" }]}>1</Text> : null}
        <View style={[cell, { width: textWidth }]}>
          <PdfRichText doc={section.body} size={theme.small} />
        </View>
      </View>
    </View>
  );
}

/** The custom sections on one side of the line items. */
export function PdfContentSections({ sections, placement, theme }: { sections?: ContentSection[]; placement: "above" | "below"; theme: Theme }) {
  const visible = (sections ?? []).filter((section) => section.placement === placement);
  if (!visible.length) return null;
  return (
    <View style={{ marginTop: placement === "below" ? 12 : 0, marginBottom: placement === "above" ? 6 : 0 }}>
      {visible.map((section) => (
        <View key={section.id} style={{ marginBottom: 10 }}>
          {section.kind === "text" && section.showAsTable ? (
            <PdfTextTable section={section} theme={theme} />
          ) : (
            <>
              <SectionTitle title={section.title} theme={theme} />
              {section.kind === "table" ? <PdfTable table={section} theme={theme} /> : <PdfRichText doc={section.body} size={theme.small} />}
            </>
          )}
        </View>
      ))}
    </View>
  );
}

/** Terms & conditions: one heading, then each section under its title. */
export function PdfTermsSections({ sections, theme }: { sections?: DocumentTermsSection[]; theme: Theme }) {
  if (!sections?.length) return null;
  return (
    <View style={{ marginTop: 14 }}>
      <Text style={{ fontSize: theme.body + 1, fontWeight: 700, textAlign: "center", marginBottom: 6 }} minPresenceAhead={40}>
        {TERMS_HEADING}
      </Text>
      {sections.map((section) => (
        <View key={section.id} style={{ marginBottom: 8 }}>
          {section.title.trim() ? (
            <Text
              style={{ fontSize: theme.small + 0.5, fontWeight: 700, backgroundColor: colors.surfaceMuted, borderBottomWidth: 0.5, borderBottomColor: colors.borderStrong, paddingVertical: 2, paddingHorizontal: 4, marginBottom: 3 }}
              minPresenceAhead={24}
            >
              {section.title.trim()}
            </Text>
          ) : null}
          <View style={{ paddingHorizontal: 4 }}>
            <PdfRichText doc={section.body} size={theme.small} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** The total in words, in a light band (the line-table header colour) under the totals. */
export function PdfTotalInWords({ text, size }: { text?: string; size: number }) {
  if (!text) return null;
  return (
    <View style={{ marginTop: 8, paddingVertical: 5, paddingHorizontal: 8, backgroundColor: colors.surfaceMuted }} wrap={false}>
      <Text style={{ fontSize: size, fontWeight: 700 }}>{text}</Text>
    </View>
  );
}
