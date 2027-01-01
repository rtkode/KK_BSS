/** The print file. Everything that is the same on every voucher is stored once and reused, so a
 *  file with thousands of vouchers stays small. Sizes are exact: 1 mm is 72/25.4 points. */
import type { PDFDict, PDFDocument, PDFRef } from "pdf-lib";
import type { Branding, Layout, Values } from "./model";
import type { Pic } from "./pictures";
import { backdrop, drawEl, isPer, rectPath, visible, type Ctx, type Fade, type Group, type Path } from "./scene";
import { sheetOf } from "./sheet";

export type Voucher = { link: string; values: Values };
const PT = 72 / 25.4;
const n = (v: number) => String(Math.round(v * 1e4) / 1e4);

export async function makePdf(l: Layout, vouchers: Voucher[], brand: Branding, pics: Map<string, Pic>, title: string, progress?: (done: number) => void): Promise<Uint8Array> {
  const lib = await import("pdf-lib");
  const doc = await lib.PDFDocument.create();
  doc.setTitle(title); doc.setAuthor(brand.name); doc.setCreator(brand.name); doc.setProducer("Voucher studio");
  const res = new Resources(doc, lib);
  await res.pictures([...pics.values()]);
  const sheet = sheetOf(l), s = l.bleed;
  const ctx = (v: Voucher): Ctx => ({ brand, pics, values: v.values, link: v.link });

  // Runs of elements that never change become one reusable piece each; the others are drawn per voucher.
  const first = ctx(vouchers[0]!);
  type Layer = { piece: string } | { id: string };
  const layers: Layer[] = [];
  let run: Group[] = [backdrop(l, first)];
  const flush = () => { if (run.length) layers.push({ piece: res.form(run.map((g) => res.draw(g)).join("\n"), [-s, -s, l.width + 2 * s, l.height + 2 * s]) }); run = []; };
  for (const e of visible(l)) {
    if (isPer(e)) { flush(); layers.push({ id: e.id }); } else run.push(drawEl(e, first));
  }
  flush();
  const els = new Map(visible(l).map((e) => [e.id, e]));

  for (let at = 0; at < vouchers.length; at += sheet.per) {
    const page = doc.addPage([sheet.w * PT, sheet.h * PT]);
    // From here on: millimetres, from the top left corner, going down.
    let out = `q ${n(PT)} 0 0 ${n(-PT)} 0 ${n(sheet.h * PT)} cm\n`;
    vouchers.slice(at, at + sheet.per).forEach((v, i) => {
      const { x, y } = sheet.at[i]!;
      out += `q 1 0 0 1 ${n(x)} ${n(y)} cm\n${path(rectPath(-s, -s, l.width + 2 * s, l.height + 2 * s))} W n\n`;
      const c = ctx(v);
      for (const layer of layers) out += "piece" in layer ? `/${layer.piece} Do\n` : `${res.draw(drawEl(els.get(layer.id)!, c))}\n`;
      out += "Q\n";
    });
    if (sheet.marks.length) out += `q 0 0 0 1 K 0.0882 w\n${sheet.marks.map(([a, b, c, d]) => `${n(a)} ${n(b)} m ${n(c)} ${n(d)} l S`).join("\n")}\nQ\n`;
    out += "Q";
    page.node.set(lib.PDFName.of("Contents"), doc.context.register(doc.context.flateStream(out)));
    page.node.set(lib.PDFName.of("Resources"), res.ref);
    if (l.print.mode === "single") {
      const { x, y } = sheet.at[0]!, bottom = sheet.h - y - l.height;
      page.setTrimBox(x * PT, bottom * PT, l.width * PT, l.height * PT);
      page.setBleedBox((x - s) * PT, (bottom - s) * PT, (l.width + 2 * s) * PT, (l.height + 2 * s) * PT);
    }
    progress?.(Math.min(vouchers.length, at + sheet.per));
    await new Promise((r) => setTimeout(r)); // lets the page breathe
  }
  return doc.save();
}

