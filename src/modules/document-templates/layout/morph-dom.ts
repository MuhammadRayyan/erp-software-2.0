// Morphing copies attributes as given: pass only HTML whose values are escaped (layout-html.ts output).
// Outside a sandboxed frame (the Simple canvas) event-handler attributes would run, as with innerHTML.
/**
 * Updates drawn HTML in place: only the nodes that differ are changed, so an
 * unchanged logo is not decoded again, fonts are not reloaded and nothing
 * blinks. The paper view, the starting-design pictures and the Simple canvas
 * draw through it (browser only).
 *
 * Nodes are matched by position, which suits a page whose blocks are mostly
 * the same from one change to the next; anything that does not match is
 * replaced. Elements marked `data-morph-keep` in the target (styles the
 * viewer adds itself) are left alone.
 */

const KEEP = "data-morph-keep";

const kept = (node: Node) => node.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute(KEEP);

function syncAttributes(target: Element, source: Element) {
  for (const { name } of [...target.attributes]) {
    if (!source.hasAttribute(name)) target.removeAttribute(name);
  }
  for (const { name, value } of [...source.attributes]) {
    if (target.getAttribute(name) !== value) target.setAttribute(name, value);
  }
}

/** Makes `target`'s children the same as `source`'s, changing as little as it can. */
export function morphChildren(target: Node, source: Node) {
  const doc = target.ownerDocument ?? (target as Document);
  const current = [...target.childNodes].filter((node) => !kept(node));
  const wanted = [...source.childNodes];
  wanted.forEach((next, index) => {
    const node = current[index];
    if (!node) {
      const anchor = [...target.childNodes].find(kept) ?? null;
      target.insertBefore(doc.importNode(next, true), anchor);
      return;
    }
    if (node.isEqualNode(next)) return;
    if (node.nodeType === Node.ELEMENT_NODE && next.nodeType === Node.ELEMENT_NODE && node.nodeName === next.nodeName) {
      syncAttributes(node as Element, next as Element);
      morphChildren(node, next);
      return;
    }
    if (node.nodeType === next.nodeType && (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.COMMENT_NODE)) {
      node.nodeValue = next.nodeValue;
      return;
    }
    target.replaceChild(doc.importNode(next, true), node);
  });
  for (const extra of current.slice(wanted.length)) target.removeChild(extra);
}

/** Makes an element's content the given HTML, changing as little as it can. */
export function morphInnerHtml(element: Element, html: string) {
  const template = element.ownerDocument.createElement("template");
  template.innerHTML = html;
  morphChildren(element, template.content);
}

/** Makes a whole document (head, body and the body's attributes) the given HTML document. */
export function morphDocument(doc: Document, html: string) {
  const next = new DOMParser().parseFromString(html, "text/html");
  morphChildren(doc.head, next.head);
  syncAttributes(doc.body, next.body);
  morphChildren(doc.body, next.body);
}

/** The attribute that keeps an element a viewer added to a drawn document. */
export const MORPH_KEEP_ATTRIBUTE = KEEP;
