import type { Branding, ImageEl, Layout } from "./model";

export type PicSource = { source: ImageEl["source"]; file?: string | null; tint?: string | null; brand: Branding };

export function mediaUrl({ source, file, brand }: PicSource): string | null {
  if (source === "file") return file ? `/api/v1/media/${file}` : null;
  if (source === "logo-dark") return brand.logo_dark_url ?? brand.logo_url;
  if (source === "icon") return brand.icon_url ?? brand.logo_url;
  return brand.logo_url;
}

/** Every picture a design shows. */
export function picsOf(l: Layout, brand: Branding): PicSource[] {
  const out: PicSource[] = [];
  if (l.background.file) out.push({ source: "file", file: l.background.file, brand });
  for (const e of l.elements) {
    if (e.hidden) continue;
    if (e.type === "image") out.push({ source: e.source, file: e.file, tint: e.tint, brand });
    if (e.type === "qr" && e.icon) out.push({ source: "icon", brand });
  }
  return out;
}

export const picKey = (src: PicSource) => { const url = mediaUrl(src); return url ? `${url}|${src.tint ?? ""}` : null; };
