import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, call, type Branding } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys, useMe } from "@/app/queries";
import { LOGIN_LAYOUTS, THEMES, loginLayoutFor, themeDef, useThemePreview, type LoginLayout, type ThemeDef, type ThemeId } from "@/app/themes";
import { Alert, Button, Card, Spinner, cx } from "@/ui";

/** Settings > Appearance: pick a theme and how the sign-in page is laid out. */
export function AppearancePage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const canEdit = !!me?.permissions.includes("branding.manage");
  const branding = useQuery({ queryKey: keys.branding, queryFn: () => call(api.GET("/api/v1/branding")) });
  const preview = useThemePreview();

  const [theme, setTheme] = useState<ThemeId | null>(null);
  // null = follow the theme's own sign-in layout.
  const [layout, setLayout] = useState<LoginLayout | null | undefined>(undefined);
  useEffect(() => {
    if (branding.data && theme === null) {
      setTheme(themeDef(branding.data.theme).id);
      setLayout(branding.data.login_layout ?? null);
    }
  }, [branding.data, theme]);

  // Try the chosen theme on the whole screen; drop the trial when leaving the page.
  useEffect(() => { preview(theme); }, [theme, preview]);
  useEffect(() => () => preview(null), [preview]);

  const save = useMutation({
    mutationFn: (body: { theme: ThemeId; login_layout: LoginLayout | null }) => call(api.PUT("/api/v1/branding/appearance", { body })),
    onSuccess: (b: Branding) => {
      qc.setQueryData(keys.branding, b);
      qc.setQueryData(keys.currentBranding, b);
      qc.invalidateQueries({ queryKey: keys.publicBranding });
    },
  });

  if (branding.isPending || theme === null || layout === undefined) return <Spinner />;
  if (branding.error) return <Alert>{branding.error.message}</Alert>;

  const effective = loginLayoutFor(theme, layout);
  const dirty = theme !== themeDef(branding.data.theme).id || layout !== (branding.data.login_layout ?? null);

  return (
    <>
      <PageHeader
        title="Appearance"
        subtitle={`Choose how ${me?.tenant_name ?? "your account"} looks for everyone who signs in. Click a theme to try it here, then save.`}
        actions={canEdit ? (
          <>
            {dirty && <Button variant="secondary" onClick={() => { setTheme(themeDef(branding.data.theme).id); setLayout(branding.data.login_layout ?? null); }}>Discard</Button>}
            <Button busy={save.isPending} disabled={!dirty} onClick={() => save.mutate({ theme, login_layout: layout })}>Save appearance</Button>
          </>
        ) : undefined}
      />
      {save.error && <div className="mb-4"><Alert>{save.error.message}</Alert></div>}
      {save.isSuccess && !dirty && <div className="mb-4"><Alert tone="success">Appearance saved. The sign-in page now uses it too.</Alert></div>}

      <Card title="Theme">
        <div role="radiogroup" aria-label="Theme" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {THEMES.map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} disabled={!canEdit}
              onClick={() => setTheme(t.id)}
              className={cx(
                "group rounded-xl border bg-white p-3 text-left transition disabled:cursor-default",
                theme === t.id ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300",
              )}>
              <ThemeThumb t={t} />
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="font-medium text-slate-900">{t.name}</span>
                {themeDef(branding.data.theme).id === t.id && <span className="text-[0.7rem] font-medium uppercase tracking-wider text-slate-400">Current</span>}
              </div>
              <p className="mt-1 text-xs leading-snug text-slate-500">{t.description}</p>
            </button>
          ))}
        </div>
      </Card>

      <div className="mt-6">
        <Card title="Sign-in page">
          <p className="-mt-1 mb-4 text-sm text-slate-500">
            Each theme comes with a suggested layout. Pick one to use it whatever the theme.
          </p>
          <div role="radiogroup" aria-label="Sign-in layout" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <LayoutOption selected={layout === null} disabled={!canEdit} onClick={() => setLayout(null)}
              name="Theme default" description={`${themeDef(theme).name} uses “${LOGIN_LAYOUTS.find((l) => l.id === themeDef(theme).login)?.name}”.`}>
              <LayoutThumb layout={themeDef(theme).login} />
            </LayoutOption>
            {LOGIN_LAYOUTS.map((l) => (
              <LayoutOption key={l.id} selected={layout === l.id} disabled={!canEdit} onClick={() => setLayout(l.id)} name={l.name} description={l.description}>
                <LayoutThumb layout={l.id} />
              </LayoutOption>
            ))}
          </div>
          <p className="mt-4 text-xs text-slate-500">
            In effect: <span className="font-medium text-slate-700">{LOGIN_LAYOUTS.find((l) => l.id === effective)?.name}</span>.
            The headline and tagline come from Settings › Branding.
          </p>
        </Card>
      </div>
    </>
  );
}

