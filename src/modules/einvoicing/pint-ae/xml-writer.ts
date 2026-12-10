/**
 * Minimal UBL serialiser shared by the PINT AE generators. It never emits an
 * empty element (PINT ibr-079) and never emits a character XML 1.0 forbids.
 */
export const UBL_NAMESPACES = {
  invoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  creditNote: "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
} as const;

/**
 * Characters XML 1.0 does not allow: C0 controls other than tab, LF and CR,
 * U+FFFE/U+FFFF, and unpaired UTF-16 surrogates (which would become U+FFFD or
 * break the UTF-8 encoding of the file).
 */
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function stripXmlIllegal(value: string) {
  return value.replace(XML_ILLEGAL, "");
}

export function escapeXml(value: string) {
  return stripXmlIllegal(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

type Attrs = Record<string, string | null | undefined>;

export class XmlWriter {
  private parts: string[] = [];
  private depth = 0;

  private indent() {
    return "  ".repeat(this.depth);
  }

  private attrs(attrs?: Attrs) {
    if (!attrs) return "";
    return Object.entries(attrs)
      .filter(([, value]) => value !== null && value !== undefined && stripXmlIllegal(String(value)).trim() !== "")
      .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
      .join("");
  }

  open(name: string, attrs?: Attrs) {
    this.parts.push(`${this.indent()}<${name}${this.attrs(attrs)}>`);
    this.depth += 1;
  }

  close(name: string) {
    this.depth -= 1;
    this.parts.push(`${this.indent()}</${name}>`);
  }

  /** A text element; skipped when the value is empty or only whitespace (ibr-079). */
  leaf(name: string, value: string | null | undefined, attrs?: Attrs) {
    if (value === null || value === undefined) return;
    const text = escapeXml(value);
    if (text.trim() === "") return;
    this.parts.push(`${this.indent()}<${name}${this.attrs(attrs)}>${text}</${name}>`);
  }

  /** An aggregate; dropped when its body wrote nothing (an empty aggregate is an empty element, ibr-079). */
  group(name: string, body: () => void, attrs?: Attrs) {
    const start = this.parts.length;
    this.open(name, attrs);
    body();
    if (this.parts.length === start + 1) {
      this.parts.pop();
      this.depth -= 1;
      return;
    }
    this.close(name);
  }

  toString() {
    return `<?xml version="1.0" encoding="UTF-8"?>\n${this.parts.join("\n")}\n`;
  }
}
