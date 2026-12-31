import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarPlus, CircleAlert, FileArchive, FileSpreadsheet, Printer, Radar, Smartphone, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Alert, Button, Card, Check, EmptyRow, Field, Modal, Spinner, fmtDate } from "@/ui";
import { Iccid, fmtMoney, fmtNum } from "@/modules/inventory/inventory";
import { BatchState, SearchBox, Tile } from "./PromoEsimsPage";
import { printCoupons } from "./promoPrint";
import { ESIM_STATES, EsimStateBadge, daysLeft, lastDay, promoEsimKeys, stateDot, usePromoEsimLinks, usePromoEsimsChanged, type EsimState, type PromoBatch } from "./promoEsims";

const SIZE = 50;
const OUT: EsimState[] = ["issued", "opened", "expired"];

/** One issue of eSIMs to a brand: its QR codes, where every eSIM stands, and taking back the rest. */
export function PromoEsimPage() {
  const t = useT();
  const { tenantId = "", batchId = "" } = useParams();
  const links = usePromoEsimLinks();
  const manage = useCan("promo.manage");
  const changed = usePromoEsimsChanged();
  const [show, setShow] = useState<EsimState | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<"extend" | "back" | "used" | null>(null);
  const path = { tenant_id: tenantId, batch_id: batchId };
  const q = useQuery({
    queryKey: [...promoEsimKeys.list(tenantId), batchId, show, search, page], placeholderData: (p) => p,
    queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}/{batch_id}", { params: { path, query: { show: show || undefined, q: search || undefined, page, size: SIZE } } })),
  });
  const print = useMutation({
    mutationFn: async (win: Window | null) => {
      try {
        await printCoupons(t, await call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/codes", { params: { path } })), win);
      } catch (e) { win?.close(); throw e; }
    },
  });
  const download = useMutation({
    mutationFn: async (format: "zip" | "csv") => {
      const blob = await call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/download", { params: { path, query: { format } }, parseAs: "blob" })) as unknown as Blob;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${q.data!.batch.number}-${q.data!.batch.brand_name.replace(/[^A-Za-z0-9]+/g, "-")}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    },
  });
  const check = useMutation({ mutationFn: () => call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/check", { params: { path } })), onSuccess: changed });

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const { batch: b, items, total } = q.data;
  const f = b.figures;
  const count: Record<EsimState, number> = { issued: f.waiting, opened: f.opened, activated: f.activated, expired: f.expired, returned: f.returned };
  const out = f.waiting + f.opened;
  const open = out + f.expired;
  const pages = Math.max(1, Math.ceil(total / SIZE));
  const pick = (s: EsimState) => { setShow(show === s ? "" : s); setPage(1); };
  const close = () => { setDialog(null); setPicked(new Set()); };
  const selectable = items.filter((r) => OUT.includes(r.state));
  const allHere = selectable.length > 0 && selectable.every((r) => picked.has(r.iccid));
  const left = daysLeft(b.expires_at);
  const err = print.error ?? download.error ?? check.error;

  return (
    <div data-tour="promo-esim">
      <PageHeader refresh back={{ to: links.list(tenantId) }} title={b.brand_name} subtitleIsData
        subtitle={[b.number, b.name !== b.brand_name ? b.name : null, b.plan_name].filter(Boolean).join(" · ")}
        actions={manage && open > 0 && <>
          {out > 0 && <Button busy={print.isPending} onClick={() => print.mutate(window.open("", "_blank"))}><Printer className="size-4" />{t("promoEsims.page.print")}</Button>}
          {out > 0 && <Button variant="secondary" busy={download.isPending && download.variables === "zip"} onClick={() => download.mutate("zip")}><FileArchive className="size-4" />{t("promoEsims.page.zip")}</Button>}
          {out > 0 && <Button variant="secondary" busy={download.isPending && download.variables === "csv"} onClick={() => download.mutate("csv")}><FileSpreadsheet className="size-4" />{t("promoEsims.page.csv")}</Button>}
        </>} />
      <div className="space-y-5">
        {f.expired > 0 && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <CircleAlert className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 basis-64">{t("promoEsims.page.ended", { date: lastDay(b.expires_at), count: f.expired })}{f.expired_opened > 0 && ` ${t("promoEsims.page.endedOpened", { count: f.expired_opened })}`}</span>
            {manage && <><Button variant="secondary" onClick={() => setDialog("extend")}><CalendarPlus className="size-4" />{t("promoEsims.page.extend")}</Button>
              <Button onClick={() => setDialog("back")}><Undo2 className="size-4" />{t("promoEsims.page.back")}</Button></>}
          </div>
        )}
        {err && <Alert>{err.message}</Alert>}
        {check.data && <Alert tone={check.data.activated ? "success" : "info"}>{t("promoEsims.page.checked", { checked: check.data.checked, activated: check.data.activated })}
          {check.data.failed > 0 && ` ${t("promoEsims.page.checkFailed", { count: check.data.failed })}`}{check.data.no_api.length > 0 && ` ${t("promoEsims.page.noApi", { names: check.data.no_api.join(", ") })}`}</Alert>}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {ESIM_STATES.map((s) => <Tile key={s} label={t(`promoEsims.state.${s}`)} value={count[s]} dot={stateDot(s)} warn={s === "expired"} on={show === s} onClick={() => pick(s)} sub={t(`promoEsims.stateSub.${s}`)} />)}
        </div>

        <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
          <section className="min-w-0 rounded-2xl bg-white ring-1 ring-slate-200/80">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
              <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={t("resellerStock.searchIccid")} />
              {manage && picked.size > 0 ? <>
                <Button variant="secondary" onClick={() => setDialog("used")}><Smartphone className="size-4" />{t("promoEsims.page.used", { count: picked.size })}</Button>
                <Button variant="secondary" onClick={() => setDialog("back")}><Undo2 className="size-4" />{t("promoEsims.page.backCount", { count: picked.size })}</Button>
              </> : manage && open > 0 && <Button variant="secondary" busy={check.isPending} title={t("promoEsims.page.checkHint")} onClick={() => check.mutate()}><Radar className="size-4" />{t("promoEsims.page.check")}</Button>}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[38rem] text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500"><tr>
                  {manage && <th className="w-8 py-2.5 pl-4"><input type="checkbox" aria-label={t("inventory.bulk.all")} checked={allHere} disabled={!selectable.length}
                    onChange={() => { const n = new Set(picked); selectable.forEach((r) => (allHere ? n.delete(r.iccid) : n.add(r.iccid))); setPicked(n); }} /></th>}
                  <th className="px-3 py-2.5">ICCID</th><th className="px-3 py-2.5">{t("promoEsims.col.state")}</th><th className="px-3 py-2.5">{t("promoEsims.page.when")}</th><th className="px-4 py-2.5 text-right">{t("promoEsims.col.cost")}</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {items.length === 0 && <EmptyRow cols={5}>{t("resellerStock.noSims")}</EmptyRow>}
                  {items.map((r) => (
                    <tr key={r.id}>
                      {manage && <td className="py-2.5 pl-4">{OUT.includes(r.state) && <input type="checkbox" aria-label={r.iccid} checked={picked.has(r.iccid)}
                        onChange={() => { const n = new Set(picked); if (n.has(r.iccid)) n.delete(r.iccid); else n.add(r.iccid); setPicked(n); }} />}</td>}
                      <td className="px-3 py-2.5"><Link to={`/inventory/sims/${r.sim_id}`} className="hover:underline"><Iccid value={r.iccid} className="text-[0.82rem] text-slate-900" /></Link></td>
                      <td className="px-3 py-2.5"><EsimStateBadge state={r.state} />{r.state === "expired" && r.opened_at && <span className="ml-1.5 text-xs text-amber-700">{t("promoEsims.page.seen")}</span>}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-500">
                        {r.state === "activated" ? <>{fmtDate(r.activated_at)}{r.activated_how && <span className="block">{t(`promoEsims.how.${r.activated_how}`)}</span>}</>
                          : r.state === "returned" ? <>{fmtDate(r.returned_at)}{r.returned_by && <span className="block">{r.returned_by}</span>}</> : r.opened_at ? t("promoEsims.page.openedOn", { date: fmtDate(r.opened_at) }) : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{r.cost != null ? fmtMoney(Number(r.cost), b.currency) : <span className="text-slate-300">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-sm text-slate-500">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("resellerStock.prev")}</Button><span>{page} / {pages}</span>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("resellerStock.next")}</Button></div>}
          </section>

          <div className="space-y-5">
            <Card title={t("promoEsims.page.money")}>
              <dl className="space-y-2 text-sm">
                <Line label={t("promoEsims.page.planCost", { count: f.activated })} value={fmtMoney(Number(f.plan_cost), b.currency)} />
                <Line label={t("promoEsims.report.fees")} value={fmtMoney(Number(f.fees), b.currency)} />
                <Line strong label={t("promoEsims.page.costSoFar")} value={fmtMoney(Number(f.cost), b.currency)} />
                <Line label={t("promoEsims.report.revenue")} value={fmtMoney(0, b.currency)} />
                {b.price != null && <Line label={t("promoEsims.report.retail")} value={fmtMoney(Number(b.price) * f.activated, b.currency)} />}
              </dl>
              {open > 0 && b.plan_cost != null && <p className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-500">{t("promoEsims.page.moreIfAll", { amount: fmtMoney((Number(b.plan_cost) + Number(b.fees)) * open, b.currency), count: open })}</p>}
            </Card>
            <Card title={t("promoEsims.page.details")} actions={<BatchState b={b} />}>
              <dl className="space-y-2 text-sm">
                <Line label={t("promoEsims.col.until")} value={lastDay(b.expires_at) + (left > 0 ? ` (${t("promoEsims.left", { count: left })})` : "")} />
                <Line label={t("promoEsims.page.issued")} value={fmtDate(b.issued_at)} />
                {b.issued_by && <Line label={t("promoEsims.page.by")} value={b.issued_by} />}
                <Line label={t("promoEsims.col.plan")} value={[b.data_label, t("promoEsims.days", { count: b.validity_days })].filter(Boolean).join(" · ")} />
                {b.brand_contact && <Line label={t("promoEsims.issue.contact")} value={b.brand_contact} />}
                {b.brand_email && <Line label={t("promoEsims.issue.email")} value={b.brand_email} />}
              </dl>
              {b.note && <p className="mt-3 whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">{b.note}</p>}
              {manage && out > 0 && <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                <Button variant="secondary" onClick={() => setDialog("extend")}><CalendarPlus className="size-4" />{t("promoEsims.page.extend")}</Button>
                <Button variant="secondary" onClick={() => setDialog("back")}><Undo2 className="size-4" />{t("promoEsims.page.backEarly")}</Button></div>}
            </Card>
          </div>
        </div>
      </div>
      {dialog === "extend" && <ExtendDialog b={b} onClose={close} />}
      {dialog === "back" && <TakeBackDialog b={b} iccids={[...picked]} onClose={close} />}
      {dialog === "used" && <UsedDialog b={b} iccids={[...picked]} onClose={close} />}
    </div>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-3"><dt className="text-slate-500">{label}</dt><dd className={`min-w-0 break-words text-right tabular-nums ${strong ? "font-semibold text-slate-900" : "text-slate-800"}`}>{value}</dd></div>;
}

const where = (b: PromoBatch) => ({ params: { path: { tenant_id: b.tenant_id, batch_id: b.id } } });

function ExtendDialog({ b, onClose }: { b: PromoBatch; onClose: () => void }) {
  const t = useT();
  const changed = usePromoEsimsChanged();
  const [days, setDays] = useState("30");
  const save = useMutation({ mutationFn: () => call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/extend", { ...where(b), body: { days: Number(days) } })), onSuccess: () => { changed(); onClose(); } });
  return (
    <Modal title={t("promoEsims.page.extend")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm text-slate-600">{t("promoEsims.extend.text")}</p>
        <Field label={t("promoEsims.extend.days")} type="number" min={1} max={730} required value={days} onChange={(e) => setDays(e.target.value)} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={save.isPending}>{t("promoEsims.page.extend")}</Button></div>
      </form>
    </Modal>
  );
}

/** Taking back says first what comes back. Opened ones only when ticked: someone may still have
 *  the code. Before the end day a second tick is needed, because the QR codes stop working. */
function TakeBackDialog({ b, iccids, onClose }: { b: PromoBatch; iccids: string[]; onClose: () => void }) {
  const t = useT();
  const changed = usePromoEsimsChanged();
  const running = b.state === "running";
  const [opened, setOpened] = useState(false);
  const [sure, setSure] = useState(false);
  const send = (apply: boolean) => call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/take-back", { ...where(b), body: { iccids, include_opened: opened, early: running, apply } }));
  const pre = useQuery({ queryKey: ["promo-esims", b.tenant_id, b.id, "take-back", iccids, opened, running], queryFn: () => send(false) });
  const go = useMutation({ mutationFn: () => send(true), onSuccess: () => { changed(); onClose(); } });
  const n = pre.data?.returned ?? 0;
  const seen = (pre.data?.opened_left ?? 0) > 0 || opened;
  return (
    <Modal title={t("promoEsims.back.title")} onClose={onClose}>
      <div className="space-y-4">
        {pre.isPending ? <Spinner /> : pre.error ? <Alert>{pre.error.message}</Alert> : <p className="text-sm text-slate-700">{t("promoEsims.back.text", { count: n })}</p>}
        {seen && <div className="rounded-xl bg-amber-50 px-3 py-2.5 ring-1 ring-amber-200"><Check checked={opened} onChange={setOpened} label={opened ? t("promoEsims.back.openedOn") : t("promoEsims.back.opened", { count: pre.data?.opened_left ?? 0 })} hint={t("promoEsims.back.openedHint")} /></div>}
        {running && <div className="rounded-xl bg-amber-50 px-3 py-2.5 ring-1 ring-amber-200"><Check checked={sure} onChange={setSure} label={t("promoEsims.back.early", { date: lastDay(b.expires_at) })} hint={t("promoEsims.back.earlyHint", { brand: b.brand_name })} /></div>}
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!n || (running && !sure)} busy={go.isPending} onClick={() => go.mutate()}><Undo2 className="size-4" />{t("promoEsims.page.backCount", { count: n })}</Button></div>
      </div>
    </Modal>
  );
}

function UsedDialog({ b, iccids, onClose }: { b: PromoBatch; iccids: string[]; onClose: () => void }) {
  const t = useT();
  const changed = usePromoEsimsChanged();
  const go = useMutation({ mutationFn: () => call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/activated", { ...where(b), body: { iccids } })), onSuccess: (r) => { changed(); if (!r.problems.length) onClose(); } });
  const each = Number(b.plan_cost ?? 0) + Number(b.fees);
  return (
    <Modal title={t("promoEsims.used2.title", { count: iccids.length })} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-700">{t("promoEsims.used2.text", { amount: fmtMoney(each * iccids.length, b.currency) })}</p>
        {go.data?.problems.length ? <Alert>{t("promoEsims.used2.some", { done: fmtNum(go.data.activated) })} {go.data.problems.join(" ")}</Alert> : null}
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{t(go.data ? "common.close" : "common.cancel")}</Button>
          {!go.data && <Button busy={go.isPending} onClick={() => go.mutate()}><Smartphone className="size-4" />{t("promoEsims.used2.go")}</Button>}</div>
      </div>
    </Modal>
  );
}
