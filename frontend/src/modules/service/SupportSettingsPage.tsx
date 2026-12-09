import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, Building2, Copy, Pencil, Plus, Tags, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Check, Modal, Spinner, cx } from "@/ui";
import { AccountPicker } from "./parts";
import { KINDS, PRIORITIES, priorityTone, tkeys, useSupportSettings, type SupportCategory, type SupportSettings } from "./support";

const inp = "w-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
const hours = (m: number) => (m < 60 ? `${m} min` : m % 1440 === 0 ? `${m / 1440} d` : `${Math.round((m / 60) * 10) / 10} h`);

/** /service/tickets/settings — categories and time limits, assignment, escalation, and who
 * handles the complaints of each account below. */
export function SupportSettingsPage() {
  const t = useT();
  const [tenant, setTenant] = useState("");
  const q = useSupportSettings(tenant);
  return (
    <div>
      <PageHeader title={t("support.settings.title")} subtitle={t("support.settings.subtitle")} actions={<AccountPicker value={tenant} onChange={setTenant} all={false} />} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="space-y-6">
            <Categories s={q.data} />
            <Below s={q.data} />
          </div>
          <div className="space-y-6"><Rules s={q.data} /><FormLink s={q.data} /></div>
        </div>
      )}
    </div>
  );
}

function useSaved() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: tkeys.all });
}

function Rules({ s }: { s: SupportSettings }) {
  const t = useT();
  const saved = useSaved();
  const [f, setF] = useState(s);
  useEffect(() => { setF(s); }, [s]);
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/support/settings", {
      body: {
        tenant_id: s.tenant_id, auto_assign: f.auto_assign as "least_busy", escalate: f.escalate, team_lead_id: f.team_lead_id || null,
        escalate_up_level: f.escalate_up_level, escalation_minutes: f.escalation_minutes, auto_close_days: f.auto_close_days,
        ask_rating: f.ask_rating, email_customer: f.email_customer, chatbot_tickets: f.chatbot_tickets,
      },
    })),
    onSuccess: () => void saved(),
  });
  return (
    <Card title={t("support.settings.rules")}>
      <div className="space-y-4 text-sm">
        <div>
          <label className="mb-1 block font-medium text-slate-700">{t("support.settings.assign")}</label>
          <select className={inp} value={f.auto_assign} onChange={(e) => setF({ ...f, auto_assign: e.target.value })}>
            {["least_busy", "round_robin", "off"].map((k) => <option key={k} value={k}>{t(`support.settings.assign_${k}`)}</option>)}
          </select>
        </div>
        <Check label={t("support.settings.escalate")} hint={t("support.settings.escalateHint")} checked={f.escalate} onChange={(v) => setF({ ...f, escalate: v })} />
        {f.escalate && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3">
            <div>
              <label className="mb-1 block font-medium text-slate-700">{t("support.settings.lead")}</label>
              <select className={inp} value={f.team_lead_id ?? ""} onChange={(e) => setF({ ...f, team_lead_id: e.target.value || null })}>
                <option value="">{t("support.settings.noLead")}</option>
                {s.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-slate-700">{t("support.settings.every")}</label>
                <input type="number" min={15} className={inp} value={f.escalation_minutes} onChange={(e) => setF({ ...f, escalation_minutes: Number(e.target.value) })} />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">{t("support.settings.upAt")}</label>
                <select className={inp} value={f.escalate_up_level} onChange={(e) => setF({ ...f, escalate_up_level: Number(e.target.value) })}>
                  <option value={0}>{t("support.settings.never")}</option>
                  {[1, 2, 3].map((n) => <option key={n} value={n}>{t("support.level", { n })}</option>)}
                </select>
              </div>
            </div>
            <p className="text-xs text-slate-500"><ArrowUpCircle className="mr-1 inline size-3.5 text-red-500" />{t("support.settings.ladder")}</p>
          </div>
        )}
        <div>
          <label className="mb-1 block font-medium text-slate-700">{t("support.settings.autoClose")}</label>
          <input type="number" min={0} max={60} className={inp} value={f.auto_close_days} onChange={(e) => setF({ ...f, auto_close_days: Number(e.target.value) })} />
        </div>
        <Check label={t("support.settings.rating")} checked={f.ask_rating} onChange={(v) => setF({ ...f, ask_rating: v })} />
        <Check label={t("support.settings.emails")} hint={t("support.settings.emailsHint")} checked={f.email_customer} onChange={(v) => setF({ ...f, email_customer: v })} />
        <Check label={t("support.settings.bot")} hint={t("support.settings.botHint")} checked={f.chatbot_tickets} onChange={(v) => setF({ ...f, chatbot_tickets: v })} />
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && <Alert tone="success">{t("support.settings.saved")}</Alert>}
        <Button busy={save.isPending} onClick={() => save.mutate()}>{t("support.settings.save")}</Button>
      </div>
    </Card>
  );
}

