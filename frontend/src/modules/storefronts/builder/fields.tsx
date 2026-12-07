/** One input per field type of the builder (the template's block, theme and style fields). */
import { ChevronDown, ChevronUp, ImagePlus, Link2, Plus, Trash2, Upload, X } from "lucide-react";
import { createContext, useContext, useRef, useState } from "react";
import { useI18n, useT } from "@/i18n";
import { translateText } from "@/i18n/core";
import { Modal, Spinner, cx } from "@/ui";
import { valueOf, type Field } from "./model";
import { BlockIcon } from "./icons";

export const INPUT = "block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:bg-slate-50";

export type Asset = { name: string; ref: string; url: string };
export type Pickers = {
  assets: Asset[];
  upload: (f: File) => Promise<Asset>;
  countries: { code: string; name: string }[] | null;
  catalogues: { id: string; name: string; kind: string }[] | null;
  disabled: boolean;
};
export const PickersCtx = createContext<Pickers>({ assets: [], upload: () => Promise.reject(new Error("no")), countries: null, catalogues: null, disabled: false });

/** Labels: a translation when there is one, else the template's words. */
export function useLabels() {
  const { lang } = useI18n();
  const tx = (english: string) => translateText(lang, "builderText", english);
  return {
    tx,
    field: (f: Field) => tx(f.label),
    help: (f: Field) => (f.help ? tx(f.help) : null),
    option: (v: string) => tx(v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())),
    group: (g: string) => tx(g),
  };
}

export function FieldInput({ f, value, onChange, compact }: { f: Field; value: unknown; onChange: (v: unknown) => void; compact?: boolean }) {
  const L = useLabels();
  const help = L.help(f);
  if (f.type === "boolean") {
    return (
      <label className="flex cursor-pointer items-start gap-2.5 py-1 text-sm text-slate-700">
        <Toggle on={value === true} onChange={onChange} />
        <span className="pt-px">{L.field(f)}{help && <span className="block text-xs text-slate-500">{help}</span>}</span>
      </label>
    );
  }
  return (
    <div className="space-y-1">
      {!compact && <span className="block text-xs font-semibold text-slate-600">{L.field(f)}{f.unit && f.type === "number" ? <span className="font-normal text-slate-400"> ({f.unit})</span> : null}</span>}
      <Input f={f} value={value} onChange={onChange} />
      {help && !compact && <p className="text-[11px] leading-snug text-slate-500">{help}</p>}
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  const { disabled } = useContext(PickersCtx);
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative mt-0.5 h-5 w-9 flex-none rounded-full transition", on ? "bg-brand" : "bg-slate-300")}>
      <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition", on ? "left-[18px]" : "left-0.5")} />
    </button>
  );
}

