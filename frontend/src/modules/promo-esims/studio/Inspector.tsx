import { AlignCenter, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, ChevronDown, ChevronUp, Copy, Eye, EyeOff, Lock, LockOpen, Trash2, Upload, type LucideIcon } from "lucide-react";
import { useRef } from "react";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { Colour, INPUT, Label, Num, Pick, Section, Toggle } from "./controls";
import { FIELDS, round, type El, type ImageEl, type Layout, type QrEl, type ShapeEl, type TextEl } from "./model";
import { PRINT_FONTS } from "./printFonts";

type Edit = (patch: Partial<El>, tag?: string) => void;

const Icon = ({ icon: I, label, on, onClick, danger, disabled }: { icon: LucideIcon; label: string; on?: boolean; onClick: () => void; danger?: boolean; disabled?: boolean }) => (
  <button type="button" title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick} className={cx("flex size-8 items-center justify-center rounded-lg transition disabled:opacity-30", on ? "bg-brand/10 text-brand" : danger ? "text-red-600 hover:bg-red-50" : "text-slate-500 hover:bg-slate-100 hover:text-slate-900")}><I className="size-4" /></button>
);

/** Everything about the thing that is picked: its exact place first, then its look. */
export function Inspector({ el, layout, colours, facts, onEdit, onCopy, onRemove, onOrder, onUpload, uploading }: {
  el: El; layout: Layout; colours: string[]; facts: string | null; onEdit: Edit; onCopy: () => void; onRemove: () => void; onOrder: (by: 1 | -1) => void; onUpload: (f: File) => void; uploading: boolean;
}) {
  const t = useT(), s = (k: string, v?: Record<string, string | number>) => t(`promoEsims.studio.${k}`, v);
  const n = (k: "x" | "y" | "w" | "h" | "rotate", v: number) => onEdit({ [k]: v, ...(el.type === "qr" && (k === "w" || k === "h") ? { w: v, h: v } : {}) }, `${el.id}-${k}`);
  const at = layout.elements.findIndex((e) => e.id === el.id);
  return (
    <div data-testid="voucher-inspector">
      <Section title={s(`kind.${el.type}`)} aside={<div className="flex"><Icon icon={el.hidden ? EyeOff : Eye} label={s(el.hidden ? "show" : "hide")} onClick={() => onEdit({ hidden: !el.hidden })} />
        <Icon icon={el.locked ? Lock : LockOpen} label={s(el.locked ? "unlock" : "lock")} on={el.locked} onClick={() => onEdit({ locked: !el.locked })} />
        <Icon icon={Copy} label={s("copy")} onClick={onCopy} /><Icon icon={Trash2} label={s("remove")} danger onClick={onRemove} /></div>}>
        <div className="grid grid-cols-2 gap-2">
          <Num label="X" value={el.x} onChange={(v) => n("x", v)} /><Num label="Y" value={el.y} onChange={(v) => n("y", v)} />
          <Num label={s("width")} value={el.w} min={0.1} onChange={(v) => n("w", v)} /><Num label={s("height")} value={el.h} min={0.1} onChange={(v) => n("h", v)} />
          <Num label={s("turn")} unit="°" min={-360} max={360} step={1} value={el.rotate} onChange={(v) => n("rotate", v)} />
          <Num label={s("opacity")} unit="%" min={0} max={100} step={5} value={el.opacity * 100} onChange={(v) => onEdit({ opacity: round(v / 100) }, `${el.id}-opacity`)} />
        </div>
        <div className="flex flex-wrap items-center">
          <Icon icon={AlignCenterVertical} label={s("middleX")} onClick={() => onEdit({ x: round((layout.width - el.w) / 2) })} />
          <Icon icon={AlignCenterHorizontal} label={s("middleY")} onClick={() => onEdit({ y: round((layout.height - el.h) / 2) })} />
          <span className="mx-1 h-5 w-px bg-slate-200" />
          <Icon icon={ChevronUp} label={s("forward")} disabled={at === layout.elements.length - 1} onClick={() => onOrder(1)} /><Icon icon={ChevronDown} label={s("backward")} disabled={at === 0} onClick={() => onOrder(-1)} />
          {facts && <span className="ml-auto text-xs text-slate-500">{facts}</span>}
        </div>
      </Section>
      {el.type === "text" && <TextPart el={el} colours={colours} onEdit={onEdit} />}
      {el.type === "image" && <ImagePart el={el} colours={colours} onEdit={onEdit} onUpload={onUpload} uploading={uploading} />}
      {el.type === "qr" && <QrPart el={el} colours={colours} onEdit={onEdit} />}
      {el.type === "shape" && <ShapePart el={el} colours={colours} onEdit={onEdit} />}
    </div>
  );
}

