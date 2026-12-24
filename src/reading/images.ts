export function resolveImageSrc(
  src: string,
  filePath: string | null,
  toAssetUrl: (absolutePath: string) => string,
) {
  if (!filePath || /^(https?:|data:|asset:|blob:)/i.test(src)) {
    return src;
  }
  const dir = filePath.replace(/[/\\][^/\\]+$/, "");
  const absolute = src.startsWith("/") ? src : `${dir}/${src}`;
  try {
    return toAssetUrl(absolute);
  } catch {
    return src;
  }
}

export function resolveImages(
  html: string,
  filePath: string | null,
  toAssetUrl: (absolutePath: string) => string,
) {
  if (!filePath) {
    return html;
  }
  return html.replace(/<img\s+([^>]*?)src="([^"]+)"/g, (full, attrs, src) => {
    const resolved = resolveImageSrc(src, filePath, toAssetUrl);
    if (resolved === src && /^(https?:|data:|asset:|blob:)/i.test(src)) {
      return full;
    }
    return `<img ${attrs}src="${resolved}"`;
  });
}
