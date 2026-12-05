import React from "react";
import { RICH_TEXT_ACCENT, bulletStyleOf, type RichBlock, type RichDoc, type RichInline } from "@/modules/document-sections/rich-text";
import { NUMBER_COLUMN_WIDTH, TERMS_HEADING, TOTAL_LABEL, resolveColumnWidths, tableTotalRow, type ContentSection, type DocumentTermsSection, type TableSection, type TextSection } from "@/modules/document-sections/sections";

/** Quote sections on the on-screen document, matching the PDF (section-blocks.tsx). */

function Inline({ node }: { node: RichInline }) {
  if (node.type === "hardBreak") return <br />;
  const marks = new Set((node.marks ?? []).map((mark) => mark.type));
  return (
    <span style={marks.has("accent") ? { color: RICH_TEXT_ACCENT } : undefined} className={[marks.has("bold") ? "font-bold" : "", marks.has("underline") ? "underline" : "", ""].filter(Boolean).join(" ") || undefined}>
      {node.text}
    </span>
  );
}

function Blocks({ blocks }: { blocks: RichBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === "paragraph") {
          return (
            <p key={index} className="mb-0.5 min-h-[1em]">
              {(block.content ?? []).map((node, n) => (
                <Inline key={n} node={node} />
              ))}
            </p>
          );
        }
        const List = block.type === "orderedList" ? "ol" : "ul";
        const bulletStyle = block.type === "bulletList" ? bulletStyleOf(block) : "disc";
        return (
          <List key={index} data-bullet-style={bulletStyle === "disc" ? undefined : bulletStyle} className={`mb-0.5 pl-5 ${block.type === "orderedList" ? "list-decimal" : bulletStyle === "disc" ? "list-disc" : ""}`}>
            {block.content.map((item, n) => (
              <li key={n}>
                <Blocks blocks={item.content} />
              </li>
            ))}
          </List>
        );
      })}
    </>
  );
}

export function PaperRichText({ doc }: { doc: RichDoc | null }) {
  if (!doc) return null;
  return (
    <div className="leading-relaxed">
      <Blocks blocks={doc.content} />
    </div>
  );
}

function SectionTitle({ title, color }: { title: string; color: string }) {
  if (!title.trim()) return null;
  return (
    <p className="mb-1.5 border-b pb-0.5 text-[12px] font-bold" style={{ color, borderBottomColor: color }}>
      {title.trim()}
    </p>
  );
}

const alignClass = (align: string) => (align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left");

function PaperTable({ table }: { table: TableSection }) {
  const widths = resolveColumnWidths(table);
  const hasHeader = table.columns.some((column) => column.label.trim());
  const totals = table.totalRow ? tableTotalRow(table) : null;
  const cell = "border border-slate-200 px-2 py-1 align-top whitespace-pre-line";
  return (
    <table className="w-full table-fixed border-collapse text-[11px]">
      <colgroup>
        {table.numberRows ? <col style={{ width: `${widths.numberColumn}%` }} /> : null}
        {table.columns.map((column, index) => (
          <col key={column.id} style={{ width: `${widths.columns[index]}%` }} />
        ))}
      </colgroup>
      {hasHeader ? (
        <thead>
          <tr className="bg-slate-100">
            {table.numberRows ? <th className={`${cell} text-center font-bold`}>#</th> : null}
            {table.columns.map((column) => (
              <th key={column.id} className={`${cell} font-bold ${alignClass(column.align)}`}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
      ) : null}
      <tbody>
        {table.rows.map((row, rowIndex) => (
          <tr key={row.id}>
            {table.numberRows ? <td className={`${cell} text-center text-slate-500`}>{rowIndex + 1}</td> : null}
            {table.columns.map((column, index) => (
              <td key={column.id} className={`${cell} ${alignClass(column.align)}`}>
                {row.cells[index]}
              </td>
            ))}
          </tr>
        ))}
        {totals ? (
          <tr className="bg-slate-50 font-bold">
            {table.numberRows ? <td className={`${cell} text-center`}>{totals.label === "number" ? TOTAL_LABEL : ""}</td> : null}
            {table.columns.map((column, index) => (
              <td key={column.id} className={`${cell} ${alignClass(column.align)}`}>
                {totals.label === index ? TOTAL_LABEL : totals.cells[index]}
              </td>
            ))}
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}

function PaperTextTable({ section }: { section: TextSection }) {
  const cell = "border border-slate-200 px-2 py-1 align-top";
  return (
    <table className="w-full table-fixed border-collapse text-[11px]">
      <colgroup>
        {section.numberRows ? <col style={{ width: `${NUMBER_COLUMN_WIDTH}%` }} /> : null}
        <col />
      </colgroup>
      <tbody>
        {section.title.trim() ? (
          <tr className="bg-slate-100">
            {section.numberRows ? <th className={`${cell} text-center font-bold`}>#</th> : null}
            <th className={`${cell} text-left font-bold`}>{section.title.trim()}</th>
          </tr>
        ) : null}
        <tr>
          {section.numberRows ? <td className={`${cell} text-center text-slate-500`}>1</td> : null}
          <td className={cell}>
            <PaperRichText doc={section.body} />
          </td>
        </tr>
      </tbody>
    </table>
  );
}

export function PaperContentSections({ sections, placement, color }: { sections?: ContentSection[]; placement: "above" | "below"; color: string }) {
  const visible = (sections ?? []).filter((section) => section.placement === placement);
  if (!visible.length) return null;
  return (
    <div className={placement === "above" ? "mb-3 space-y-4" : "mt-4 space-y-4"}>
      {visible.map((section) => (
        <div key={section.id} className="text-xs text-slate-700" data-paper-section={section.title}>
          {section.kind === "text" && section.showAsTable ? (
            <PaperTextTable section={section} />
          ) : (
            <>
              <SectionTitle title={section.title} color={color} />
              {section.kind === "table" ? <PaperTable table={section} /> : <PaperRichText doc={section.body} />}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export function PaperTermsSections({ sections }: { sections?: DocumentTermsSection[] }) {
  if (!sections?.length) return null;
  return (
    <div className="mt-5 text-xs text-slate-700" data-paper-terms>
      <p className="mb-2 text-center text-[12px] font-bold tracking-wide text-slate-800">{TERMS_HEADING}</p>
      <div className="space-y-2.5">
        {sections.map((section) => (
          <div key={section.id}>
            {section.title.trim() ? (
              <p className="mb-1 border-b border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-800">{section.title.trim()}</p>
            ) : null}
            <div className="px-2">
              <PaperRichText doc={section.body} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
