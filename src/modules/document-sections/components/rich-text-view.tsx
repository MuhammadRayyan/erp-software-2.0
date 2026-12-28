import * as React from "react";
import { NUMBER_STYLE_CSS, isList, type RichBlock, type RichDoc, type RichInline } from "../rich-text";

/** Formatted text as it is read, without the editor (a line item's description while it is not being edited). */
export function RichTextView({ doc }: { doc: RichDoc }) {
  return <Blocks blocks={doc.content.filter((block): block is RichBlock => block.type !== "table")} />;
}

function Blocks({ blocks }: { blocks: RichBlock[] }) {
  return blocks.map((block, index) => {
    if (!isList(block)) return <p key={index} data-indent={block.attrs?.indent}><Inline content={block.content} /></p>;
    const items = block.content.map((item, at) => <li key={at}><Blocks blocks={item.content} /></li>);
    return block.type === "orderedList"
      ? <ol key={index} start={block.attrs?.start} style={{ listStyleType: NUMBER_STYLE_CSS[block.attrs?.type ?? "1"] }}>{items}</ol>
      : <ul key={index} data-bullet-style={block.attrs?.bulletStyle}>{items}</ul>;
  });
}

function Inline({ content }: { content?: RichInline[] }) {
  if (!content?.length) return <br />;
  return content.map((node, index) => {
    if (node.type === "hardBreak") return <br key={index} />;
    return (
      <React.Fragment key={index}>
        {(node.marks ?? []).reduceRight<React.ReactNode>((text, mark) => {
          if (mark.type === "bold") return <strong>{text}</strong>;
          if (mark.type === "italic") return <em>{text}</em>;
          if (mark.type === "underline") return <u>{text}</u>;
          if (mark.type === "strike") return <s>{text}</s>;
          if (mark.type === "accent") return <span data-accent={mark.attrs?.color ?? ""}>{text}</span>;
          if (mark.type === "highlight") return <mark data-fill={mark.attrs?.color ?? "yellow"}>{text}</mark>;
          return text;
        }, node.text)}
      </React.Fragment>
    );
  });
}
