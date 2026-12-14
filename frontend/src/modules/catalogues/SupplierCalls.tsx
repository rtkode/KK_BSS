import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check as CheckIcon, Copy, Send } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { api, call } from "@/api/client";
import type { components } from "@/api/schema";
import { useT } from "@/i18n";
import { Alert, Button, Card, Modal, Spinner, cx } from "@/ui";
import { Flag } from "@/modules/geo/geo";

type Body = components["schemas"]["CatalogueIn"];
type Out = components["schemas"]["SupplierCallsOut"];
type Call = components["schemas"]["SupplierCallOut"];
export type SupplierCallsRun = Out;

/** Roamability zones already made per country (same supplier + reseller id), by ISO2. */
export type Zones = Record<string, { zone_id: string; zone_name?: string | null }>;
export const ZonesContext = createContext<Zones>({});

export function useSupplierZones(tenantId: string | undefined, supplierId: string | null | undefined, on: boolean): Zones {
  const q = useQuery({
    queryKey: ["catalogues", "supplier-zones", tenantId ?? "", supplierId ?? ""],
    enabled: on && !!tenantId && !!supplierId,
    queryFn: () => call(api.GET("/api/v1/catalogues/supplier-zones", { params: { query: { tenant_id: tenantId!, supplier_id: supplierId! } } })),
    staleTime: 30_000,
  });
  return Object.fromEntries((q.data ?? []).map((z) => [z.country, { zone_id: z.zone_id, zone_name: z.zone_name }]));
}

/** A small tag beside a country: the zone already made for it at the supplier (reused, so only
 *  the package calls are made for this catalogue). */
export function ZoneTag({ iso }: { iso: string }) {
  const t = useT();
  const z = useContext(ZonesContext)[iso];
  if (!z) return null;
  return (
    <span title={t("catalogues.apiCalls.zoneTagHint", { name: z.zone_name ?? z.zone_id })} data-testid={`zone-tag-${iso}`}
      className="shrink-0 rounded-full bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-800 ring-1 ring-sky-200">
      {t("catalogues.apiCalls.zoneTag", { id: z.zone_id })}
    </span>
  );
}

/** After a save: the supplier calls that were made, with what each got back and the id kept. */
export function SupplierCallsResult({ out, onClose }: { out: Out; onClose: () => void }) {
  const t = useT();
  const n = (s: string) => out.calls.filter((c) => c.status === s).length;
  const failed = n("failed") + n("skipped");
  return (
    <Modal title={t("catalogues.apiCalls.resultTitle")} onClose={onClose} wide="xl">
      <div className={cx("mb-4 flex items-start gap-2 rounded-xl px-3 py-2 text-sm ring-1", failed ? "bg-amber-50 text-amber-900 ring-amber-200" : "bg-emerald-50 text-emerald-900 ring-emerald-200")} data-testid="supplier-calls-summary">
        {failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <CheckIcon className="mt-0.5 size-4 shrink-0" />}
        <span>{t("catalogues.apiCalls.resultSummary", { made: n("made"), exists: n("exists"), failed: n("failed"), skipped: n("skipped") })}{failed ? ` ${t("catalogues.apiCalls.resultAgain")}` : ""}</span>
      </div>
      <Calls out={out} />
      <div className="mt-5 flex justify-end">
        <Button onClick={onClose}>{t("common.close")}</Button>
      </div>
    </Modal>
  );
}

