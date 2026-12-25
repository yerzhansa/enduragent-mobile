export type OrderedJson =
  | {
      readonly kind: "object";
      readonly entries: ReadonlyArray<{ readonly key: string; readonly value: OrderedJson }>;
    }
  | { readonly kind: "array"; readonly items: ReadonlyArray<OrderedJson> }
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly raw: string };

const LITERALS: ReadonlyArray<string> = ["true", "false", "null"];
const NUMBER_HEAD_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/;

function invariantError(): Error {
  return new Error("ordered JSON invariant");
}

class OrderedJsonScanner {
  private index = 0;
  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  parse(): OrderedJson {
    const value = this.value();
    this.skipWhitespace();
    if (this.index !== this.source.length) {
      throw invariantError();
    }
    return value;
  }

  private skipWhitespace(): void {
    while (/[ \t\n\r]/.test(this.source[this.index] ?? "")) {
      this.index++;
    }
  }

  private value(): OrderedJson {
    this.skipWhitespace();
    const character = this.source[this.index];
    if (character === "{") {
      return this.object();
    }
    if (character === "[") {
      return this.array();
    }
    if (character === '"') {
      return { kind: "string", value: this.string() };
    }
    const rest = this.source.slice(this.index);
    const raw = NUMBER_HEAD_RE.exec(rest)?.[0];
    if (raw !== undefined) {
      this.index += raw.length;
      return { kind: "number", raw };
    }
    const text = LITERALS.find((literal) => rest.startsWith(literal));
    if (text === undefined) {
      throw invariantError();
    }
    this.index += text.length;
    return { kind: "literal", text };
  }

  private string(): string {
    const start = this.index++;
    let escaped = false;
    while (this.index < this.source.length) {
      const character = this.source[this.index++];
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        const decoded: unknown = JSON.parse(this.source.slice(start, this.index));
        if (typeof decoded === "string") {
          return decoded;
        }
        break;
      }
    }
    throw invariantError();
  }

  private object(): OrderedJson {
    const entries: Array<{ key: string; value: OrderedJson }> = [];
    this.members("}", () => {
      if (this.source[this.index] !== '"') {
        throw invariantError();
      }
      const key = this.string();
      this.skipWhitespace();
      if (this.source[this.index++] !== ":") {
        throw invariantError();
      }
      entries.push({ key, value: this.value() });
    });
    return { kind: "object", entries };
  }

  private array(): OrderedJson {
    const items: Array<OrderedJson> = [];
    this.members("]", () => {
      items.push(this.value());
    });
    return { kind: "array", items };
  }

  private members(close: "}" | "]", readMember: () => void): void {
    this.index++;
    this.skipWhitespace();
    if (this.source[this.index] === close) {
      this.index++;
      return;
    }
    let separator: string | undefined = ",";
    while (separator === ",") {
      this.skipWhitespace();
      readMember();
      this.skipWhitespace();
      separator = this.source[this.index++];
    }
    if (separator !== close) {
      throw invariantError();
    }
  }
}

export function parseOrderedJson(source: string): OrderedJson {
  return new OrderedJsonScanner(source).parse();
}

function formatMembers(
  open: string,
  close: string,
  members: ReadonlyArray<string>,
  depth: number,
): string {
  if (members.length === 0) {
    return `${open}${close}`;
  }
  const indent = "  ".repeat(depth);
  const lines = members.map((member) => `${indent}  ${member}`).join(",\n");
  return `${open}\n${lines}\n${indent}${close}`;
}

export function formatOrderedJson(node: OrderedJson, depth = 0): string {
  switch (node.kind) {
    case "literal":
      return node.text;
    case "string":
      return JSON.stringify(node.value);
    case "number": {
      const number = Number(node.raw);
      return Number.isFinite(number) ? JSON.stringify(number) : node.raw;
    }
    case "array":
      return formatMembers(
        "[",
        "]",
        node.items.map((item) => formatOrderedJson(item, depth + 1)),
        depth,
      );
    case "object":
      return formatMembers(
        "{",
        "}",
        node.entries.map(
          ({ key, value }) => `${JSON.stringify(key)}: ${formatOrderedJson(value, depth + 1)}`,
        ),
        depth,
      );
  }
}
