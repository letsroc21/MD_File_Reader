import { parse } from "yaml";

const FRONT_MATTER_RE =
  /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export type SplitFrontMatter = {
  raw: string | null;
  data: unknown;
  body: string;
};

export function splitFrontMatter(text: string): SplitFrontMatter {
  const match = text.match(FRONT_MATTER_RE);
  if (!match) {
    return { raw: null, data: null, body: text };
  }
  const raw = match[1];
  let data: unknown = raw;
  try {
    data = parse(raw);
  } catch {
    data = raw;
  }
  return { raw, data, body: text.slice(match[0].length) };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}
