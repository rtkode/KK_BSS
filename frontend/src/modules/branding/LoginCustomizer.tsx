import { useMutation } from "@tanstack/react-query";
import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, call, type Branding, type Schemas } from "@/api/client";
import type { LoginLayout } from "@/app/themes";
import { AuthLayout } from "@/modules/auth/AuthShell";
import { loginText } from "@/modules/auth/LoginPage";
import { Alert, Button, Card, Field, cx } from "@/ui";

export type LoginCustom = Schemas["LoginCustom"];
export const NO_CUSTOM: LoginCustom = {
  frame: "style", position: "style", background: "style", headline: "style", logo_position: "style", logo_size: "style",
  heading: null, message: null, button: null, heading_hidden: false, message_hidden: false,
};
type Choice = "frame" | "position" | "background" | "headline" | "logo_position" | "logo_size";
type Wording = "heading" | "message" | "button";

type Option<K extends Choice> = { value: NonNullable<LoginCustom[K]>; label: string };
const CONTROLS: { [K in Choice]: { label: string; options: Option<K>[] } } = {
  frame: { label: "Form", options: [{ value: "style", label: "As the style" }, { value: "card", label: "In a box" }, { value: "none", label: "No box" }] },
  position: { label: "Position", options: [{ value: "style", label: "As the style" }, { value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }] },
  background: { label: "Background", options: [{ value: "style", label: "As the style" }, { value: "plain", label: "Plain" }, { value: "brand", label: "Brand colour" }, { value: "image", label: "Your photo" }] },
  headline: { label: "Headline", options: [{ value: "style", label: "As the style" }, { value: "show", label: "Show" }, { value: "hide", label: "Hide" }] },
  logo_position: { label: "Logo placement", options: [{ value: "style", label: "As the style" }, { value: "top_left", label: "Top left" }, { value: "top_center", label: "Top centre" }, { value: "above_form", label: "Above form" }, { value: "hidden", label: "Hide" }] },
  logo_size: { label: "Logo size", options: [{ value: "style", label: "As the style" }, { value: "small", label: "S" }, { value: "medium", label: "M" }, { value: "large", label: "L" }, { value: "xlarge", label: "XL" }] },
};

const WORDING: { key: Wording; label: string; placeholder: string; max: number; hide?: "heading_hidden" | "message_hidden" }[] = [
  { key: "heading", label: "Heading", placeholder: "Welcome back", max: 80, hide: "heading_hidden" },
  { key: "message", label: "Line under the heading", placeholder: "Sign in to {name} with your work email.", max: 160, hide: "message_hidden" },
  { key: "button", label: "Button", placeholder: "Continue", max: 30 },
];

/** Settings > Appearance: adjust the chosen sign-in style, with a live preview. */
export function LoginCustomizer({ branding, layout, custom, onChange, onBranding, canEdit }: {
  branding: Branding; layout: LoginLayout; custom: LoginCustom; onChange: (c: LoginCustom) => void; onBranding: (b: Branding) => void; canEdit: boolean;
}) {
  const changed = Object.values(custom).some((v) => v !== "style" && v !== null && v !== "" && v !== undefined && v !== false);
  const text = loginText({ platform_name: branding.platform_name, login_custom: custom });
  return (
    <Card title="Customize the sign-in page" actions={changed && canEdit ? (
      <button type="button" onClick={() => onChange(NO_CUSTOM)} className="text-xs font-medium text-slate-500 hover:text-slate-800">Reset to the style</button>
    ) : undefined}>
      <p className="-mt-1 mb-5 text-sm text-slate-500">Start from the style above, then change what you don't like. The preview updates as you go.</p>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="space-y-5">
          {(Object.keys(CONTROLS) as Choice[]).map((key) => (
            <Segmented key={key} label={CONTROLS[key].label} options={CONTROLS[key].options as Option<typeof key>[]} value={custom[key] ?? "style"} disabled={!canEdit}
              onChange={(v) => onChange({ ...custom, [key]: v })} />
          ))}
          <div className="space-y-3 rounded-xl border border-slate-200 p-3">
            <p className="text-sm font-medium text-slate-700">Wording</p>
            {WORDING.map((w) => {
              const hidden = w.hide ? !!custom[w.hide] : false;
              return (
                <Field key={w.key} label={w.label} name={`login_${w.key}`} maxLength={w.max} placeholder={hidden ? "Hidden on the sign-in page" : w.placeholder}
                  disabled={!canEdit || hidden} value={hidden ? "" : custom[w.key] ?? ""} onChange={(e) => onChange({ ...custom, [w.key]: e.target.value || null })}
                  aside={w.hide && (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
                      <input type="checkbox" name={w.hide} className="h-3.5 w-3.5" checked={hidden} disabled={!canEdit}
                        onChange={(e) => onChange({ ...custom, [w.hide!]: e.target.checked })} />
                      Hide
                    </label>
                  )} />
              );
            })}
            <p className="text-xs text-slate-500">Leave a box empty to keep the default. Type {"{name}"} to insert your platform name. The button can't be hidden, it's needed to sign in.</p>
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
          {url ? "Your photo is used behind the form, slightly darkened so text stays readable." : "Upload a wide photo (PNG, JPG or WebP, up to 4 MB). Until then the brand colour is used."}
        </div>
      </div>
      {canEdit && (
        <div className="mt-3 flex gap-2">
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
          <Button variant="secondary" busy={upload.isPending} onClick={() => input.current?.click()}><ImagePlus className="h-4 w-4" />{url ? "Replace" : "Upload photo"}</Button>
          {url && <Button variant="secondary" busy={remove.isPending} onClick={() => remove.mutate()}><Trash2 className="h-4 w-4" />Remove</Button>}
        </div>
      )}
      {(upload.error ?? remove.error) && <div className="mt-3"><Alert>{(upload.error ?? remove.error)?.message}</Alert></div>}
    </div>
  );
}

/** The sign-in page drawn at desktop size and scaled down to fit. */
function Preview({ children }: { children: ReactNode }) {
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
        <span className="ml-2 text-[0.7rem] text-slate-400">Sign-in page preview</span>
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
  return (
    <div className="space-y-4">
      {["Email", "Password"].map((l) => (
        <div key={l}>
          <p className="mb-1.5 text-sm font-medium text-slate-700">{l}</p>
          <input readOnly tabIndex={-1} className="block h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900" placeholder={l === "Email" ? "you@company.com" : "••••••••••••"} />
        </div>
      ))}
      <div className="btn-primary flex h-11 items-center justify-center rounded-xl text-sm font-medium text-white">{button}</div>
    </div>
  );
}
