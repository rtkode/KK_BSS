import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Download, Upload } from "lucide-react";
import { useState } from "react";
import { api, ApiError, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Flag } from "@/modules/geo/geo";
import { Alert, Badge, Button, Check, Modal, Select, cx } from "@/ui";
import { FirmConfirm, ROAMING, TERMS, money, termLabel, useMvnoChanged } from "./mvno";

type List = Schemas["MvnoPriceListOut"];
type Row = { action: "new" | "change" | "same"; errors: string[] };
type Supplier = { id: string; name: string };

/** "Import a file": a supplier's packages and roaming rates, checked first and then saved. */
export function PriceListButton({ suppliers, supplier }: { suppliers: Supplier[]; supplier?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Upload className="size-4" />{t("mvno.list.button")}</Button>
      {open && <PriceListDialog suppliers={suppliers} supplier={supplier} onClose={() => setOpen(false)} />}
    </>
  );
}

function PriceListDialog({ suppliers, supplier, onClose }: { suppliers: Supplier[]; supplier?: string; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [sid, setSid] = useState(supplier || (suppliers.length === 1 ? suppliers[0]!.id : ""));
  const [file, setFile] = useState<File | null>(null);
  const [skip, setSkip] = useState(false);
  const [res, setRes] = useState<List | null>(null);
  const [firm, setFirm] = useState(false);
  const send = useMutation({
    mutationFn: (x: { apply: boolean; confirm?: boolean }) => {
      const body = new FormData();
      body.append("file", file!);
      body.append("apply", String(x.apply));
      body.append("skip_errors", String(skip));
      body.append("confirm_live", String(!!x.confirm));
      return call(api.POST("/api/v1/mvno/suppliers/{supplier_id}/import", {
        params: { path: { supplier_id: sid } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
      }));
    },
    onSuccess: (r) => { setRes(r); setFirm(false); if (r.saved) changed(); },
    onError: (e) => setFirm(e instanceof ApiError && e.status === 409),
  });
  const name = suppliers.find((s) => s.id === sid)?.name ?? "";
  const again = () => { setRes(null); send.reset(); };
  if (res?.saved) {
    return (
      <Modal title={t("mvno.list.title")} onClose={onClose}>
        <div className="space-y-4 text-center">
          <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
          <p className="text-4xl font-semibold tabular-nums">{res.changes}</p>
          <p className="text-sm text-slate-600">{t("mvno.list.saved", { count: res.changes })}</p>
          <Button onClick={onClose}>{t("common.done")}</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={t("mvno.list.title")} onClose={onClose} wide="xl">
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("mvno.list.hint")}{" "}
          <a className="inline-flex items-center gap-1 font-medium text-brand" href="/api/v1/mvno/price-list/template"><Download className="size-3.5" />{t("mvno.sims.template")}</a></p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label={t("mvno.supplier")} name="supplier_id" value={sid} onChange={(e) => { setSid(e.target.value); again(); }}
            options={[{ value: "", label: t("mvno.pick") }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
          <label className="block rounded-xl border border-dashed border-slate-300 p-4 text-sm">
            <span className="mb-2 block font-medium text-slate-700">{t("mvno.sims.file")}</span>
            <input type="file" name="file" accept=".csv,.xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); again(); }} />
          </label>
        </div>
        {send.error && !firm && !(send.error instanceof ApiError && send.error.status === 409) && <Alert>{send.error.message}</Alert>}
        {res && <Found d={res} />}
        {res && res.wrong > 0 && res.changes > 0 && <Check label={t("mvno.sims.skipWrong", { count: res.wrong })} checked={skip} onChange={setSkip} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {res ? <Button busy={send.isPending} disabled={!res.changes || (res.wrong > 0 && !skip)} onClick={() => send.mutate({ apply: true })}>{t("mvno.list.save", { count: res.changes })}</Button>
            : <Button busy={send.isPending} disabled={!file || !sid} onClick={() => send.mutate({ apply: false })}>{t("mvno.sims.check")}</Button>}
        </div>
      </div>
      {firm && res && <FirmConfirm title={t("mvno.list.confirmTitle")} intro={t("mvno.list.confirmIntro")} name={name} go={t("common.save")} busy={send.isPending}
        lines={[...res.packages.filter((p) => p.used && p.action === "change" && !p.errors.length).map((p) => p.name),
          ...res.roaming.filter((r) => r.action !== "same" && !r.errors.length).map((r) => `${t("mvno.roaming.tab")}: ${r.country}`)]}
        onConfirm={() => send.mutate({ apply: true, confirm: true })} onClose={() => { setFirm(false); send.reset(); }} />}
    </Modal>
  );
}

function State({ r }: { r: Row }) {
  const t = useT();
  if (r.errors.length) return <span className="text-red-700">{r.errors.join(" ")}</span>;
  return <Badge tone={r.action === "new" ? "green" : r.action === "change" ? "amber" : "slate"}>{t(`mvno.list.${r.action}`)}</Badge>;
}

function Found({ d }: { d: List }) {
  const t = useT();
  const figures = [["changes", d.changes, "text-emerald-700"], ["same", d.good - d.changes, "text-slate-900"], ["wrong", d.wrong, d.wrong ? "text-red-600" : "text-slate-300"]] as const;
  const box = "max-h-64 overflow-auto rounded-xl ring-1 ring-slate-200";
  const head = "sticky top-0 bg-slate-50 text-left text-slate-500";
  const cell = "px-3 py-1.5";
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 text-center">
        {figures.map(([k, n, c]) => (
          <div key={k} className="rounded-xl bg-slate-50 py-3"><p className={cx("text-3xl font-semibold tabular-nums", c)}>{n}</p><p className="text-xs text-slate-500">{t(`mvno.list.count.${k}`)}</p></div>
        ))}
      </div>
      {d.packages.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-slate-800">{t("mvno.packages.tab")}</h3>
          <div className={box}><table className="w-full min-w-[46rem] text-xs">
            <thead className={head}><tr><th className={cell}>{t("mvno.packages.code")}</th><th className={cell}>{t("mvno.packages.name")}</th><th className={cell}>{t("mvno.packages.gives")}</th>
              {TERMS.map((n) => <th key={n} className={cx(cell, "text-right")}>{termLabel(t, n)}</th>)}<th className={cell} /></tr></thead>
            <tbody className="divide-y divide-slate-100">{d.packages.map((p) => (
              <tr key={p.line} className={p.errors.length ? "bg-red-50" : ""}><td className={cx(cell, "font-mono")}>{p.code || "—"}</td><td className={cx(cell, "font-medium")}>{p.name || "—"}</td><td className={cell}>{p.allowance || "—"}</td>
                {TERMS.map((n) => <td key={n} className={cx(cell, "text-right tabular-nums")}>{p.costs[n] ? money(p.costs[n], p.currency) : "—"}</td>)}<td className={cell}><State r={p} /></td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
      {d.roaming.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-slate-800">{t("mvno.roaming.tab")}</h3>
          <div className={box}><table className="w-full min-w-[42rem] text-xs">
            <thead className={head}><tr><th className={cell}>{t("mvno.country")}</th>{ROAMING.map((k) => <th key={k} className={cx(cell, "text-right")}>{t(`mvno.roaming.${k}`)}</th>)}<th className={cell} /></tr></thead>
            <tbody className="divide-y divide-slate-100">{d.roaming.map((r) => (
              <tr key={r.line} className={r.errors.length ? "bg-red-50" : ""}><td className={cx(cell, "font-medium")}><span className="flex items-center gap-2">{r.country_iso2 && <Flag iso2={r.country_iso2} className="h-3 w-4 rounded-[2px]" />}{r.country || "—"}</span></td>
                {ROAMING.map((k) => <td key={k} className={cx(cell, "text-right tabular-nums")}>{r[k] != null ? `${r[k]} ${r.currency}` : "—"}</td>)}<td className={cell}><State r={r} /></td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
    </div>
  );
}