function FormLink({ s }: { s: SupportSettings }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Card title={t("support.settings.formTitle")}>
      <p className="mb-2 text-sm text-slate-600">{t("support.settings.formHint")}</p>
      {s.customer_form_url ? (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-100 px-2 py-1.5 text-xs">{s.customer_form_url}</code>
          <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => { void navigator.clipboard.writeText(s.customer_form_url!); setCopied(true); }}><Copy className="size-3.5" />{copied ? t("support.settings.copied") : t("support.settings.copy")}</Button>
        </div>
      ) : <Alert tone="info">{t("support.settings.noBot")}</Alert>}
    </Card>
  );
}

function Categories({ s }: { s: SupportSettings }) {
  const t = useT();
  const saved = useSaved();
  const [edit, setEdit] = useState<SupportCategory | "new" | null>(null);
  const del = useMutation({ mutationFn: (id: string) => call(api.DELETE("/api/v1/support/categories/{cat_id}", { params: { path: { cat_id: id } } })), onSuccess: () => void saved() });
  return (
    <Card title={t("support.settings.categories")} actions={<Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setEdit("new")}><Plus className="size-3.5" />{t("support.settings.addCategory")}</Button>}>
      <p className="mb-3 text-sm text-slate-600"><Tags className="mr-1 inline size-4 text-slate-400" />{t("support.settings.categoriesHint")}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500">
            <th className="py-1.5 pr-3 font-medium">{t("support.settings.name")}</th><th className="pr-3 font-medium">{t("support.settings.checks")}</th>
            <th className="pr-3 font-medium">{t("support.priorityLabel")}</th><th className="pr-3 font-medium">{t("support.settings.firstReply")}</th>
            <th className="pr-3 font-medium">{t("support.settings.fix")}</th><th /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {s.categories.map((c) => (
              <tr key={c.id} className={cx(!c.active && "opacity-50")}>
                <td className="py-2 pr-3"><b className="font-medium text-slate-900">{c.name}</b>{!c.visible && <span className="ml-2 text-xs text-slate-400">{t("support.settings.teamOnly")}</span>}<p className="text-xs text-slate-500">{c.subcategories.join(" · ")}</p></td>
                <td className="pr-3 text-xs text-slate-600">{t(`support.kind.${c.kind}`)}</td>
                <td className="pr-3"><span className={cx("rounded-full px-2 py-0.5 text-xs font-semibold", priorityTone[c.priority])}>{t(`support.priority.${c.priority}`)}</span></td>
                <td className="pr-3 tabular-nums">{hours(c.first_response_minutes)}</td>
                <td className="pr-3 tabular-nums">{hours(c.resolve_minutes)}</td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" className="p-1 text-slate-400 hover:text-slate-700" onClick={() => setEdit(c)} aria-label={t("support.settings.edit")}><Pencil className="size-4" /></button>
                  <button type="button" className="p-1 text-slate-400 hover:text-red-600" onClick={() => { if (confirm(t("support.settings.confirmDelete"))) del.mutate(c.id); }} aria-label={t("support.settings.delete")}><Trash2 className="size-4" /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <CategoryModal tenant={s.tenant_id} c={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function CategoryModal({ tenant, c, onClose }: { tenant: string; c: SupportCategory | null; onClose: () => void }) {
  const t = useT();
  const saved = useSaved();
  const [f, setF] = useState({
    name: c?.name ?? "", kind: c?.kind ?? "other", description: c?.description ?? "", subs: (c?.subcategories ?? []).join(", "),
    keywords: (c?.keywords ?? []).join(", "), questions: (c?.questions ?? []).join("\n"), priority: c?.priority ?? "normal", first: c?.first_response_minutes ?? 240,
    fix: c?.resolve_minutes ?? 1440, visible: c?.visible ?? true, active: c?.active ?? true, sort: c?.sort_order ?? 50,
  });
  const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        tenant_id: tenant, name: f.name, kind: f.kind as "other", description: f.description || null, subcategories: split(f.subs),
        keywords: split(f.keywords), questions: f.questions.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 8), priority: f.priority as "normal", first_response_minutes: f.first, resolve_minutes: f.fix,
        visible: f.visible, active: f.active, sort_order: f.sort,
      };
      return c ? call(api.PUT("/api/v1/support/categories/{cat_id}", { params: { path: { cat_id: c.id } }, body }))
        : call(api.POST("/api/v1/support/categories", { body }));
    },
    onSuccess: () => { void saved(); onClose(); },
  });
  return (
    <Modal title={c ? c.name : t("support.settings.addCategory")} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <input className={inp} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t("support.settings.name")} />
        <input className={inp} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder={t("support.settings.description")} />
        <div>
          <label className="mb-1 block font-medium text-slate-700">{t("support.settings.checks")}</label>
          <select className={inp} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{t(`support.kind.${k}`)}</option>)}</select>
          <p className="mt-1 text-xs text-slate-500">{t("support.settings.checksHint")}</p>
        </div>
        <input className={inp} value={f.subs} onChange={(e) => setF({ ...f, subs: e.target.value })} placeholder={t("support.settings.subs")} />
        <input className={inp} value={f.keywords} onChange={(e) => setF({ ...f, keywords: e.target.value })} placeholder={t("support.settings.keywords")} />
        <div>
          <label className="mb-1 block font-medium text-slate-700">{t("support.settings.questions")}</label>
          <textarea className={inp} rows={4} value={f.questions} onChange={(e) => setF({ ...f, questions: e.target.value })} placeholder={(c?.default_questions ?? []).join("\n")} />
          <p className="mt-1 text-xs text-slate-500">{t("support.settings.questionsHint")}</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div><label className="mb-1 block text-xs font-medium text-slate-600">{t("support.priorityLabel")}</label>
            <select className={inp} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p} value={p}>{t(`support.priority.${p}`)}</option>)}</select></div>
          <div><label className="mb-1 block text-xs font-medium text-slate-600">{t("support.settings.firstReplyMin")}</label>
            <input type="number" min={5} className={inp} value={f.first} onChange={(e) => setF({ ...f, first: Number(e.target.value) })} /></div>
          <div><label className="mb-1 block text-xs font-medium text-slate-600">{t("support.settings.fixMin")}</label>
            <input type="number" min={15} className={inp} value={f.fix} onChange={(e) => setF({ ...f, fix: Number(e.target.value) })} /></div>
        </div>
        <Check label={t("support.settings.visible")} checked={f.visible} onChange={(v) => setF({ ...f, visible: v })} />
        <Check label={t("support.settings.active")} checked={f.active} onChange={(v) => setF({ ...f, active: v })} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button busy={save.isPending} disabled={f.name.trim().length < 2} onClick={() => save.mutate()}>{t("support.settings.save")}</Button></div>
      </div>
    </Modal>
  );
}