function LayoutOption({ selected, disabled, onClick, name, description, children }: {
  selected: boolean; disabled: boolean; onClick: () => void; name: string; description: string; children: React.ReactNode;
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onClick}
      className={cx(
        "rounded-xl border bg-white p-3 text-left transition disabled:cursor-default",
        selected ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300",
      )}>
      {children}
      <p className="mt-3 text-sm font-medium text-slate-900">{name}</p>
      <p className="mt-0.5 text-xs leading-snug text-slate-500">{description}</p>
    </button>
  );
}

/** A tiny drawing of the admin screen in a theme's own colours. */
function ThemeThumb({ t }: { t: ThemeDef }) {
  const p = t.preview;
  const r = Math.min(p.radius, 8);
  const bar = (w: string, c: string, h = 4) => <div style={{ width: w, height: h, background: c, borderRadius: 2 }} />;
  const content = (
    <div className="flex flex-1 flex-col gap-2 p-3">
      <div style={{ fontFamily: p.font, color: p.ink, fontSize: 13, fontWeight: t.id === "modern" || t.id === "minimal" ? 600 : 400, lineHeight: 1 }}>Dashboard</div>
      <div className="grid grid-cols-3 gap-1.5">
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ background: p.surface, border: `1px solid ${p.line}`, borderRadius: r, padding: 6 }} className="space-y-1">
            {bar("60%", p.muted, 3)}
            {bar("40%", p.ink, 5)}
          </div>
        ))}
      </div>
      <div style={{ background: p.surface, border: `1px solid ${p.line}`, borderRadius: r, padding: 6 }} className="space-y-1.5">
        {bar("80%", p.line)}{bar("65%", p.line)}{bar("72%", p.line)}
      </div>
    </div>
  );
  return (
    <div aria-hidden className="flex h-32 overflow-hidden rounded-lg border border-slate-200" style={{ background: p.paper }}>
      {t.nav === "topbar" ? (
        <div className="flex flex-1 flex-col">
          <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: `1px solid ${p.line}`, background: p.nav }}>
            <div style={{ width: 10, height: 10, borderRadius: 3, background: p.ink }} />
            {bar("18px", p.ink, 3)}{bar("16px", p.navInk, 3)}{bar("20px", p.navInk, 3)}{bar("14px", p.navInk, 3)}
          </div>
          {content}
        </div>
      ) : (
        <>
          <div className="flex w-14 shrink-0 flex-col gap-1.5 p-2" style={{ background: p.nav, borderRight: `1px solid ${t.nav === "sidebar-dark" ? p.nav : p.line}` }}>
            <div style={{ width: 12, height: 12, borderRadius: 3, background: t.nav === "sidebar-dark" ? p.navInk : p.ink }} className="mb-1" />
            {[70, 55, 80, 60, 50].map((w, i) => (
              <div key={i} style={{ width: `${w}%`, height: 3, borderRadius: 2, background: p.navInk, opacity: i === 0 ? 1 : 0.55 }} />
            ))}
          </div>
          {content}
        </>
      )}
    </div>
  );
}

function LayoutThumb({ layout }: { layout: LoginLayout }) {
  const formCol = (
    <div className="flex flex-1 flex-col justify-center gap-1 px-2">
      <div className="h-1.5 w-8 rounded-sm bg-slate-700" />
      <div className="h-2.5 w-full rounded-sm border border-slate-300 bg-white" />
      <div className="h-2.5 w-full rounded-sm border border-slate-300 bg-white" />
      <div className="h-2.5 w-full rounded-sm bg-brand" />
    </div>
  );
  const panel = <div className="m-1 flex-1 rounded-md bg-ink" />;
  return (
    <div aria-hidden className="flex h-20 overflow-hidden rounded-lg border border-slate-200 bg-paper">
      {layout === "centered" ? (
        <div className="flex flex-1 items-center justify-center bg-slate-50">
          <div className="w-16 rounded-md border border-slate-200 bg-white py-2 shadow-sm">{formCol}</div>
        </div>
      ) : layout === "split" ? <>{formCol}{panel}</> : <>{panel}{formCol}</>}
    </div>
  );
}
