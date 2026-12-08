import selectAll, { type Options, selectOne } from "css-select";
import { type DefaultTreeAdapterMap, serialize } from "parse5";

export type P5Document = DefaultTreeAdapterMap["document"];
export type P5Element = DefaultTreeAdapterMap["element"];
export type P5Node = DefaultTreeAdapterMap["node"];
export type P5TextNode = DefaultTreeAdapterMap["textNode"];
export type P5Container = P5Document | P5Element;

function isElementNode(node: P5Node): node is P5Element {
  return "tagName" in node && typeof node.tagName === "string";
}

function isTextNode(node: P5Node): node is P5TextNode {
  return node.nodeName === "#text" && "value" in node;
}

function getChildNodes(node: P5Node): P5Node[] {
  if ("childNodes" in node && Array.isArray(node.childNodes)) {
    return node.childNodes;
  }
  return [];
}

function getParentNode(node: P5Node): P5Node | null {
  if ("parentNode" in node && node.parentNode) {
    return node.parentNode;
  }
  return null;
}

function createParse5Adapter(): NonNullable<
  Options<P5Node, P5Element>["adapter"]
> {
  const adapter: NonNullable<Options<P5Node, P5Element>["adapter"]> = {
    isTag: isElementNode,
    getAttributeValue(elem, name) {
      return elem.attrs.find((attr) => attr.name === name)?.value;
    },
    getChildren(node) {
      return getChildNodes(node);
    },
    getName(elem) {
      return elem.tagName.toLowerCase();
    },
    getParent(node) {
      return getParentNode(node);
    },
    getSiblings(node) {
      const parent = getParentNode(node);
      return parent ? getChildNodes(parent) : [node];
    },
    getText(node) {
      if (isTextNode(node)) {
        return node.value;
      }
      return getChildNodes(node)
        .map((child) => adapter.getText(child))
        .join("");
    },
    hasAttrib(elem, name) {
      return elem.attrs.some((attr) => attr.name === name);
    },
    removeSubsets(nodes) {
      const result: P5Node[] = [];
      for (const node of nodes) {
        let ancestor = getParentNode(node);
        let contained = false;
        while (ancestor) {
          if (nodes.includes(ancestor)) {
            contained = true;
            break;
          }
          ancestor = getParentNode(ancestor);
        }
        if (!contained) {
          result.push(node);
        }
      }
      return result;
    },
  };
  return adapter;
}

const ADAPTER = createParse5Adapter();

export function querySelector(
  selector: string,
  context: P5Container,
): P5Element | null {
  return selectOne<P5Node, P5Element>(selector, context, { adapter: ADAPTER });
}

export function querySelectorAll(
  selector: string,
  context: P5Container,
): P5Element[] {
  return selectAll<P5Node, P5Element>(selector, context, { adapter: ADAPTER });
}

export function getAttribute(
  elem: P5Element | null,
  name: string,
): string | null {
  if (!elem) {
    return null;
  }
  const attr = elem.attrs.find((it) => it.name === name);
  return attr ? attr.value : null;
}

export function setAttribute(
  elem: P5Element | null,
  name: string,
  value: string,
): void {
  if (!elem) {
    return;
  }
  const attr = elem.attrs.find((it) => it.name === name);
  if (attr) {
    attr.value = value;
  } else {
    elem.attrs.push({ name, value });
  }
}

export function removeAttribute(elem: P5Element | null, name: string): void {
  if (!elem) {
    return;
  }
  elem.attrs = elem.attrs.filter((it) => it.name !== name);
}

export function removeNode(node: P5Element): void {
  const parent = getParentNode(node);
  if (
    !parent ||
    !("childNodes" in parent) ||
    !Array.isArray(parent.childNodes)
  ) {
    return;
  }
  const idx = parent.childNodes.indexOf(node);
  if (idx !== -1) {
    parent.childNodes.splice(idx, 1);
  }
}

export function getInnerHTML(elem: P5Container | null): string {
  if (!elem) {
    return "";
  }
  return serialize(elem);
}

export function getTextContent(elem: P5Node | null): string {
  if (!elem) {
    return "";
  }
  if (isTextNode(elem)) {
    return elem.value;
  }
  return getChildNodes(elem).map(getTextContent).join("");
}
