import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check as CheckIcon, CircleDashed, Copy, Globe, Lock, RefreshCw, Server, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, call } from "@/api/client";
import type { components } from "@/api/schema";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Modal, cx, fmtDate } from "@/ui";
import { shopKeys, type Storefront } from "./storefronts";

type DomainOut = components["schemas"]["DomainOut"];
type Status = DomainOut["status"];

const TONE: Record<Status, "slate" | "amber" | "blue" | "green"> = { not_set: "slate", waiting: "amber", pointing: "blue", connected: "green" };

export function DomainBadge({ status }: { status: string | null | undefined }) {
  const t = useT();
  const s = (status ?? "waiting") as Status;
  return <Badge tone={TONE[s] ?? "slate"}>{t(`storefronts.dom.status.${s}`)}</Badge>;
}

/** The "Own domain" row on the shop's Name and address card: the domain and its state, and the
 *  button that opens the window to connect one bought elsewhere. */
export function DomainRow({ s, tenantId }: { s: Storefront; tenantId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <span className="block text-sm font-medium text-slate-700">{t("storefronts.domain")}</span>
      <div className="mt-1.5 flex min-h-10 flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2">
        {s.domain ? (
          <>
            <Globe className="size-4 shrink-0 text-slate-400" />
            <span className="min-w-0 truncate font-mono text-sm text-slate-800">{s.domain}</span>
            <DomainBadge status={s.domain_status} />
          </>
        ) : <span className="text-sm text-slate-500">{t("storefronts.dom.none")}</span>}
        <Button variant="secondary" className="ml-auto !py-1 text-xs" onClick={() => setOpen(true)}>
          {s.domain ? t("storefronts.dom.manage") : t("storefronts.dom.connect")}
        </Button>
      </div>
      <p className="mt-1 text-xs text-slate-500">{t("storefronts.dom.rowHint")}</p>
      {open && <DomainDialog tenantId={tenantId} onClose={() => setOpen(false)} />}
    </div>
  );
}

const domainKey = (tenantId: string, typed: string) => ["storefront-domain", tenantId, typed] as const;

/** Connect a domain bought from another company: type it, add the DNS records shown at the
 *  registrar, then check it. */