function TextPart({ el, colours, onEdit }: { el: TextEl; colours: string[]; onEdit: Edit }) {
  const t = useT(), s = (k: string) => t(`promoEsims.studio.${k}`);
  const area = useRef<HTMLTextAreaElement>(null);
  const put = (f: string) => {
    const a = area.current!, from = a.selectionStart ?? el.text.length, to = a.selectionEnd ?? from, next = `${el.text.slice(0, from)}{${f}}${el.text.slice(to)}`;
    onEdit({ text: next.slice(0, 2000) });
    requestAnimationFrame(() => { a.focus(); a.setSelectionRange(from + f.length + 2, from + f.length + 2); });
  };
  const font = PRINT_FONTS.find((f) => f.id === el.font) ?? PRINT_FONTS[0]!;
  return (
    <Section title={s("words")}>
      <textarea ref={area} rows={3} maxLength={2000} aria-label={s("words")} className={INPUT} value={el.text} onChange={(e) => onEdit({ text: e.target.value }, `${el.id}-text`)} />
      <div><p className="mb-1.5 text-xs text-slate-500">{s("insert")}</p>
        <div className="flex flex-wrap gap-1">{FIELDS.map((f) => <button key={f} type="button" onClick={() => put(f)} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-brand/10 hover:text-brand">{s(`field.${f}`)}</button>)}</div></div>
      <div className="grid grid-cols-2 gap-2">
        <Pick label={s("font")} value={font.id} options={PRINT_FONTS.map((f) => [f.id, f.name])} onChange={(v) => onEdit({ font: v })} className="col-span-2" />
        <Pick label={s("weight")} value={el.weight} options={font.weights.map((w) => [w as TextEl["weight"], s(`weights.${w}`)])} onChange={(v) => onEdit({ weight: v })} />
        <Num label={s("size")} unit="pt" min={2} max={400} value={el.size} onChange={(v) => onEdit({ size: v }, `${el.id}-size`)} />
        <Num label={s("line")} unit="×" min={0.7} max={3} step={0.05} value={el.line} onChange={(v) => onEdit({ line: v }, `${el.id}-line`)} />
        <Num label={s("spacing")} unit="%" min={-20} max={100} step={1} value={el.spacing * 100} onChange={(v) => onEdit({ spacing: v / 100 }, `${el.id}-sp`)} />
      </div>
      <div className="flex items-center">
        {([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const).map(([a, I]) => <Icon key={a} icon={I} label={s(`align.${a}`)} on={el.align === a} onClick={() => onEdit({ align: a })} />)}
        <span className="mx-1 h-5 w-px bg-slate-200" />
        {([["top", AlignVerticalJustifyStart], ["middle", AlignVerticalJustifyCenter], ["bottom", AlignVerticalJustifyEnd]] as const).map(([a, I]) => <Icon key={a} icon={I} label={s(`align.${a}`)} on={el.valign === a} onClick={() => onEdit({ valign: a })} />)}
      </div>
      <Colour label={s("colour")} value={el.color} brand={["#FFFFFF", ...colours]} onChange={(v) => v && onEdit({ color: v }, `${el.id}-c`)} />
      <Toggle label={s("upper")} checked={el.upper} onChange={(v) => onEdit({ upper: v })} />
      <Toggle label={s("fit")} hint={s("fitHint")} checked={el.fit} onChange={(v) => onEdit({ fit: v })} />
    </Section>
  );
}

/** `onFiles` lets several be picked at once. */
export function UploadButton({ label, onFile, onFiles, busy }: { label: string; onFile?: (f: File) => void; onFiles?: (f: File[]) => void; busy: boolean }) {
  return (
    <label className={cx("inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-white px-3 py-2 text-sm font-medium text-slate-800 ring-1 ring-slate-200 transition focus-within:ring-2 focus-within:ring-brand hover:bg-slate-50", busy && "pointer-events-none opacity-60")}>
      <Upload className="size-4" />{label}
      <input type="file" multiple={!!onFiles} accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (!f.length) return; if (onFiles) onFiles(f); else onFile?.(f[0]!); }} />
    </label>
  );
}

function ImagePart({ el, colours, onEdit, onUpload, uploading }: { el: ImageEl; colours: string[]; onEdit: Edit; onUpload: (f: File) => void; uploading: boolean }) {
  const t = useT(), s = (k: string) => t(`promoEsims.studio.${k}`);
  return (
    <Section title={s("picture")}>
      <Pick label={s("source")} value={el.source} options={(["logo", "logo-dark", "icon", "file"] as const).map((v) => [v, s(`sources.${v}`)])} onChange={(v) => onEdit({ source: v })} />
      {el.source === "file" && <UploadButton label={s(el.file ? "otherPicture" : "upload")} onFile={onUpload} busy={uploading} />}
      <Colour label={s("tint")} value={el.tint ?? null} none={s("ownColours")} brand={["#FFFFFF", ...colours]} onChange={(v) => onEdit({ tint: v }, `${el.id}-tint`)} />
      <div className="grid grid-cols-2 gap-2">
        <Pick label={s("fill")} value={el.fit} options={[["contain", s("fits.contain")], ["cover", s("fits.cover")]]} onChange={(v) => onEdit({ fit: v })} />
        <Num label={s("corners")} min={0} max={500} value={el.radius} onChange={(v) => onEdit({ radius: v }, `${el.id}-r`)} />
      </div>
      <Label label={s("alignment")}><span className="flex">{([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const).map(([a, I]) => <Icon key={a} icon={I} label={s(`align.${a}`)} on={el.align === a} onClick={() => onEdit({ align: a })} />)}</span></Label>
    </Section>
  );
}

function QrPart({ el, colours, onEdit }: { el: QrEl; colours: string[]; onEdit: Edit }) {
  const t = useT(), s = (k: string) => t(`promoEsims.studio.${k}`);
  return (
    <Section title={s("qrLook")}>
      <div className="grid grid-cols-3 gap-2">{(["square", "rounded", "dots"] as const).map((v) => (
        <button key={v} type="button" aria-pressed={el.shape === v} onClick={() => onEdit({ shape: v })} className={cx("rounded-xl px-2 py-2 text-xs font-medium ring-1 transition", el.shape === v ? "bg-brand/5 text-brand ring-brand" : "text-slate-600 ring-slate-200 hover:ring-slate-400")}>
          <svg viewBox="0 0 5 4" className="mx-auto mb-1 h-6" fill="currentColor">{[[0, 0], [1, 0], [3, 0], [1, 1], [2, 1], [4, 1], [0, 2], [2, 2], [3, 2], [1, 3], [3, 3], [4, 3]].map(([x, y]) => v === "dots" ? <circle key={`${x}${y}`} cx={x! + 0.5} cy={y! + 0.5} r={0.43} /> : <rect key={`${x}${y}`} x={x} y={y} width={1} height={1} rx={v === "rounded" ? 0.35 : 0} />)}</svg>{s(`shapes.${v}`)}</button>))}</div>
      <Colour label={s("qrColour")} value={el.color} brand={["#000000", ...colours]} onChange={(v) => v && onEdit({ color: v }, `${el.id}-c`)} />
      <Colour label={s("qrEyes")} value={el.eyes ?? null} none={s("same")} brand={["#000000", ...colours]} onChange={(v) => onEdit({ eyes: v }, `${el.id}-e`)} />
      <Colour label={s("qrBack")} value={el.back ?? null} none={s("clear")} brand={["#FFFFFF"]} onChange={(v) => onEdit({ back: v }, `${el.id}-b`)} />
      <div className="grid grid-cols-2 gap-2"><Num label={s("quiet")} unit="" min={0} max={8} step={1} value={el.quiet} onChange={(v) => onEdit({ quiet: Math.round(v) }, `${el.id}-q`)} /><Num label={s("corners")} min={0} max={100} value={el.radius} onChange={(v) => onEdit({ radius: v }, `${el.id}-r`)} /></div>
      <Toggle label={s("qrIcon")} hint={s("qrIconHint")} checked={el.icon} onChange={(v) => onEdit({ icon: v })} />
    </Section>
  );
}

function ShapePart({ el, colours, onEdit }: { el: ShapeEl; colours: string[]; onEdit: Edit }) {
  const t = useT(), s = (k: string) => t(`promoEsims.studio.${k}`);
  return (
    <Section title={s("look")}>
      {el.kind !== "line" && <><Colour label={s("colour")} value={el.fill ?? null} none={s("clear")} brand={["#FFFFFF", ...colours]} onChange={(v) => onEdit({ fill: v }, `${el.id}-f`)} />
        {el.fill && <Colour label={s("fadeTo")} value={el.fill2 ?? null} none={s("noFade")} brand={colours} onChange={(v) => onEdit({ fill2: v }, `${el.id}-f2`)} />}</>}
      <Colour label={s("border")} value={el.stroke ?? null} none={s("clear")} brand={colours} onChange={(v) => onEdit({ stroke: v, ...(v && !el.stroke_w ? { stroke_w: 0.3 } : {}) }, `${el.id}-s`)} />
      <div className="grid grid-cols-2 gap-2">
        {el.fill2 && <Num label={s("fadeAngle")} unit="°" min={0} max={360} step={15} value={el.angle} onChange={(v) => onEdit({ angle: v }, `${el.id}-a`)} />}
        <Num label={s("thickness")} min={0} max={20} step={0.1} value={el.stroke_w} onChange={(v) => onEdit({ stroke_w: v }, `${el.id}-sw`)} />
        <Num label={s("dashes")} min={0} max={50} value={el.dash} onChange={(v) => onEdit({ dash: v }, `${el.id}-d`)} />
        {el.kind === "rect" && <Num label={s("corners")} min={0} max={500} value={el.radius} onChange={(v) => onEdit({ radius: v }, `${el.id}-r`)} />}
      </div>
    </Section>
  );
}