function Below({ s }: { s: SupportSettings }) {
  const t = useT();
  const saved = useSaved();
  const set = useMutation({
    mutationFn: (x: { id: string; handled_by: "self" | "above" }) =>
      call(api.PUT("/api/v1/support/accounts/{tenant_id}/handling", { params: { path: { tenant_id: x.id } }, body: { handled_by: x.handled_by, move_open: true } })),
    onSuccess: () => void saved(),
  });
  if (!s.below.length) return null;
  return (
    <Card title={t("support.settings.below")}>
      <p className="mb-3 text-sm text-slate-600"><Users className="mr-1 inline size-4 text-slate-400" />{t("support.settings.belowHint")}</p>
      {set.error && <div className="mb-2"><Alert>{set.error.message}</Alert></div>}
      <ul className="divide-y divide-slate-100">
        {s.below.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5" style={{ paddingLeft: (a.depth - 1) * 16 }}>
            <Building2 className="size-4 text-slate-400" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">{a.name}</p>
              <p className="text-xs text-slate-500">{t("support.settings.handler", { name: a.handler_name })} · {t("support.settings.openN", { count: a.open })}{!a.tickets_on && ` · ${t("support.settings.partOff")}`}</p>
            </div>
            {a.tickets_on ? (
              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs">
                {(["self", "above"] as const).map((k) => (
                  <button key={k} type="button" disabled={set.isPending} onClick={() => a.handled_by !== k && set.mutate({ id: a.id, handled_by: k })}
                    className={cx("rounded-[10px] px-2.5 py-1 font-medium", a.handled_by === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                    {t(`support.settings.by_${k}`)}
                  </button>
                ))}
              </div>
            ) : <span className="text-xs text-slate-400">{t("support.settings.by_above")}</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
