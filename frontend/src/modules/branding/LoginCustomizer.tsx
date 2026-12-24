import { useMutation } from "@tanstack/react-query";
import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, call, type Branding, type Schemas } from "@/api/client";
import type { LoginLayout } from "@/app/themes";
import { AuthLayout } from "@/modules/auth/AuthShell";
import { loginText } from "@/modules/auth/LoginPage";
import { useT } from "@/i18n";
import { Alert, Button, Card, Field, cx } from "@/ui";

export type LoginCustom = Schemas["LoginCustom"];
export const NO_CUSTOM: LoginCustom = {
  frame: "style", position: "style", background: "style", headline: "style", logo_position: "style", logo_size: "style",
  heading: null, message: null, button: null, heading_hidden: false, message_hidden: false, made_for: null,
};
type Choice = "frame" | "position" | "background" | "headline" | "logo_position" | "logo_size";
type Wording = "heading" | "message" | "button";

/** Option labels come from customizer.option.<value>; sizes keep their short letters. */
type Option<K extends Choice> = { value: NonNullable<LoginCustom[K]>; label?: string };
const CONTROLS: { [K in Choice]: Option<K>[] } = {
  frame: [{ value: "style" }, { value: "card" }, { value: "none" }],
  position: [{ value: "style" }, { value: "left" }, { value: "center" }, { value: "right" }],
  background: [{ value: "style" }, { value: "plain" }, { value: "brand" }, { value: "image" }],
  headline: [{ value: "style" }, { value: "show" }, { value: "hide" }],
  logo_position: [{ value: "style" }, { value: "top_left" }, { value: "top_center" }, { value: "above_form" }, { value: "hidden" }],
  logo_size: [{ value: "style" }, { value: "small", label: "S" }, { value: "medium", label: "M" }, { value: "large", label: "L" }, { value: "xlarge", label: "XL" }],
};

// The placeholders are the sign-in page's own defaults (login.heading and so on).
const WORDING: { key: Wording; max: number; hide?: "heading_hidden" | "message_hidden" }[] = [
  { key: "heading", max: 80, hide: "heading_hidden" },
  { key: "message", max: 160, hide: "message_hidden" },
  { key: "button", max: 30 },
];

/** Settings > Appearance: adjust the chosen sign-in style, with a live preview. */
export function LoginCustomizer({ branding, layout, custom, onChange, onBranding, canEdit }: {
  branding: Branding; layout: LoginLayout; custom: LoginCustom; onChange: (c: LoginCustom) => void; onBranding: (b: Branding) => void; canEdit: boolean;
}) {
  const t = useT();
  const changed = Object.entries(custom).some(([k, v]) => k !== "made_for" && v !== "style" && v !== null && v !== "" && v !== undefined && v !== false);
  const text = loginText({ platform_name: branding.platform_name, login_custom: custom }, t);
  return (
    <Card title={t("customizer.title")} actions={changed && canEdit ? (
      <button type="button" onClick={() => onChange(NO_CUSTOM)} className="text-xs font-medium text-slate-500 hover:text-slate-800">{t("customizer.reset")}</button>
    ) : undefined}>
      <p className="-mt-1 mb-5 text-sm text-slate-500">{t("customizer.intro")}</p>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="space-y-5">
          {(Object.keys(CONTROLS) as Choice[]).map((key) => (
            <Segmented key={key} label={t(`customizer.controls.${key}`)}
              options={(CONTROLS[key] as Option<typeof key>[]).map((o) => ({ value: o.value, label: o.label ?? t(`customizer.option.${o.value}`) }))} value={custom[key] ?? "style"} disabled={!canEdit}
              onChange={(v) => onChange({ ...custom, [key]: v })} />
          ))}
          <div className="space-y-3 rounded-xl border border-slate-200 p-3">
            <p className="text-sm font-medium text-slate-700">{t("customizer.wording")}</p>
            {WORDING.map((w) => {
              const hidden = w.hide ? !!custom[w.hide] : false;
              return (
                <Field key={w.key} label={t(`customizer.wordingLabel.${w.key}`)} name={`login_${w.key}`} maxLength={w.max}
                  placeholder={hidden ? t("customizer.hiddenPlaceholder") : t(`login.${w.key}`)}
                  disabled={!canEdit || hidden} value={hidden ? "" : custom[w.key] ?? ""} onChange={(e) => onChange({ ...custom, [w.key]: e.target.value || null })}
                  aside={w.hide && (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
                      <input type="checkbox" name={w.hide} className="h-3.5 w-3.5" checked={hidden} disabled={!canEdit}
                        onChange={(e) => onChange({ ...custom, [w.hide!]: e.target.checked })} />
                      {t("customizer.hide")}
                    </label>
                  )} />
              );
            })}
            <p className="text-xs text-slate-500">{t("customizer.wordingHint", { token: "{name}" })}</p>
          </div>
          {custom.background === "image" && <BackgroundImage branding={branding} canEdit={canEdit} onBranding={onBranding} />}
        </div>
        <Preview>
          <AuthLayout contained branding={branding} layout={layout} custom={changed ? custom : null} title={text.heading} subtitle={text.message}>
            <SampleForm button={text.button} />
          </AuthLayout>
        </Preview>
      </div>
    </Card>
  );
}