export function DomainDialog({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const base = useQuery({
    queryKey: domainKey(tenantId, ""),
    queryFn: () => call(api.GET("/api/v1/storefronts/{tenant_id}/domain", { params: { path: { tenant_id: tenantId } } })),
  });
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? base.data?.domain ?? "";
  const clean = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  // Records for the domain being typed (nothing saved), after a short pause.
  const [asked, setAsked] = useState("");
  useEffect(() => { const h = window.setTimeout(() => setAsked(clean), 350); return () => window.clearTimeout(h); }, [clean]);
  const preview = useQuery({
    queryKey: domainKey(tenantId, asked),
    enabled: !!asked && asked !== base.data?.domain,
    queryFn: () => call(api.GET("/api/v1/storefronts/{tenant_id}/domain", { params: { path: { tenant_id: tenantId }, query: { domain: asked } } })),
  });
  const [result, setResult] = useState<DomainOut | null>(null);

  const refreshShop = () => {
    void qc.invalidateQueries({ queryKey: shopKeys.one(tenantId) });
    void qc.invalidateQueries({ queryKey: shopKeys.accounts });
  };
  const save = useMutation({
    mutationFn: (domain: string | null) => call(api.PUT("/api/v1/storefronts/{tenant_id}/domain", { params: { path: { tenant_id: tenantId } }, body: { domain } })),
    onSuccess: (d) => { qc.setQueryData(domainKey(tenantId, ""), d); setTyped(null); setResult(null); refreshShop(); },
  });
  const check = useMutation({
    mutationFn: () => call(api.POST("/api/v1/storefronts/{tenant_id}/domain/check", { params: { path: { tenant_id: tenantId } } })),
    onSuccess: (d) => { qc.setQueryData(domainKey(tenantId, ""), d); setResult(d); refreshShop(); },
  });

  const d = base.data;
  const changed = !!d && clean !== (d.domain ?? "");
  const shown: DomainOut | undefined = changed ? (clean ? preview.data : undefined) : (result ?? d);
  const edit = !!d?.can_manage;

  return (
    <Modal title={t("storefronts.dom.title")} onClose={onClose} wide>
      {base.error ? <Alert>{base.error.message}</Alert> : !d ? <p className="text-sm text-slate-500">…</p> : (
        <div className="space-y-6">
          <p className="text-sm text-slate-600">{t("storefronts.dom.intro")}</p>

          <Section n={1} title={t("storefronts.dom.step1")}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field label={t("storefronts.dom.domainLabel")} placeholder="shop.example.com" value={value} disabled={!edit} maxLength={253}
                  hint={t("storefronts.dom.domainHint")} onChange={(e) => setTyped(e.target.value)} />
              </div>
              {edit && changed && (
                <Button className="mb-6" disabled={!clean} busy={save.isPending} onClick={() => save.mutate(clean)}>{t("storefronts.dom.save")}</Button>
              )}
            </div>
            {save.error && <p className="mt-1 text-sm text-red-700">{save.error.message}</p>}
          </Section>

          <Section n={2} title={t("storefronts.dom.step2")}>
            {!shown || shown.records.length === 0 ? (
              <p className="text-sm text-slate-500">{t("storefronts.dom.typeFirst")}</p>
            ) : (
              <>
                <p className="mb-3 text-sm text-slate-600">
                  {t(shown.is_root ? "storefronts.dom.rootHint" : "storefronts.dom.subHint", { root: shown.root ?? "", domain: shown.planned ?? "" })}
                </p>
                <RecordsTable d={shown} />
                {shown.records.some((r) => !r.value) && <div className="mt-3"><Alert>{t("storefronts.dom.noTarget")}</Alert></div>}
                <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-slate-600">
                  <li>{t("storefronts.dom.tipRemove")}</li>
                  <li>{t("storefronts.dom.tipTtl")}</li>
                  <li>{t("storefronts.dom.tipCloudflare")}</li>
                  <li>{t("storefronts.dom.tipWait")}</li>
                </ul>
                <details className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <summary className="cursor-pointer font-medium text-slate-700">{t("storefronts.dom.whereTitle")}</summary>
                  <ul className="mt-2 space-y-1">
                    {(["godaddy", "namecheap", "cloudflare", "squarespace", "hostinger", "other"] as const).map((k) => (
                      <li key={k}><span className="font-medium">{t(`storefronts.dom.where.${k}.name`)}:</span> {t(`storefronts.dom.where.${k}.path`)}</li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </Section>

          <Section n={3} title={t("storefronts.dom.step3")}>
            {!d.domain || changed ? <p className="text-sm text-slate-500">{t("storefronts.dom.saveFirst")}</p> : (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <DomainBadge status={d.status} />
                  {d.checked_at && <span className="text-xs text-slate-500">{t("storefronts.dom.checkedAt", { date: fmtDate(d.checked_at) })}</span>}
                  {edit && (
                    <Button variant="secondary" className="ml-auto" busy={check.isPending} onClick={() => check.mutate()}>
                      <RefreshCw className="size-4" />{t("storefronts.dom.checkNow")}
                    </Button>
                  )}
                </div>
                {check.error && <p className="mt-2 text-sm text-red-700">{check.error.message}</p>}
                {result?.check && <CheckResult d={result} />}
                {!result?.check && d.status === "connected" && (
                  <p className="mt-3 text-sm text-green-700">{t("storefronts.dom.connectedSince", { date: fmtDate(d.connected_at) })}</p>
                )}
              </>
            )}
          </Section>

          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            {edit && d.domain ? (
              <Button variant="secondary" busy={save.isPending && save.variables === null}
                onClick={() => { if (window.confirm(t("storefronts.dom.removeConfirm", { domain: d.domain ?? "" }))) save.mutate(null); }}>
                <Trash2 className="size-4" />{t("storefronts.dom.remove")}
              </Button>
            ) : <span />}
            <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
        <span className="flex size-6 items-center justify-center rounded-full bg-brand/10 text-xs font-bold text-brand">{n}</span>{title}
      </h3>
      <div className="pl-8">{children}</div>
    </section>
  );
}

function RecordsTable({ d }: { d: DomainOut }) {
  const t = useT();
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">{t("storefronts.dom.colType")}</th>
            <th className="px-3 py-2">{t("storefronts.dom.colHost")}</th>
            <th className="px-3 py-2">{t("storefronts.dom.colValue")}</th>
            <th className="px-3 py-2">{t("storefronts.dom.colTtl")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {d.records.map((r) => (
            <tr key={`${r.type}-${r.host}`}>
              <td className="px-3 py-2"><span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold">{r.type}</span></td>
              <td className="px-3 py-2"><CopyText text={r.host} />{!r.required && <span className="ml-2 text-xs text-slate-400">{t("storefronts.dom.optional")}</span>}</td>
              <td className="px-3 py-2">{r.value ? <CopyText text={r.value} /> : <span className="text-slate-400">—</span>}</td>
              <td className="px-3 py-2 text-xs text-slate-500">{t("storefronts.dom.ttlAuto")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CopyText({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <span className="inline-flex items-center gap-1.5">
      <code className="font-mono text-[13px] text-slate-800">{text}</code>
      <button type="button" aria-label={t("common.copy")} title={t("common.copy")} className="text-slate-400 hover:text-slate-700"
        onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); window.setTimeout(() => setDone(false), 1500); }}>
        {done ? <CheckIcon className="size-3.5 text-green-600" /> : <Copy className="size-3.5" />}
      </button>
    </span>
  );
}

function CheckResult({ d }: { d: DomainOut }) {
  const t = useT();
  const c = d.check!;
  const found = c.found_ips.join(", ");
  const expected = c.expected_ips.join(", ") || d.target_host || "—";
  const rows: { ok: boolean | null; icon: React.ReactNode; title: string; text: string }[] = [
    {
      ok: c.dns_ok, icon: <Globe className="size-4" />, title: t("storefronts.dom.chkDns"),
      text: c.dns_ok ? t("storefronts.dom.chkDnsOk", { found })
        : c.message === "not_found" ? t("storefronts.dom.chkDnsNone")
        : t("storefronts.dom.chkDnsElsewhere", { found, expected }),
    },
    {
      ok: c.dns_ok ? c.reaches || c.https : null, icon: <Server className="size-4" />, title: t("storefronts.dom.chkServer"),
      text: !c.dns_ok ? t("storefronts.dom.chkAfterDns") : c.reaches || c.https ? t("storefronts.dom.chkServerOk") : t("storefronts.dom.chkServerNo"),
    },
    {
      ok: c.dns_ok ? c.https : null, icon: <Lock className="size-4" />, title: t("storefronts.dom.chkHttps"),
      text: !c.dns_ok ? t("storefronts.dom.chkAfterDns") : c.https ? t("storefronts.dom.chkHttpsOk") : t("storefronts.dom.chkHttpsNo"),
    },
  ];
  return (
    <ul className="mt-3 space-y-2">
      {rows.map((r) => (
        <li key={r.title} className={cx("flex items-start gap-3 rounded-xl border px-3 py-2.5 text-sm",
          r.ok === true ? "border-green-200 bg-green-50/60" : r.ok === false ? "border-amber-200 bg-amber-50/60" : "border-slate-200 bg-slate-50/60")}>
          <span className={cx("mt-0.5", r.ok === true ? "text-green-600" : r.ok === false ? "text-amber-600" : "text-slate-400")}>
            {r.ok === true ? <CheckIcon className="size-4" /> : r.ok === false ? (r.title === t("storefronts.dom.chkHttps") ? <AlertTriangle className="size-4" /> : <X className="size-4" />) : <CircleDashed className="size-4" />}
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 font-medium text-slate-800">{r.icon}{r.title}</span>
            <span className="block text-slate-600">{r.text}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
