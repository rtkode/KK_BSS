import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Monitor, Plus, RotateCcw, Send, Smartphone, X } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { FROM_USAGE, engagementKeys, problemOf, useEngagementActions, type Journey, type Overview } from "./engagement";

type Words = { subject: string; body: string; button_label: string | null };
type Message = Schemas["EngagementMessageOut"];
const wordsOf = (m: Message): Words => ({ subject: m.subject, body: m.body, button_label: m.button_label ?? null });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One automatic email: when it goes, the promo code in it, its words, and how it looks. */
export function JourneyEditor({ o, j, tenantId, onClose, onActivity }: { o: Overview; j: Journey; tenantId: string; onClose: () => void; onActivity: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { journey: save } = useEngagementActions(tenantId);
  const ro = !o.can_manage;
  const [lang, setLang] = useState<string | null>(null);
  const [steps, setSteps] = useState<number[]>(j.steps);
  const [code, setCode] = useState(j.code ?? "");
  const [draft, setDraft] = useState<Words | null>(null);
  const [phone, setPhone] = useState(false);

  const at = { path: { key: j.key }, query: { tenant_id: tenantId, language: lang ?? undefined } };
  const wordsKey = [...engagementKeys.one(tenantId), "message", j.key, lang];
  const message = useQuery({ queryKey: wordsKey, queryFn: () => call(api.GET("/api/v1/engagement/journeys/{key}/message", { params: at })) });
  const codes = useQuery({ queryKey: [...engagementKeys.one(tenantId), "codes"], enabled: j.takes_offer, queryFn: () => call(api.GET("/api/v1/engagement/codes", { params: { query: { tenant_id: tenantId } } })) });
  const m = message.data;
  const words = draft ?? (m ? wordsOf(m) : null);
  const wordsDirty = !!draft && !!m && !same(draft, wordsOf(m));
  const timingDirty = !same(steps, j.steps) || code !== (j.code ?? "");
  const dirty = wordsDirty || timingDirty;
  const stepsOk = steps.every((n) => Number.isInteger(n) && n >= j.low && n <= j.high) && new Set(steps).size === steps.length;

  const look = useDeferredValue(JSON.stringify({ language: lang, code, ...(words ?? {}) }));
  const preview = useQuery({
    queryKey: [...engagementKeys.one(tenantId), "preview", j.key, look], enabled: !!words, placeholderData: keepPreviousData, retry: false,
    queryFn: () => call(api.POST("/api/v1/engagement/journeys/{key}/preview", { params: { path: { key: j.key }, query: { tenant_id: tenantId } }, body: JSON.parse(look) as Schemas["EngagementPreviewIn"] })),
  });

  const setMessage = (r: Message) => { qc.setQueryData(wordsKey, r); setDraft(null); void qc.invalidateQueries({ queryKey: engagementKeys.one(tenantId), exact: true }); };
  const saveAll = useMutation({
    mutationFn: async () => {
      if (wordsDirty && draft) setMessage(await call(api.PUT("/api/v1/engagement/journeys/{key}/message", { params: at, body: draft })));
      if (timingDirty) {
        const r = await save.mutateAsync({ key: j.key, body: { on: j.on, steps: j.unit ? steps : null, code: code || null } });
        setSteps(r.journeys.find((x) => x.key === j.key)?.steps ?? steps);
      }
    },
  });
  const reset = useMutation({ mutationFn: () => call(api.DELETE("/api/v1/engagement/journeys/{key}/message", { params: at })), onSuccess: setMessage });
  const test = useMutation({ mutationFn: () => call(api.POST("/api/v1/engagement/journeys/{key}/test", { params: at })) });
  const problem = problemOf(o, j);
  const put = (p: Partial<Words>) => { if (words) setDraft({ ...words, ...p }); };
  const error = saveAll.error ?? reset.error ?? test.error ?? message.error;

  return (
    <Modal wide="xl" title={t(`engagement.j.${j.key}.name`)} onClose={onClose}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="min-w-0 space-y-5">
          <p className="text-sm text-slate-600">
            {t(`engagement.j.${j.key}.when`)} {j.kind === "marketing" ? t("engagement.edit.marketing", { count: o.rules.cap_days }) : j.kind === "reminder" ? t("engagement.edit.reminder") : null}
          </p>
          {problem && <Alert>{t(`engagement.problem.${problem}`)}</Alert>}
          {FROM_USAGE.has(j.key) && (
            <Alert tone="info">{t("engagement.edit.fromUsage")} {o.last_usage_at ? t("engagement.edit.lastUsage", { at: fmtDate(o.last_usage_at) }) : t("engagement.edit.noUsage")}</Alert>
          )}
          <fieldset disabled={ro} className="space-y-5">
            {j.unit && (
              <div>
                <p className="mb-1.5 text-sm font-medium text-slate-700">{t(`engagement.edit.timing.${j.unit}`)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {steps.map((n, i) => (
                    <span key={i} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white pr-1.5 focus-within:border-brand">
                      <input type="number" min={j.low} max={j.high} value={n || ""} aria-label={t(`engagement.edit.timing.${j.unit}`)}
                        onChange={(e) => setSteps(steps.map((x, k) => (k === i ? Number(e.target.value) : x)))}
                        className="w-16 rounded-lg bg-transparent px-2.5 py-1.5 text-sm tabular-nums text-slate-900 outline-none" />
                      <span className="text-xs text-slate-500">{t(`engagement.edit.unit.${j.unit}`)}</span>
                      {steps.length > 1 && !ro && (
                        <button type="button" aria-label={t("engagement.edit.removeStep")} onClick={() => setSteps(steps.filter((_, k) => k !== i))} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X className="size-3.5" /></button>
                      )}
                    </span>
                  ))}
                  {steps.length < j.max_steps && !ro && (
                    <button type="button" onClick={() => setSteps([...steps, Math.min(j.high, Math.max(...steps) * 2 || j.low)])}
                      className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-sm font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900"><Plus className="size-3.5" />{t("engagement.edit.addStep")}</button>
                  )}
                </div>
                <p className={cx("mt-1.5 text-xs", stepsOk ? "text-slate-500" : "font-medium text-red-700")}>{t("engagement.edit.range", { low: j.low, high: j.high })}</p>
              </div>
            )}
            {j.takes_offer && (
              <div>
                <Select label={t("engagement.edit.code")} value={code} onChange={(e) => setCode(e.target.value)}
                  options={[{ value: "", label: t("engagement.edit.noCode") }, ...(codes.data ?? []).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` })),
                    ...(code && codes.data && !codes.data.some((c) => c.code === code) ? [{ value: code, label: code }] : [])]} />
                <p className="mt-1 text-xs text-slate-500">{t(codes.data?.length === 0 ? "engagement.edit.noCodes" : "engagement.edit.codeHint")}</p>
              </div>
            )}
            {!words || !m ? <Spinner /> : (
              <div className="space-y-3 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{t("engagement.edit.words")}</h3>
                  {Object.keys(m.languages).length > 1 && (
                    <select aria-label={t("engagement.edit.language")} value={m.language} disabled={wordsDirty} title={wordsDirty ? t("engagement.edit.saveFirst") : undefined}
                      onChange={(e) => { setLang(e.target.value); setDraft(null); }} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs">
                      {Object.entries(m.languages).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  )}
                </div>
                <Field label={t("engagement.edit.subject")} maxLength={200} value={words.subject} onChange={(e) => put({ subject: e.target.value })} />
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("engagement.edit.body")}</span>
                  <textarea rows={9} maxLength={10000} value={words.body} onChange={(e) => put({ body: e.target.value })}
                    className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
                </label>
                {m.has_button && <Field label={t("engagement.edit.button")} maxLength={60} value={words.button_label ?? ""} onChange={(e) => put({ button_label: e.target.value })} />}
                <details className="text-xs text-slate-500">
                  <summary className="cursor-pointer font-medium text-slate-600">{t("engagement.edit.details")}</summary>
                  <p className="mt-2 flex flex-wrap gap-1">{m.variables.map((v) => <code key={v} className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{`{{${v}}}`}</code>)}</p>
                </details>
                {m.own && !ro && <button type="button" onClick={() => reset.mutate()} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><RotateCcw className="size-3" />{t("engagement.edit.reset")}</button>}
              </div>
            )}
          </fieldset>
        </div>
        <div className="min-w-0">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-sm font-medium text-slate-900" title={preview.data?.subject}>{preview.data?.subject ?? " "}</p>
            <button type="button" onClick={() => setPhone(!phone)} title={t(phone ? "engagement.edit.wide" : "engagement.edit.phone")} aria-label={t(phone ? "engagement.edit.wide" : "engagement.edit.phone")}
              className="hidden shrink-0 rounded-lg p-1.5 text-slate-500 ring-1 ring-slate-200 hover:text-slate-900 sm:block">{phone ? <Monitor className="size-4" /> : <Smartphone className="size-4" />}</button>
          </div>
          {preview.error ? <Alert>{preview.error.message}</Alert> : (
            <div className="rounded-xl bg-slate-100 p-2">
              <iframe title={t("engagement.edit.preview")} sandbox="" srcDoc={preview.data?.html ?? ""} className="mx-auto h-[34rem] w-full rounded-lg bg-white" style={{ maxWidth: phone ? 375 : undefined }} />
            </div>
          )}
        </div>
      </div>
      {error && <div className="mt-4"><Alert>{error.message}</Alert></div>}
      {test.data && <div className="mt-4"><Alert tone={test.data.ok ? "success" : "error"}>{test.data.ok ? t("engagement.edit.testSent", { to: test.data.to }) : test.data.error}</Alert></div>}
      <footer className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
        {j.kind !== "existing" && <button type="button" onClick={onActivity} className="text-sm font-medium text-brand hover:underline">{t("engagement.edit.seeSent")}</button>}
        {!ro && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="secondary" disabled={dirty} title={dirty ? t("engagement.edit.saveFirst") : undefined} busy={test.isPending} onClick={() => test.mutate()}><Send className="size-4" />{t("engagement.edit.test")}</Button>
            <Button disabled={!dirty || !stepsOk || !words?.subject.trim() || !words.body.trim()} busy={saveAll.isPending} onClick={() => saveAll.mutate()}>{t("common.save")}</Button>
          </div>
        )}
      </footer>
    </Modal>
  );
}
