/** Pictures ready for the page: the browser's address for the preview, and PNG or JPG bytes for
 *  the PDF. Artwork goes into the PDF exactly as it was uploaded. */
import { tonesOf } from "./artwork";
import { mediaUrl, picKey, type PicSource } from "./picSource";

export type Pic = { key: string; href: string; w: number; h: number; kind: "png" | "jpg"; bytes: Uint8Array; see: boolean; bright: number; tones: string[] };

const cache = new Map<string, Promise<Pic>>();

const open = (src: string) => new Promise<HTMLImageElement>((ok, no) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => no(new Error("picture"));
  im.src = src;
});

/** A phone photo saved sideways: browsers turn it, PDF readers don't. */
function turned(b: Uint8Array) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 2;
  while (p + 4 < b.length && v.getUint8(p) === 0xff) {
    const mark = v.getUint8(p + 1), size = v.getUint16(p + 2);
    if (mark === 0xda) return false;
    if (mark === 0xe1 && p + 20 < b.length && v.getUint32(p + 4) === 0x45786966) {
      const t = p + 10, le = v.getUint16(t) === 0x4949, dir = t + v.getUint32(t + 4, le);
      if (dir + 2 > b.length) return false;
      for (let i = 0, n = v.getUint16(dir, le); i < n && dir + 14 + i * 12 <= b.length; i++) {
        const e = dir + 2 + i * 12;
        if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le) > 1;
      }
    }
    p += 2 + size;
  }
  return false;
}

async function redraw(im: HTMLImageElement, tint: string | null) {
  const c = document.createElement("canvas");
  c.width = im.naturalWidth || 512; c.height = im.naturalHeight || 512;
  const g = c.getContext("2d")!;
  g.drawImage(im, 0, 0, c.width, c.height);
  if (tint) { g.globalCompositeOperation = "source-in"; g.fillStyle = tint; g.fillRect(0, 0, c.width, c.height); }
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("picture"))), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Is the picture partly see-through, and how light is what it shows (0 to 1)? */
function look(im: HTMLImageElement) {
  const c = document.createElement("canvas");
  c.width = c.height = 48;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(im, 0, 0, 48, 48);
  const d = g.getImageData(0, 0, 48, 48).data;
  let clear = 0, sum = 0, on = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 128) { clear++; continue; }
    on++; sum += (0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!) / 255;
  }
  return { see: clear > 48, bright: on ? sum / on : 0, tones: tonesOf(d) };
}

async function make(key: string, url: string, tint: string | null): Promise<Pic> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("picture");
  let bytes = new Uint8Array(await r.arrayBuffer());
  const png = bytes[0] === 0x89 && bytes[1] === 0x50, jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const href = URL.createObjectURL(new Blob([bytes], { type: r.headers.get("content-type") ?? "image/png" }));
  const im = await open(href);
  const info = look(im);
  if (!tint && ((png) || (jpg && !turned(bytes)))) return { key, href, w: im.naturalWidth, h: im.naturalHeight, kind: png ? "png" : "jpg", bytes, ...info };
  bytes = await redraw(im, tint) as Uint8Array<ArrayBuffer>;
  URL.revokeObjectURL(href);
  return { key, href: URL.createObjectURL(new Blob([bytes], { type: "image/png" })), w: im.naturalWidth || 512, h: im.naturalHeight || 512, kind: "png", bytes, ...info };
}

export function picture(src: PicSource): Promise<Pic> | null {
  const url = mediaUrl(src);
  if (!url) return null;
  const key = picKey(src)!;
  let p = cache.get(key);
  if (!p) {
    p = make(key, url, src.tint ?? null);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}