function Input({ f, value, onChange }: { f: Field; value: unknown; onChange: (v: unknown) => void }) {
  const L = useLabels();
  const { disabled, countries, catalogues } = useContext(PickersCtx);
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  const ph = typeof f.default === "string" ? f.default : undefined;
  switch (f.type) {
    case "textarea":
      return <textarea className={cx(INPUT, "min-h-[72px] resize-y")} rows={3} value={text} placeholder={ph} maxLength={f.max_length ?? 5000} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
    case "color":
      return (
        <div className="flex items-center gap-2">
          <input type="color" className="h-8 w-10 cursor-pointer rounded-md border border-slate-300 bg-white p-0.5" value={/^#[0-9a-f]{6}$/i.test(text) ? text : ph ?? "#000000"} disabled={disabled} onChange={(e) => onChange(e.target.value.toUpperCase())} />
          <input className={cx(INPUT, "font-mono uppercase")} value={text} placeholder={ph ?? "#RRGGBB"} maxLength={7} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          {text && <button type="button" title="Reset" className="rounded p-1 text-slate-400 hover:text-slate-700" onClick={() => onChange("")}><X className="size-3.5" /></button>}
        </div>
      );
    case "number": {
      const n = typeof value === "number" ? value : Number(f.default ?? 0);
      const ranged = f.min != null && f.max != null;
      return (
        <div className="flex items-center gap-2">
          {ranged && <input type="range" className="flex-1 accent-[var(--brand,#2563eb)]" min={f.min!} max={f.max!} step={f.step ?? 1} value={n} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />}
          <input type="number" className={cx(INPUT, ranged ? "w-20" : "")} min={f.min ?? undefined} max={f.max ?? undefined} step={f.step ?? 1} value={Number.isFinite(n) ? n : ""} disabled={disabled}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
        </div>
      );
    }
    case "select":
      if ((f.options ?? []).length <= 4 && (f.options ?? []).every((o) => o.length <= 12)) {
        return (
          <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-0.5">
            {(f.options ?? []).map((o) => (
              <button key={o} type="button" disabled={disabled} onClick={() => onChange(o)}
                className={cx("min-w-0 flex-1 rounded-md px-2 py-1 text-xs font-medium transition", (text || f.default) === o ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                {L.option(o)}
              </button>
            ))}
          </div>
        );
      }
      return (
        <select className={INPUT} value={text || String(f.default ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {(f.options ?? []).map((o) => <option key={o} value={o}>{L.option(o)}</option>)}
        </select>
      );
    case "icon":
      return <IconPicker options={f.options ?? []} value={text || String(f.default ?? "")} onChange={onChange} />;
    case "image":
      return <ImageInput value={text} onChange={onChange} />;
    case "country":
      return countries ? (
        <select className={INPUT} value={text || String(f.default ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {!countries.some((c) => c.code === (text || f.default)) && <option value={text || String(f.default ?? "")}>{text || String(f.default ?? "")}</option>}
          {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
      ) : <input className={cx(INPUT, "uppercase")} value={text} maxLength={2} placeholder={ph} disabled={disabled} onChange={(e) => onChange(e.target.value.toUpperCase())} />;
    case "catalogue":
      return (
        <select className={INPUT} value={text} disabled={disabled || !catalogues} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {(catalogues ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      );
    case "list":
      return <ListInput f={f} value={Array.isArray(value) ? (value as Record<string, unknown>[]) : []} onChange={onChange} />;
    default:
      return <input className={INPUT} type={f.type === "email" ? "email" : f.type === "url" ? "url" : "text"} value={text} placeholder={ph}
        maxLength={f.max_length ?? 300} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
}

function IconPicker({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className={cx(INPUT, "flex items-center gap-2 text-left")}>
        <BlockIcon name={`i:${value}`} className="size-4 text-slate-600" /><span className="flex-1">{value}</span><ChevronDown className="size-3.5 text-slate-400" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 grid w-full grid-cols-6 gap-1 rounded-lg border border-slate-200 bg-white p-2 shadow-xl">
          {options.map((o) => (
            <button key={o} type="button" title={o} onClick={() => { onChange(o); setOpen(false); }}
              className={cx("grid aspect-square place-items-center rounded-md hover:bg-slate-100", o === value && "bg-brand/10 text-brand")}>
              <BlockIcon name={`i:${o}`} className="size-4" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A picture: one uploaded to the shop's library, or an https:// link. */
function ImageInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  const { assets, disabled } = useContext(PickersCtx);
  const [open, setOpen] = useState(false);
  const url = value.startsWith("asset:") ? assets.find((a) => a.ref === value)?.url : value.startsWith("https://") ? value : null;
  return (
    <div className="flex items-center gap-2">
      <button type="button" disabled={disabled} onClick={() => setOpen(true)}
        className="grid h-14 w-20 flex-none place-items-center overflow-hidden rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:border-brand hover:text-brand">
        {url ? <img src={url} alt="" className="size-full object-cover" /> : <ImagePlus className="size-5" />}
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <button type="button" disabled={disabled} className="text-xs font-semibold text-brand hover:underline" onClick={() => setOpen(true)}>
          {value ? t("builder.changePicture") : t("builder.choosePicture")}
        </button>
        {value && <button type="button" disabled={disabled} className="ml-3 text-xs text-slate-500 hover:text-red-600" onClick={() => onChange("")}>{t("builder.remove")}</button>}
      </div>
      {open && <ImageLibrary current={value} onPick={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ImageLibrary({ current, onPick, onClose }: { current: string; onPick: (v: string) => void; onClose: () => void }) {
  const t = useT();
  const { assets, upload } = useContext(PickersCtx);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState(current.startsWith("https://") ? current : "");
  const send = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setError("");
    try { onPick((await upload(f)).ref); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={t("builder.pictures")} onClose={onClose} wide>
      <div className="space-y-4">
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); void send(e.dataTransfer.files[0]); }}
          className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-6 text-center">
          {busy ? <Spinner /> : <Upload className="size-6 text-slate-400" />}
          <p className="text-sm text-slate-600">{t("builder.dropPicture")}</p>
          <button type="button" className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-white" onClick={() => file.current?.click()}>{t("builder.uploadPicture")}</button>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void send(e.target.files?.[0])} />
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        {assets.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("builder.yourPictures", { count: assets.length })}</p>
            <div className="grid max-h-72 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6">
              {assets.map((a) => (
                <button key={a.name} type="button" onClick={() => onPick(a.ref)}
                  className={cx("aspect-square overflow-hidden rounded-lg border-2 bg-slate-100", a.ref === current ? "border-brand" : "border-transparent hover:border-slate-300")}>
                  <img src={a.url} alt="" className="size-full object-cover" loading="lazy" />
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Link2 className="size-4 text-slate-400" />
          <input className={INPUT} placeholder="https://…" value={link} onChange={(e) => setLink(e.target.value)} />
          <button type="button" disabled={!/^https:\/\/\S+$/.test(link)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium disabled:opacity-40" onClick={() => onPick(link)}>{t("builder.useLink")}</button>
        </div>
      </div>
    </Modal>
  );
}

function ListInput({ f, value, onChange }: { f: Field; value: Record<string, unknown>[]; onChange: (v: unknown) => void }) {
  const t = useT();
  const L = useLabels();
  const { disabled } = useContext(PickersCtx);
  const [open, setOpen] = useState<number | null>(value.length ? null : null);
  const max = f.max_items ?? 20;
  const set = (i: number, key: string, v: unknown) => onChange(value.map((r, j) => {
    if (j !== i) return r;
    const next = { ...r };
    if (v === "" || v === undefined) delete next[key]; else next[key] = v;
    return next;
  }));
  const moveRow = (i: number, by: number) => {
    const to = i + by;
    if (to < 0 || to >= value.length) return;
    const next = [...value];
    [next[i], next[to]] = [next[to]!, next[i]!];
    onChange(next);
    setOpen(to);
  };
  const title = (r: Record<string, unknown>, i: number) => {
    const firstText = (f.fields ?? []).map((s) => r[s.key]).find((x) => typeof x === "string" && x.trim());
    return (firstText as string | undefined)?.slice(0, 48) || `${L.field(f)} ${i + 1}`;
  };
  return (
    <div className="space-y-1.5">
      {value.map((r, i) => (
        <div key={i} className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center gap-1 px-2 py-1.5">
            <button type="button" className="min-w-0 flex-1 truncate text-left text-xs font-medium text-slate-700" onClick={() => setOpen(open === i ? null : i)}>{title(r, i)}</button>
            <button type="button" disabled={disabled || i === 0} className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => moveRow(i, -1)}><ChevronUp className="size-3.5" /></button>
            <button type="button" disabled={disabled || i === value.length - 1} className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => moveRow(i, 1)}><ChevronDown className="size-3.5" /></button>
            <button type="button" disabled={disabled} className="rounded p-0.5 text-slate-400 hover:text-red-600" onClick={() => { onChange(value.filter((_, j) => j !== i)); setOpen(null); }}><Trash2 className="size-3.5" /></button>
          </div>
          {open === i && (
            <div className="space-y-2 border-t border-slate-100 p-2">
              {(f.fields ?? []).map((sub) => <FieldInput key={sub.key} f={sub} value={valueOf({ ...sub, default: undefined }, r)} onChange={(v) => set(i, sub.key, v)} />)}
            </div>
          )}
        </div>
      ))}
      {value.length < max && (
        <button type="button" disabled={disabled} onClick={() => { onChange([...value, {}]); setOpen(value.length); }}
          className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 py-1.5 text-xs font-semibold text-slate-600 hover:border-brand hover:text-brand">
          <Plus className="size-3.5" />{t("builder.addRow")}
        </button>
      )}
    </div>
  );
}