function Segmented<V extends string>({ label, options, value, onChange, disabled }: {
  label: string; options: { value: V; label: string }[]; value: V; onChange: (v: V) => void; disabled?: boolean;
}) {
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-slate-700">{label}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} onClick={() => onChange(o.value)}
            className={cx("flex-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed",
              value === o.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function BackgroundImage({ branding, canEdit, onBranding }: { branding: Branding; canEdit: boolean; onBranding: (b: Branding) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const kind = "login-background";
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return call(api.POST("/api/v1/branding/{kind}", { params: { path: { kind } }, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: onBranding,
  });
  const remove = useMutation({ mutationFn: () => call(api.DELETE("/api/v1/branding/{kind}", { params: { path: { kind } } })), onSuccess: onBranding });
  const url = branding.login_bg_url;
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="flex items-center gap-3">
        <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-dashed border-slate-300 bg-slate-50 bg-cover bg-center"
          style={url ? { backgroundImage: `url(${url})` } : undefined} />
        <div className="min-w-0 flex-1 text-xs text-slate-500">
          {url ? t("customizer.photoUsed") : t("customizer.photoHint")}
        </div>
      </div>
      {canEdit && (
        <div className="mt-3 flex gap-2">
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
          <Button variant="secondary" busy={upload.isPending} onClick={() => input.current?.click()}><ImagePlus className="h-4 w-4" />{url ? t("customizer.replace") : t("customizer.uploadPhoto")}</Button>
          {url && <Button variant="secondary" busy={remove.isPending} onClick={() => remove.mutate()}><Trash2 className="h-4 w-4" />{t("common.remove")}</Button>}
        </div>
      )}
      {(upload.error ?? remove.error) && <div className="mt-3"><Alert>{(upload.error ?? remove.error)?.message}</Alert></div>}
    </div>
  );
}

/** The sign-in page drawn at desktop size and scaled down to fit. */
function Preview({ children }: { children: ReactNode }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const W = 1280, H = 800;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / W));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 shadow-sm">
      <div className="flex items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2">
        {["bg-red-300", "bg-amber-300", "bg-emerald-300"].map((c) => <span key={c} className={cx("h-2 w-2 rounded-full", c)} />)}
        <span className="ml-2 text-[0.7rem] text-slate-400">{t("customizer.previewLabel")}</span>
      </div>
      <div ref={box} className="relative w-full overflow-hidden" style={{ height: H * scale }}>
        <div aria-hidden className="pointer-events-none absolute left-0 top-0 origin-top-left" style={{ width: W, height: H, transform: `scale(${scale})` }}>
          <div className="h-full overflow-hidden">{children}</div>
        </div>
      </div>
    </div>
  );
}

function SampleForm({ button }: { button: string }) {
  const t = useT();
  return (
    <div className="space-y-4">
      {(["email", "password"] as const).map((l) => (
        <div key={l}>
          <p className="mb-1.5 text-sm font-medium text-slate-700">{t(`login.${l}`)}</p>
          <input readOnly tabIndex={-1} className="block h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900" placeholder={l === "email" ? t("login.emailPlaceholder") : "••••••••••••"} />
        </div>
      ))}
      <div className="btn-primary flex h-11 items-center justify-center rounded-xl text-sm font-medium text-white">{button}</div>
    </div>
  );
}
