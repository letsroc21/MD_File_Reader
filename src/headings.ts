export type Heading = {
  level: number;
  text: string;
  slug: string;
  line: number;
};

export function slugify(text: string) {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

export function parseHeadings(text: string): Heading[] {
  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[index]);
    if (!match) {
      continue;
    }
    const textValue = match[2]
      .replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_full, target, alias) =>
        String(alias || target).trim(),
      )
      .trim();
    const base = slugify(textValue);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    headings.push({
      level: match[1].length,
      text: textValue,
      slug: count ? `${base}-${count}` : base,
      line: index + 1,
    });
  }
  return headings;
}

export function splitWikiTarget(target: string) {
  const hash = target.indexOf("#");
  if (hash < 0) {
    return { note: target.trim(), heading: "" };
  }
  return {
    note: target.slice(0, hash).trim(),
    heading: target.slice(hash + 1).trim(),
  };
}