/** Review step: the supplier API calls this catalogue needs, opened in a popup. */
export function SupplierCallsCard({ body, tenantId, catalogueId, supplier }: {
  body: () => Body; tenantId: string; catalogueId: string | null; supplier: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <div className="-mt-1 flex flex-wrap items-center justify-between gap-3" data-testid="supplier-calls-card">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">{t("catalogues.apiCalls.title")}</p>
          <p className="text-sm text-slate-500">{t("catalogues.apiCalls.hint", { supplier })}</p>
        </div>
        <Button variant="secondary" onClick={() => setOpen(true)} data-testid="supplier-calls-open">
          <Send className="size-4" />{t("catalogues.apiCalls.open")}
        </Button>
      </div>
      {open && <SupplierCallsDialog body={body()} tenantId={tenantId} catalogueId={catalogueId} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function SupplierCallsDialog({ body, tenantId, catalogueId, onClose }: { body: Body; tenantId: string; catalogueId: string | null; onClose: () => void }) {
  const t = useT();
  const load = useMutation({
    mutationFn: () => call(api.POST("/api/v1/catalogues/supplier-calls/preview", {
      params: { query: catalogueId ? { catalogue_id: catalogueId } : { tenant_id: tenantId } }, body,
    })),
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load.mutate(); }, []);
  const out = load.data;
  return (
    <Modal title={t("catalogues.apiCalls.title")} onClose={onClose} wide="xl">
      {load.isPending && <Spinner />}
      {load.error && <Alert>{load.error.message}</Alert>}
      {out && <Calls out={out} />}
      <div className="mt-5 flex items-center justify-between gap-3">
        <p className="text-xs text-slate-500">{t("catalogues.apiCalls.notSent")}</p>
        <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
      </div>
    </Modal>
  );
}

function Calls({ out }: { out: Out }) {
  const t = useT();
  const zones = out.calls.filter((c) => c.kind === "zone").length;
  const packages = out.calls.length - zones;
  const [copied, setCopied] = useState(false);
  const all = () => {
    const text = out.calls.map((c) => `#${c.step} ${c.method} ${c.url}\n${JSON.stringify(c.body, null, 2)}`).join("\n\n");
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return (
    <div className="space-y-4" data-testid="supplier-calls">
      <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label={t("catalogues.apiCalls.supplier")} value={out.supplier_name ?? "—"} sub={out.connection ?? t("catalogues.apiCalls.noConnection")} />
        <Fact label={t("catalogues.apiCalls.reseller")} value={out.reseller_id ?? "—"} />
        <Fact label={t("catalogues.apiCalls.count")} value={t("catalogues.apiCalls.countValue", { total: out.calls.length, zones, packages })} />
        <Fact label={t("catalogues.apiCalls.rules")} value={`1 GB = ${out.data_bytes_per_gb.toLocaleString()} B`} sub={t("catalogues.apiCalls.destination", { id: out.destination_zone_id })} />
      </div>
      {out.problems.map((p) => (
        <div key={p} className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />{p}
        </div>
      ))}
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-slate-600">{t("catalogues.apiCalls.order")}</p>
        <Button variant="secondary" onClick={all}>{copied ? <CheckIcon className="size-4" /> : <Copy className="size-4" />}{t("catalogues.apiCalls.copyAll")}</Button>
      </div>
      <ol className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
        {out.calls.map((c) => <CallRow key={c.step} c={c} />)}
      </ol>
      {out.skipped.length > 0 && (
        <details className="text-sm text-slate-600">
          <summary className="cursor-pointer">{t("catalogues.apiCalls.skipped", { count: out.skipped.length })}</summary>
          <ul className="mt-1 list-disc pl-5 text-xs">{out.skipped.map((s) => <li key={s}>{s}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  made: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  exists: "bg-slate-50 text-slate-700 ring-slate-200",
  failed: "bg-red-50 text-red-700 ring-red-200",
  skipped: "bg-amber-50 text-amber-800 ring-amber-200",
};

function Fact({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="truncate font-semibold text-slate-900">{value}</p>
      {sub && <p className="truncate text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

function CallRow({ c }: { c: Call }) {
  const t = useT();
  const zone = c.kind === "zone";
  return (
    <li className={cx("rounded-xl ring-1", c.problems.length ? "ring-amber-300" : "ring-slate-200")} data-testid="supplier-call">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2">
        <span className="flex size-6 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white tabular-nums">{c.step}</span>
        <span className={cx("rounded-md px-1.5 py-0.5 text-[11px] font-semibold", zone ? "bg-sky-100 text-sky-800" : "bg-violet-100 text-violet-800")}>
          {zone ? t("catalogues.apiCalls.zone") : t("catalogues.apiCalls.package")}
        </span>
        <Flag iso2={c.country} className="h-3 w-4 rounded-[2px]" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{c.label}</span>
        {c.depends_on != null && <span className="text-xs text-slate-500">{t("catalogues.apiCalls.uses", { n: c.depends_on })}</span>}
        {c.shared_from && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs text-sky-800 ring-1 ring-sky-200">{t("catalogues.apiCalls.reused", { name: c.shared_from })}</span>}
        {c.status === "planned" && c.existing_id && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800 ring-1 ring-emerald-200">{t("catalogues.apiCalls.exists", { id: c.existing_id })}</span>}
        {c.status !== "planned" && (
          <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium ring-1", STATUS_TONE[c.status] ?? STATUS_TONE.skipped)} data-testid="supplier-call-status">
            {t(`catalogues.apiCalls.status.${c.status}`)}{c.http_status ? ` · HTTP ${c.http_status}` : ""}
          </span>
        )}
      </div>
      <div className="px-3 py-2">
        {c.shared_from ? (
          <p className="text-sm text-slate-600">{t("catalogues.apiCalls.reusedNote", { id: c.existing_id ?? "", name: c.shared_from })}</p>
        ) : (
          <>
            <p className="font-mono text-xs text-slate-700"><span className="font-semibold">{c.method}</span> {c.url}</p>
            <p className="font-mono text-xs text-slate-500">{Object.entries(c.headers).map(([k, v]) => `${k}: ${v}`).join("  ·  ")}</p>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-950 p-3 text-xs leading-relaxed text-slate-100">{JSON.stringify(c.body, null, 2)}</pre>
          </>
        )}
        {c.problems.map((p) => <p key={p} className="mt-1 flex items-center gap-1.5 text-xs text-amber-800"><AlertTriangle className="size-3.5" />{p}</p>)}
        {c.status !== "planned" && c.status !== "exists" && c.response != null && (
          <>
            <p className="mt-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">{t("catalogues.apiCalls.response")}</p>
            <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-100 p-3 text-xs leading-relaxed text-slate-800 ring-1 ring-slate-200">{typeof c.response === "string" ? c.response : JSON.stringify(c.response, null, 2)}</pre>
          </>
        )}
        {c.saved_id && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-xs text-emerald-900 ring-1 ring-emerald-200" data-testid="supplier-call-saved">
            <CheckIcon className="size-3.5" />{t(c.status === "exists" ? "catalogues.apiCalls.keptBefore" : "catalogues.apiCalls.saved", { what: c.kind === "zone" ? t("catalogues.apiCalls.zoneId") : t("catalogues.apiCalls.packageId"), id: c.saved_id })}
          </p>
        )}
        {c.error && <p className="mt-2 flex items-start gap-1.5 text-xs text-red-700"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{c.error}</p>}
      </div>
    </li>
  );
}
