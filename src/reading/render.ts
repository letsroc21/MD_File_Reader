import DOMPurify, { type Config } from "dompurify";
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import { slugify } from "../headings";
import { markdownItWikiLinks } from "../wiki";
import { resolveImages } from "./images";

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
})
  .use(footnote)
  .use(taskLists, { enabled: false, label: true })
  .use(markdownItWikiLinks);

md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
  const inline = tokens[idx + 1];
  const title = inline?.content || "";
  const store = env ?? {};
  const used = (store.headingSlugs as Map<string, number> | undefined) ?? new Map<string, number>();
  store.headingSlugs = used;
  const base = slugify(title);
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  tokens[idx].attrSet("id", count ? `${base}-${count}` : base);
  return self.renderToken(tokens, idx, options);
};

const PURIFY_CONFIG: Config = {
  ADD_TAGS: ["input"],
  ADD_ATTR: ["checked", "disabled", "type", "class", "id", "data-wiki-target"],
  ALLOWED_URI_REGEXP:
    /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|asset):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

export function renderReadingHtml(
  body: string,
  filePath: string | null,
  toAssetUrl: (absolutePath: string) => string,
) {
  const rendered = resolveImages(md.render(body, { headingSlugs: new Map() }), filePath, toAssetUrl);
  return DOMPurify.sanitize(rendered, PURIFY_CONFIG);
}

export function renderExportDocument(title: string, articleHtml: string) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { font: 19px/1.65 Palatino, Georgia, serif; max-width: 760px; margin: 40px auto; color: #111; }
      pre, code { font-family: ui-monospace, Menlo, monospace; }
      pre { background: #f4f4f4; padding: 14px 16px; overflow-x: auto; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border: 1px solid #ccc; padding: 6px 10px; }
      img { max-width: 100%; }
    </style>
  </head>
  <body>
    ${articleHtml}
  </body>
</html>
`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
