import type { AttributeValue } from "@aws-sdk/client-dynamodb";

export function toAttr(val: unknown): AttributeValue {
  if (val === null || val === undefined) return { NULL: true };
  if (typeof val === "string") return { S: val };
  if (typeof val === "number") return { N: String(val) };
  if (typeof val === "boolean") return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map((v) => toAttr(v)) };
  if (typeof val === "object") {
    const m: Record<string, AttributeValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) m[k] = toAttr(v);
    }
    return { M: m };
  }
  return { S: String(val) };
}

export function toItem(obj: Record<string, unknown>): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = toAttr(v);
  }
  return out;
}

export function fromAttr(attr: AttributeValue | undefined): unknown {
  if (!attr) return undefined;
  if ("S" in attr && attr.S !== undefined) return attr.S;
  if ("N" in attr && attr.N !== undefined) return Number(attr.N);
  if ("BOOL" in attr && attr.BOOL !== undefined) return attr.BOOL;
  if ("NULL" in attr && attr.NULL) return null;
  if ("L" in attr && attr.L) return attr.L.map((v) => fromAttr(v));
  if ("M" in attr && attr.M) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(attr.M)) out[k] = fromAttr(v);
    return out;
  }
  return undefined;
}

export function fromItem(item: Record<string, AttributeValue> | undefined): Record<string, unknown> {
  if (!item) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) out[k] = fromAttr(v);
  return out;
}
