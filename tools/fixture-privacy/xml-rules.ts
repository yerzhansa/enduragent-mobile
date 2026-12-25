import { DOMParser } from "@xmldom/xmldom";
import type { Attr, Document, Element, Node } from "@xmldom/xmldom";
import { SYNTHETIC_GEO_BOX } from "../synthetic-fixture-policy.ts";
import { firstFailureClass, newHit, sortHits } from "./diagnostics.ts";
import type { FailureCode, PrivacyHit } from "./diagnostics.ts";
import { currentEraYear } from "./source-rules.ts";

const TCX_NAMESPACE = "http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2";
const GPX_VERSION_BY_NAMESPACE: ReadonlyMap<string, string> = new Map([
  ["http://www.topografix.com/GPX/1/0", "1.0"],
  ["http://www.topografix.com/GPX/1/1", "1.1"],
]);
const GPX_POINT_NAMES: ReadonlySet<string> = new Set(["trkpt", "rtept", "wpt"]);

const XML_NUMBER_RE = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const EXPLICIT_ZONE_RE = /(?:Z|[+-]\d{2}:\d{2})$/i;
const XML_DECLARATION_RE =
  /^<\?xml[ \t]+version=(["'])1\.0\1(?:[ \t]+encoding=(["'])UTF-8\2)?[ \t]*\?>/i;
const BYTE_ORDER_MARK = "\uFEFF";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const PROCESSING_INSTRUCTION_NODE = 7;
const ENTITY_REFERENCE_NODE = 5;
const ENTITY_NODE = 6;
const DOCUMENT_TYPE_NODE = 10;
const DOCTYPE_NODE_TYPES: ReadonlySet<number> = new Set([
  ENTITY_REFERENCE_NODE,
  ENTITY_NODE,
  DOCUMENT_TYPE_NODE,
]);

interface ItemList<T> {
  readonly length: number;
  item(index: number): T | null;
}

export interface XmlTreeNode {
  readonly nodeType: number;
  readonly childNodes: ItemList<XmlTreeNode>;
}

export interface XmlTreeDocument extends XmlTreeNode {
  readonly documentElement: XmlTreeNode | null;
}

function itemsOf<T>(list: ItemList<T>): Array<T> {
  const items: Array<T> = [];
  for (let index = 0; index < list.length; index++) {
    const item = list.item(index);
    if (item !== null) {
      items.push(item);
    }
  }
  return items;
}

function isElementNode(node: XmlTreeNode): boolean {
  return node.nodeType === ELEMENT_NODE;
}

function isElement(node: Node): node is Element {
  return isElementNode(node);
}

function xmlHit(file: string, path: string, code: FailureCode): PrivacyHit {
  return newHit(file, path, code, "xml-privacy");
}

export function guardXmlDocument(document: XmlTreeDocument, file: string): Array<PrivacyHit> {
  const hits: Array<PrivacyHit> = [];
  const visit = (node: XmlTreeNode, path: string): void => {
    if (DOCTYPE_NODE_TYPES.has(node.nodeType)) {
      hits.push(xmlHit(file, path, "xml.doctype_forbidden"));
      return;
    }
    if (node.nodeType === PROCESSING_INSTRUCTION_NODE) {
      hits.push(xmlHit(file, path, "xml.processing_instruction_forbidden"));
      return;
    }
    let elementIndex = 0;
    for (const [index, child] of itemsOf(node.childNodes).entries()) {
      const step = isElementNode(child) ? `element()[${elementIndex++}]` : `node()[${index}]`;
      visit(child, child === document.documentElement ? "$" : `${path}/${step}`);
    }
  };
  visit(document, "$");
  const rootCount = itemsOf(document.childNodes).filter(isElementNode).length;
  if (rootCount !== 1 || document.documentElement === null) {
    hits.push(xmlHit(file, "$", "xml.parse"));
  }
  return firstFailureClass(hits);
}

interface LocatedElement {
  readonly element: Element;
  readonly path: string;
}

function locateChildren({ element, path }: LocatedElement): Array<LocatedElement> {
  return itemsOf(element.childNodes)
    .filter(isElement)
    .map((child, index) => ({ element: child, path: `${path}/element()[${index}]` }));
}

function locateTree(root: LocatedElement): Array<LocatedElement> {
  return [root, ...locateChildren(root).flatMap(locateTree)];
}

interface Coordinate {
  readonly path: string;
  readonly text: string;
}

function findCoordinateHits(
  file: string,
  { path, text }: Coordinate,
  minimum: number,
  maximum: number,
): Array<PrivacyHit> {
  const token = text.trim();
  const degrees = Number(token);
  if (!XML_NUMBER_RE.test(token) || !Number.isFinite(degrees)) {
    return [xmlHit(file, path, "xml.invalid_number")];
  }
  return degrees < minimum || degrees > maximum
    ? [xmlHit(file, path, "xml.invalid_coordinate")]
    : [];
}

function findPointHits(
  file: string,
  pointPath: string,
  latitude: Coordinate | undefined,
  longitude: Coordinate | undefined,
): Array<PrivacyHit> {
  if (latitude === undefined || longitude === undefined) {
    return [xmlHit(file, pointPath, "xml.missing_required")];
  }
  const { minLat, maxLat, minLon, maxLon } = SYNTHETIC_GEO_BOX;
  return [
    ...findCoordinateHits(file, latitude, minLat, maxLat),
    ...findCoordinateHits(file, longitude, minLon, maxLon),
  ];
}

function soleItem<T>(items: ReadonlyArray<T>): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

function childCoordinate(position: LocatedElement, localName: string): Coordinate | undefined {
  const child = soleItem(
    locateChildren(position).filter(
      ({ element }) => element.namespaceURI === TCX_NAMESPACE && element.localName === localName,
    ),
  );
  return child && { path: child.path, text: child.element.textContent ?? "" };
}

function attributeCoordinate(point: LocatedElement, name: string): Coordinate | undefined {
  const attribute = soleItem(
    itemsOf(point.element.attributes).filter((candidate) => candidate.localName === name),
  );
  return attribute?.name === name
    ? { path: `${point.path}/@${name}`, text: attribute.value }
    : undefined;
}

function findTimeHits(file: string, path: string, text: string): Array<PrivacyHit> {
  const time = text.trim();
  return EXPLICIT_ZONE_RE.test(time) && Number.isFinite(Date.parse(time))
    ? []
    : [xmlHit(file, path, "xml.invalid_time")];
}

function findCurrentEraHits(file: string, { element, path }: LocatedElement): Array<PrivacyHit> {
  const candidates = [
    ...itemsOf(element.attributes).map((attribute) => ({
      path: `${path}/@${attribute.name}`,
      text: attribute.value,
    })),
    ...itemsOf(element.childNodes)
      .filter((node) => node.nodeType === TEXT_NODE)
      .map((node) => ({ path, text: node.nodeValue ?? "" })),
  ];
  return candidates.flatMap((candidate) =>
    currentEraYear(candidate.text.trim()) === undefined
      ? []
      : [xmlHit(file, candidate.path, "xml.current_era_date")],
  );
}

function findTcxElementHits(file: string, located: LocatedElement): Array<PrivacyHit> {
  const { element, path } = located;
  if (element.namespaceURI !== TCX_NAMESPACE) {
    return [];
  }
  switch (element.localName) {
    case "Position":
      return findPointHits(
        file,
        path,
        childCoordinate(located, "LatitudeDegrees"),
        childCoordinate(located, "LongitudeDegrees"),
      );
    case "Lap":
      return itemsOf(element.attributes)
        .filter((attribute) => attribute.name === "StartTime")
        .flatMap((attribute) => findTimeHits(file, `${path}/@StartTime`, attribute.value));
    case "Time":
      return findTimeHits(file, path, element.textContent ?? "");
    default:
      return [];
  }
}

function findGpxElementHits(
  file: string,
  located: LocatedElement,
  namespace: string,
): Array<PrivacyHit> {
  const { element, path } = located;
  if (element.namespaceURI !== namespace) {
    return [];
  }
  if (element.localName === "time") {
    return findTimeHits(file, path, element.textContent ?? "");
  }
  return GPX_POINT_NAMES.has(element.localName ?? "")
    ? findPointHits(
        file,
        path,
        attributeCoordinate(located, "lat"),
        attributeCoordinate(located, "lon"),
      )
    : [];
}

function findGpxVersionHits(file: string, root: Element, expected: string): Array<PrivacyHit> {
  const version: Attr | undefined = soleItem(
    itemsOf(root.attributes).filter((attribute) => attribute.localName === "version"),
  );
  return version?.name === "version" && version.value === expected
    ? []
    : [xmlHit(file, "$/@version", "xml.namespace")];
}

function findDocumentHits(document: Document, file: string): Array<PrivacyHit> {
  const root = document.documentElement;
  if (root === null) {
    return [xmlHit(file, "$", "xml.parse")];
  }
  const namespace = root.namespaceURI ?? "";
  const gpxVersion = root.localName === "gpx" ? GPX_VERSION_BY_NAMESPACE.get(namespace) : undefined;
  const isTcx = namespace === TCX_NAMESPACE && root.localName === "TrainingCenterDatabase";
  if (!isTcx && gpxVersion === undefined) {
    return [xmlHit(file, "$", "xml.namespace")];
  }
  const elements = locateTree({ element: root, path: "$" });
  return sortHits([
    ...(gpxVersion === undefined ? [] : findGpxVersionHits(file, root, gpxVersion)),
    ...elements.flatMap((located) =>
      isTcx ? findTcxElementHits(file, located) : findGpxElementHits(file, located, namespace),
    ),
    ...elements.flatMap((located) => findCurrentEraHits(file, located)),
  ]);
}

function parseWithoutRecovery(text: string): Document {
  return new DOMParser({
    onError: (_level, message) => {
      throw new Error(message);
    },
  }).parseFromString(text, "application/xml");
}

export function validateXmlFixtureBytes(
  bytes: Uint8Array,
  file: string,
  parse: (text: string) => Document = parseWithoutRecovery,
): Array<PrivacyHit> {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return [xmlHit(file, "$", "xml.invalid_utf8")];
  }
  if (text.startsWith(BYTE_ORDER_MARK)) {
    text = text.slice(BYTE_ORDER_MARK.length);
  }
  text = text.replace(XML_DECLARATION_RE, "");
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    return [xmlHit(file, "$", "xml.doctype_forbidden")];
  }
  if (text.includes("<?")) {
    return [xmlHit(file, "$", "xml.processing_instruction_forbidden")];
  }
  let document: Document;
  try {
    document = parse(text);
  } catch {
    return [xmlHit(file, "$", "xml.parse")];
  }
  const guardHits = guardXmlDocument(document, file);
  return guardHits.length > 0 ? guardHits : findDocumentHits(document, file);
}