const path = (p: Path) => p.map(([op, ...at]) => (op === "Z" ? "h" : `${at.map(n).join(" ")} ${op === "M" ? "m" : op === "L" ? "l" : "c"}`)).join(" ");

/** Pure black is printed with black ink only, so small words and QR codes stay sharp. */
function ink(hex: string, line = false) {
  if (hex.toUpperCase() === "#000000") return line ? "0 0 0 1 K" : "0 0 0 1 k";
  return `${[1, 3, 5].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(" ")} ${line ? "RG" : "rg"}`;
}

class Resources {
  private images = new Map<string, string>();
  private x: PDFDict; private gs: PDFDict; private sh: PDFDict;
  private names = new Map<string, string>();
  private count = 0;
  ref: PDFRef;
  constructor(private doc: PDFDocument, private lib: typeof import("pdf-lib")) {
    const c = doc.context;
    this.x = c.obj({}) as PDFDict; this.gs = c.obj({}) as PDFDict; this.sh = c.obj({}) as PDFDict;
    this.ref = c.register(c.obj({ XObject: this.x, ExtGState: this.gs, Shading: this.sh }));
  }
  private add(dict: PDFDict, kind: string, ref: PDFRef) { const name = `${kind}${this.count++}`; dict.set(this.lib.PDFName.of(name), ref); return name; }
  async pictures(pics: Pic[]) {
    for (const p of pics) {
      const im = p.kind === "jpg" ? await this.doc.embedJpg(p.bytes) : await this.doc.embedPng(p.bytes);
      await im.embed();
      this.images.set(p.key, this.add(this.x, "Im", im.ref));
    }
  }
  form(body: string, [x, y, w, h]: number[]) {
    const c = this.doc.context;
    return this.add(this.x, "Fm", c.register(c.flateStream(body, { Type: "XObject", Subtype: "Form", BBox: [x!, y!, x! + w!, y! + h!], Resources: this.ref })));
  }
  private alpha(v: number) {
    const key = `a${n(v)}`;
    if (!this.names.has(key)) this.names.set(key, this.add(this.gs, "Gs", this.doc.context.register(this.doc.context.obj({ Type: "ExtGState", ca: v, CA: v }))));
    return `/${this.names.get(key)} gs`;
  }
  private fade(f: Fade) {
    const key = JSON.stringify(f);
    if (!this.names.has(key)) {
      const c = this.doc.context, rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
      this.names.set(key, this.add(this.sh, "Sh", c.register(c.obj({
        ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [f.x1, f.y1, f.x2, f.y2], Extend: [true, true],
        Function: { FunctionType: 2, Domain: [0, 1], C0: rgb(f.from), C1: rgb(f.to), N: 1 },
      }))));
    }
    return `/${this.names.get(key)} sh`;
  }
  draw(g: Group): string {
    const out = ["q"];
    if (g.opacity < 1) out.push(this.alpha(g.opacity));
    if (g.rotate) {
      const a = (g.rotate.deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), { x, y } = g.rotate;
      out.push(`${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(x - c * x + s * y)} ${n(y - s * x - c * y)} cm`);
    }
    for (const i of g.items) {
      if (i.kind === "image") {
        const name = this.images.get(i.pic.key);
        if (name) out.push(`q ${i.clip ? `${path(i.clip)} W n ` : ""}${n(i.w)} 0 0 ${n(-i.h)} ${n(i.x)} ${n(i.y + i.h)} cm /${name} Do Q`);
        continue;
      }
      if (!i.path.length) continue;
      const p = path(i.path);
      if (i.fill && typeof i.fill !== "string") out.push(`q ${p} W n ${this.fade(i.fill)} Q`);
      else if (i.fill) out.push(`${ink(i.fill)} ${p} ${i.even ? "f*" : "f"}`);
      if (i.stroke) out.push(`${ink(i.stroke, true)} ${n(i.width ?? 0.3)} w [${i.dash ? n(i.dash) : ""}] 0 d ${p} S`);
    }
    out.push("Q");
    return out.join("\n");
  }
}
