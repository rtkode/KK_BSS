import { Signature } from "@/app/Signature";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, BarChart3, CalendarClock, Check as CheckIcon, CheckCircle2, Clock, Copy, Eye, Link2, MailCheck, MailOpen, MailX, MousePointerClick,
  Pause, Play, Rocket, RotateCw, Save, Search, Send, Settings2, Target, Undo2, UserMinus, Users, XCircle, type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode, useRef } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Columns, Panel, Split, useFmt } from "@/modules/dashboard/widgets";
import { Alert, Badge, Button, Check, EmptyRow, Modal, Spinner, cx, fmtDate } from "@/ui";
import { STATE_STYLE } from "./StatusPills";
import {
  CUSTOMER_STATES, ckeys, defaultAudience, pct, statusTone, useCampaign, useCampaignAccounts, useCapacity, useCampaignsChanged, useReport, useSegments, useTags, useTemplates,
  type Audience, type CampaignAccount, type CampaignOut,
} from "./campaigns";
import { EXT_STAGES, EXT_TONE, useExtLabels } from "./ExternalContacts";
import { RunActions, RunBar, RunNote, percentOf, stateOf, useRunning } from "./CampaignProgress";
import { PreviewModal } from "./TemplateDesigner";
import { Thumb } from "./TemplatesPage";
import type { Design } from "./render";

/** A saved audience, with the older active / inactive choice shown as customer statuses. */
function loadAudience(saved: Partial<Audience> | undefined): Audience {
  const a = { ...defaultAudience(), ...saved };
  if (a.status === "active" && !a.customer.length) return { ...a, status: "all", customer: ["active"] };
  if (a.status === "inactive" && !a.customer.length) return { ...a, status: "all", customer: ["none", "expired"] };
  return a;
}

type Step = "details" | "content" | "audience" | "send";
const STEPS: [Step, LucideIcon][] = [["details", Settings2], ["content", Eye], ["audience", Target], ["send", Rocket]];

/** /campaigns/new and /campaigns/:campaignId */
export function CampaignEditor() {
  const { campaignId = "" } = useParams();
  const q = useCampaign(campaignId);
  if (!campaignId) return <Editor key="new" c={null} />;
  if (q.isPending) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const c = q.data;
  return ["draft", "scheduled"].includes(c.status) ? <Editor key={c.id} c={c} /> : <ReportView c={c} />;
}

type Form = {
  name: string; template_id: string | null; subject: string; preheader: string; from_name: string; reply_to: string;
  audience: Audience; rate_per_minute: number; track_opens: boolean; track_clicks: boolean;
};

function Editor({ c }: { c: CampaignOut | null }) {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const accounts = useCampaignAccounts();
  const changed = useCampaignsChanged();
  const canManage = c ? c.can_manage : !!me?.permissions.includes("campaigns.manage");
  const [sender, setSender] = useState(c?.tenant_id ?? "");
  useEffect(() => { if (!sender && accounts.data?.length) setSender(accounts.data.find((a) => a.own)?.id ?? accounts.data[0]!.id); }, [accounts.data, sender]);
  const [step, setStep] = useState<Step>("details");
  // /campaigns/new?tag=<tag>&name=<name> starts with that tag as the audience (External contacts).
  const [f, setF] = useState<Form>(() => {
    const qs = c ? null : new URLSearchParams(window.location.search);
    const tag = qs?.get("tag");
    const aud = loadAudience(c?.audience as Partial<Audience> | undefined);
    return {
    name: c?.name ?? qs?.get("name") ?? "", template_id: c?.template_id ?? null, subject: c?.subject ?? "", preheader: c?.preheader ?? "",
    from_name: c?.from_name ?? "", reply_to: c?.reply_to ?? "",
    audience: tag ? { ...aud, tags: [tag], contacts: tag === "external" || tag.startsWith("ext.") ? "external" : aud.contacts } : aud,
    rate_per_minute: c?.rate_per_minute ?? 120, track_opens: c?.track_opens ?? true, track_clicks: c?.track_clicks ?? true,
    };
  });
  const [dirty, setDirty] = useState(false);
  const set = (p: Partial<Form>) => { setF((x) => ({ ...x, ...p })); setDirty(true); };
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const [preview, setPreview] = useState(false);

  const body = () => ({
    name: f.name.trim() || t("campaigns.untitled"), template_id: f.template_id, subject: f.subject, preheader: f.preheader || null,
    from_name: f.from_name || null, reply_to: f.reply_to || null, audience: f.audience, rate_per_minute: f.rate_per_minute,
    track_opens: f.track_opens, track_clicks: f.track_clicks,
  });
  const save = useMutation({
    mutationFn: async () => c
      ? call(api.PUT("/api/v1/campaigns/{campaign_id}", { params: { path: { campaign_id: c.id } }, body: body() as never }))
      : call(api.POST("/api/v1/campaigns", { params: { query: sender ? { tenant_id: sender } : {} }, body: body() as never })),
    onSuccess: (d) => {
      setDirty(false); changed();
      if (!c) nav(`/campaigns/${d.id}`, { replace: true });
      else { setF((x) => ({ ...x, subject: d.subject, preheader: d.preheader ?? "" })); setNotice({ tone: "success", text: t("campaigns.saved") }); }
    },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const schedule = useMutation({
    mutationFn: async (s: { send_at: string | null; timezone: string }) => {
      if (dirty || !c) await save.mutateAsync();
      return call(api.POST("/api/v1/campaigns/{campaign_id}/schedule", { params: { path: { campaign_id: c!.id } }, body: s }));
    },
    onSuccess: (d) => { changed(); setNotice({ tone: "success", text: d.status === "scheduled" ? t("campaigns.scheduledFor", { at: fmtDate(d.scheduled_at) }) : t("campaigns.sendingNow") }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const unschedule = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/{campaign_id}/unschedule", { params: { path: { campaign_id: c!.id } } })),
    onSuccess: () => { changed(); setNotice({ tone: "info", text: t("campaigns.unscheduled") }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/campaigns/{campaign_id}", { params: { path: { campaign_id: c!.id } } })),
    onSuccess: () => { changed(); nav("/campaigns"); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });

  const scheduled = c?.status === "scheduled";
  const locked = scheduled || !canManage;
  const idx = STEPS.findIndex(([s]) => s === step);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/campaigns" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><ArrowLeft className="size-5" /></Link>
        <div className="min-w-0 flex-1" data-tour="page-title">
          <h1 className="font-display truncate text-2xl text-slate-900"><Signature>{f.name || t("campaigns.new")}</Signature></h1>
          {c && <p className="text-sm text-slate-500">{c.tenant_name} · {t("campaigns.createdBy", { by: c.created_by ?? "", at: fmtDate(c.created_at) })}</p>}
        </div>
        {c && <Badge tone={statusTone(c.status)}>{t(`campaigns.status.${c.status}`)}</Badge>}
        {c && canManage && !scheduled && <Button variant="secondary" onClick={() => { if (window.confirm(t("campaigns.confirmDelete"))) del.mutate(); }}>{t("common.delete")}</Button>}
        {!locked && <Button variant="secondary" busy={save.isPending} disabled={!dirty && !!c} onClick={() => save.mutate()}><Save className="size-4" />{t("campaigns.saveDraft")}</Button>}
      </div>

      {/* Stepper */}
      <ol className="grid grid-cols-2 gap-2 rounded-2xl bg-white p-2 shadow-sm ring-1 ring-slate-200/80 sm:grid-cols-4" data-tour="campaign-steps">
        {STEPS.map(([s, Icon], i) => (
          <li key={s}>
            <button type="button" onClick={() => setStep(s)}
              className={cx("flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm transition", step === s ? "bg-slate-900 text-white" : "hover:bg-slate-50")}>
              <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                step === s ? "bg-white text-slate-900" : i < idx ? "bg-emerald-500 text-white" : "bg-slate-100 text-slate-500")}>
                {i < idx ? <CheckIcon className="size-4" /> : <Icon className="size-3.5" />}
              </span>
              <span className="min-w-0">
                <span className="block font-medium">{t(`campaigns.step.${s}`)}</span>
                <span className={cx("block truncate text-xs", step === s ? "text-slate-300" : "text-slate-400")}>{t(`campaigns.stepHint.${s}`)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {scheduled && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <CalendarClock className="size-5" />
          <span className="flex-1">{t("campaigns.isScheduled", { at: fmtDate(c?.scheduled_at), tz: c?.timezone ?? "" })}</span>
          {canManage && <Button variant="secondary" busy={unschedule.isPending} onClick={() => unschedule.mutate()}>{t("campaigns.unschedule")}</Button>}
        </div>
      )}
      {c && !c.mail_server && <Alert>{t("campaigns.noMailServer")}</Alert>}

      <fieldset disabled={locked} className="min-w-0">
        {step === "details" && <DetailsStep f={f} set={set} accounts={accounts.data ?? []} sender={sender} setSender={c ? undefined : setSender} />}
        {step === "content" && <ContentStep f={f} set={set} sender={sender} onPreview={() => setPreview(true)} campaign={c} />}
        {step === "audience" && <AudienceStep f={f} set={set} sender={sender} accounts={accounts.data ?? []} />}
        {step === "send" && <SendStep f={f} set={set} c={c} busy={schedule.isPending} onSchedule={(s) => schedule.mutate(s)} />}
      </fieldset>

      <div className="flex justify-between">
        <Button variant="secondary" disabled={idx === 0} onClick={() => setStep(STEPS[idx - 1]![0])}>{t("campaigns.back")}</Button>
        {idx < STEPS.length - 1 && <Button onClick={() => { if (dirty && !locked && c) save.mutate(); setStep(STEPS[idx + 1]![0]); }}>{t("campaigns.next")}</Button>}
      </div>
      {preview && c && <PreviewModal campaignId={c.id} subject={f.subject} onClose={() => setPreview(false)} />}
    </div>
  );
}

const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50";
function L({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}
function Box({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/80">
      <div className="mb-4 flex items-center justify-between gap-2"><h2 className="font-semibold text-slate-900">{title}</h2>{aside}</div>
      {children}
    </section>
  );
}

function DetailsStep({ f, set, accounts, sender, setSender }: { f: Form; set: (p: Partial<Form>) => void; accounts: CampaignAccount[]; sender: string; setSender?: (v: string) => void }) {
  const t = useT();
  return (
    <Box title={t("campaigns.step.details")}>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2"><L label={t("campaigns.f.name")} hint={t("campaigns.f.nameHint")}><input value={f.name} onChange={(e) => set({ name: e.target.value })} className={inputCls} autoFocus placeholder={t("campaigns.f.namePh")} /></L></div>
        {accounts.length > 1 && (
          <L label={t("campaigns.f.sender")} hint={setSender ? t("campaigns.f.senderHint") : t("campaigns.f.senderFixed")}>
            <select value={sender} disabled={!setSender} onChange={(e) => { setSender?.(e.target.value); set({ template_id: null, audience: { ...f.audience, tenant_ids: [] } }); }} className={inputCls}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </L>
        )}
        <L label={t("campaigns.f.fromName")} hint={t("campaigns.f.fromNameHint")}><input value={f.from_name} onChange={(e) => set({ from_name: e.target.value })} className={inputCls} /></L>
        <L label={t("campaigns.f.replyTo")} hint={t("campaigns.f.replyToHint")}><input type="email" value={f.reply_to} onChange={(e) => set({ reply_to: e.target.value })} className={inputCls} /></L>
      </div>
    </Box>
  );
}

function ContentStep({ f, set, sender, onPreview, campaign }: { f: Form; set: (p: Partial<Form>) => void; sender: string; onPreview: () => void; campaign: CampaignOut | null }) {
  const t = useT();
  const list = useTemplates(sender, "approved", "");
  const all = [...(list.data?.items ?? []), ...(list.data?.library ?? [])].filter((x) => x.status === "approved" && (x.tenant_id === sender || x.shared));
  const pick = (id: string) => {
    const tpl = all.find((x) => x.id === id);
    set({ template_id: id, subject: tpl?.subject ?? f.subject });
  };
  return (
    <div className="space-y-4">
      <Box title={t("campaigns.f.template")} aside={<Link to="/campaigns/templates" className="text-sm font-medium text-brand hover:underline">{t("campaigns.f.manageTemplates")}</Link>}>
        {list.isPending ? <Spinner /> : !all.length ? (
          <Alert tone="info">{t("campaigns.f.noApproved")}</Alert>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-tour="campaign-templates">
            {all.map((x) => (
              <button key={x.id} type="button" onClick={() => pick(x.id)}
                className={cx("group relative overflow-hidden rounded-xl text-left ring-2 transition", f.template_id === x.id ? "ring-brand shadow-lg" : "ring-slate-200 hover:ring-slate-300")}>
                <div className="h-48 overflow-hidden bg-slate-100"><Thumb design={x.thumb as unknown as Design} brand={x.tenant_name} scale={0.34} /></div>
                {f.template_id === x.id && <span className="absolute right-2 top-2 rounded-full bg-brand p-1 text-white"><CheckIcon className="size-4" /></span>}
                <div className="px-3 py-2">
                  <div className="truncate text-sm font-semibold">{x.name}</div>
                  <div className="truncate text-xs text-slate-500">{t(`campaigns.category.${x.category}`)}{x.tenant_id !== sender ? ` · ${t("campaigns.f.fromLibrary", { name: x.tenant_name })}` : ""}</div>
                </div>
              </button>
            ))}
          </div>
        )}
        {campaign?.template_status && campaign.template_status !== "approved" && <div className="mt-3"><Alert>{t("campaigns.f.templateNotApproved")}</Alert></div>}
      </Box>
      <Box title={t("campaigns.f.inbox")} aside={campaign && f.template_id && <Button variant="secondary" onClick={onPreview}><Eye className="size-4" />{t("campaigns.designer.preview")}</Button>}>
        <div className="grid gap-4 md:grid-cols-[1fr_20rem]">
          <div className="space-y-4">
            <L label={t("campaigns.designer.subject")} hint={t("campaigns.f.subjectHint")}><input value={f.subject} onChange={(e) => set({ subject: e.target.value })} className={inputCls} maxLength={200} /></L>
            <L label={t("campaigns.designer.preheader")} hint={t("campaigns.designer.preheaderHint")}><input value={f.preheader} onChange={(e) => set({ preheader: e.target.value })} className={inputCls} maxLength={200} /></L>
          </div>
          <InboxPreview from={f.from_name || t("campaigns.f.yourBrand")} subject={f.subject} preheader={f.preheader} />
        </div>
      </Box>
    </div>
  );
}

/** How the mail looks in an inbox list. */
function InboxPreview({ from, subject, preheader }: { from: string; subject: string; preheader: string }) {
  const t = useT();
  const sample = (s: string) => s.replace(/\{\{\s*(\w+)(?:\|([^}]*))?\s*\}\}/g, (_, k: string, fb?: string) => (k === "first_name" ? "Ana" : fb ?? k));
  return (
    <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.f.inboxPreview")}</div>
      {[0, 1, 2].map((i) => (
        <div key={i} className={cx("flex gap-2.5 rounded-xl px-2 py-2", i === 0 ? "bg-white shadow-sm" : "opacity-40")}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-white">{i === 0 ? from.slice(0, 1).toUpperCase() : ""}</span>
          <div className="min-w-0 flex-1">
            {i === 0 ? (
              <>
                <div className="flex justify-between text-xs"><b className="truncate">{from}</b><span className="text-slate-400">9:41</span></div>
                <div className="truncate text-sm font-semibold text-slate-900">{sample(subject) || "—"}</div>
                <div className="truncate text-xs text-slate-500">{sample(preheader)}</div>
              </>
            ) : <div className="space-y-1.5 py-1"><div className="h-2 w-1/2 rounded bg-slate-300" /><div className="h-2 w-5/6 rounded bg-slate-200" /></div>}
          </div>
        </div>
      ))}
    </div>
  );
}

function AudienceStep({ f, set, sender, accounts }: { f: Form; set: (p: Partial<Form>) => void; sender: string; accounts: CampaignAccount[] }) {
  const t = useT();
  const fmt = useFmt();
  const tags = useTags();
  const segments = useSegments();
  const a = f.audience;
  const setA = (p: Partial<Audience>) => set({ audience: { ...a, ...p } });
  // The sender and every account below it.
  const below = useMemo(() => {
    const kids = new Map<string, CampaignAccount[]>();
    for (const x of accounts) if (x.parent_id) kids.set(x.parent_id, [...(kids.get(x.parent_id) ?? []), x]);
    const out: { acc: CampaignAccount; depth: number }[] = [];
    const walk = (x: CampaignAccount, d: number) => { out.push({ acc: x, depth: d }); for (const k of kids.get(x.id) ?? []) walk(k, d + 1); };
    const root = accounts.find((x) => x.id === sender);
    if (root) walk(root, 0);
    return out;
  }, [accounts, sender]);
  const [debounced, setDebounced] = useState(a);
  useEffect(() => { const h = setTimeout(() => setDebounced(a), 350); return () => clearTimeout(h); }, [a]);
  const est = useQuery({
    queryKey: [...ckeys.all, "estimate", sender, debounced],
    enabled: !!sender,
    placeholderData: (p) => p,
    queryFn: () => call(api.POST("/api/v1/campaigns/estimate", { body: { audience: debounced, tenant_id: sender } })),
  });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const e = est.data;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4">
        {below.length > 1 && (
          <Box title={t("campaigns.aud.accounts")} aside={<span className="text-xs text-slate-500">{a.tenant_ids.length ? t("campaigns.aud.picked", { count: a.tenant_ids.length }) : t("campaigns.aud.allBelow")}</span>}>
            <p className="mb-3 text-sm text-slate-500">{t("campaigns.aud.accountsHint")}</p>
            <ul className="max-h-72 space-y-1 overflow-y-auto">
              {below.map(({ acc, depth }) => (
                <li key={acc.id} style={{ paddingLeft: depth * 20 }}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                    <input type="checkbox" checked={!a.tenant_ids.length || a.tenant_ids.includes(acc.id)}
                      onChange={() => setA({ tenant_ids: toggle(a.tenant_ids.length ? a.tenant_ids : below.map((b) => b.acc.id), acc.id) })} />
                    <span className="flex-1">{acc.name}</span>
                    <span className="text-xs text-slate-500">{t("campaigns.aud.subscribedN", { count: acc.subscribed })}</span>
                  </label>
                </li>
              ))}
            </ul>
          </Box>
        )}
        <BookBox sender={sender} value={a.contacts}
          onChange={(v) => setA(v === "internal" ? { contacts: v, tags: a.tags.filter((x) => x !== "external" && !x.startsWith("ext.")) } : { contacts: v })} />
        {a.contacts !== "internal" && <ExternalBox sender={sender} tags={a.tags} onTags={(v) => setA({ tags: v })} />}
        {(segments.data?.length ?? 0) > 0 && (
          <Box title={t("campaigns.aud.data")} aside={<Link to="/campaigns/contacts?tab=data" className="text-xs font-medium text-brand hover:underline">{t("campaigns.aud.dataManage")}</Link>}>
            <p className="mb-3 text-sm text-slate-500">{t("campaigns.aud.dataHint")}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {segments.data!.map((s) => {
                const on = a.tags.includes(s.tag);
                return (
                  <button key={s.id} type="button" aria-pressed={on} onClick={() => setA({ tags: toggle(a.tags, s.tag) })}
                    className={cx("flex items-center gap-3 rounded-xl p-2.5 text-left ring-1 transition", on ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{s.name}</span>
                      <span className={cx("block truncate text-xs", on ? "text-slate-300" : "text-slate-500")}>{s.tag}{s.offer ? ` · ${s.offer}` : ""}{s.live ? ` · ${t("campaigns.data.live")}` : ""}</span>
                    </span>
                    <b className="font-display text-xl tabular-nums">{fmt.num(s.contacts)}</b>
                  </button>
                );
              })}
            </div>
          </Box>
        )}
        <Box title={t("campaigns.aud.filters")}>
          <div className="space-y-4">
            <div>
              <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("campaigns.aud.status")}</span>
              <div className="flex flex-wrap gap-2">
                <Chip on={!a.customer.length && a.status === "all"} onClick={() => setA({ customer: [], status: "all" })}>{t("campaigns.aud.st.all")}</Chip>
                {CUSTOMER_STATES.map((s) => {
                  const st = STATE_STYLE[s]!;
                  const on = a.customer.includes(s);
                  return (
                    <button key={s} type="button" aria-pressed={on} onClick={() => setA({ customer: toggle(a.customer, s), status: "all" })}
                      className={cx("inline-flex items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-sm font-medium ring-1 transition", on ? st.on : cx(st.pill, "hover:shadow-sm"))}>
                      <span className={cx("inline-flex size-6 items-center justify-center rounded-full", on ? "bg-white/25" : st.icon_bg)}><st.icon className="size-3.5" strokeWidth={2.5} /></span>
                      {t(`campaigns.cstate.${s}`)}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">{t("campaigns.aud.statusHint")}</p>
            </div>
            <ChipPick label={t("campaigns.aud.tags")} hint={t("campaigns.aud.tagsHint")} options={tags.data ?? []} value={a.tags} onChange={(v) => setA({ tags: v })} />
            <ChipPick label={t("campaigns.aud.excludeTags")} options={tags.data ?? []} value={a.exclude_tags} onChange={(v) => setA({ exclude_tags: v })} tone="red" />
            <div>
              <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("campaigns.aud.sources")}</span>
              <div className="flex flex-wrap gap-2">
                {(["shop", "import", "manual", "external"] as const).map((s) => <Chip key={s} on={a.sources.includes(s)} onClick={() => setA({ sources: toggle(a.sources, s) })}>{t(`campaigns.source.${s}`)}</Chip>)}
              </div>
            </div>
            <CodeList label={t("campaigns.aud.countries")} hint={t("campaigns.aud.countriesHint")} value={a.countries} max={2} onChange={(v) => setA({ countries: v })} kind="region" />
            <CodeList label={t("campaigns.aud.languages")} hint={t("campaigns.aud.languagesHint")} value={a.languages} max={5} onChange={(v) => setA({ languages: v })} kind="language" />
          </div>
        </Box>
      </div>
      <aside className="h-fit space-y-4 lg:sticky lg:top-4" data-tour="campaign-estimate">
        <div className="overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-900 p-5 text-white shadow-lg">
          <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-200"><Users className="size-4" />{t("campaigns.aud.willReceive")}</div>
          <div className="font-display text-5xl tabular-nums">{e ? fmt.num(e.reachable) : "…"}</div>
          <div className="mt-1 text-sm text-indigo-200">{e ? t("campaigns.aud.ofMatching", { count: e.matching }) : ""}</div>
          {e && e.matching > 0 && (
            <div className="mt-4 space-y-1.5 text-sm">
              <Line label={t("campaigns.aud.notSubscribed")} v={e.not_subscribed} />
              <Line label={t("campaigns.aud.onUnsubList")} v={e.unsubscribed} />
              {e.bounced > 0 && <Line label={t("campaigns.aud.bounced")} v={e.bounced} />}
            </div>
          )}
          {est.isFetching && <div className="mt-3 h-0.5 animate-pulse rounded bg-white/40" />}
        </div>
        {e && e.by_account.length > 1 && (
          <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.aud.byAccount")}</div>
            <ul className="space-y-1 text-sm">
              {e.by_account.map((x) => <li key={String(x.tenant_id)} className="flex justify-between"><span className="truncate">{String(x.tenant_name)}</span><b className="tabular-nums">{fmt.num(Number(x.count))}</b></li>)}
            </ul>
          </div>
        )}
        <p className="px-1 text-xs text-slate-500">{t("campaigns.aud.consentNote")}</p>
      </aside>
    </div>
  );
}

const Line = ({ label, v }: { label: string; v: number }) => (
  <div className="flex justify-between text-indigo-100"><span>{label}</span><span className="tabular-nums">−{v}</span></div>
);

function Chip({ on, onClick, children, tone }: { on: boolean; onClick: () => void; children: ReactNode; tone?: "red" }) {
  return (
    <button type="button" onClick={onClick}
      className={cx("rounded-full px-3 py-1 text-sm font-medium ring-1 transition",
        on ? (tone === "red" ? "bg-red-600 text-white ring-red-600" : "bg-slate-900 text-white ring-slate-900") : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
      {children}
    </button>
  );
}

function ChipPick({ label, hint, options, value, onChange, tone }: { label: string; hint?: string; options: string[]; value: string[]; onChange: (v: string[]) => void; tone?: "red" }) {
  const t = useT();
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
      {!options.length ? <p className="text-xs text-slate-400">{t("campaigns.aud.noTags")}</p> : (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => <Chip key={o} tone={tone} on={value.includes(o)} onClick={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])}>{o}</Chip>)}
        </div>
      )}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

function CodeList({ label, hint, value, onChange, max, kind }: { label: string; hint: string; value: string[]; onChange: (v: string[]) => void; max: number; kind: "region" | "language" }) {
  const [draft, setDraft] = useState("");
  const names = useMemo(() => { try { return new Intl.DisplayNames([getLanguage()], { type: kind }); } catch { return null; } }, [kind]);
  const name = (c: string) => { try { return names?.of(kind === "region" ? c.toUpperCase() : c) ?? c; } catch { return c; } };
  const add = () => {
    const parts = draft.split(/[,\s]+/).map((x) => x.trim()).filter((x) => x && x.length <= max).map((x) => (kind === "region" ? x.toUpperCase() : x.toLowerCase()));
    if (parts.length) onChange([...new Set([...value, ...parts])]);
    setDraft("");
  };
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 py-1.5">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-sm">
            <b className="text-xs">{v}</b> {name(v)}
            <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="text-slate-400 hover:text-slate-700">×</button>
          </span>
        ))}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }}
          className="min-w-[6rem] flex-1 border-0 p-1 text-sm outline-none" placeholder={kind === "region" ? "ES, FR, DE" : "en, es"} />
      </div>
      <span className="mt-1 block text-xs text-slate-500">{hint}</span>
    </div>
  );
}

/* ── Send ── */

const TIMEZONES = (() => {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC"]; }
})();

/** The UTC instant of a wall-clock time in a time zone. */
export function zonedToUtc(local: string, tz: string): Date {
  const guess = new Date(`${local}:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(guess).reduce<Record<string, string>>((o, p) => ({ ...o, [p.type]: p.value }), {});
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return new Date(guess.getTime() - (asUtc - guess.getTime()));
}

function SendStep({ f, set, c, busy, onSchedule }: { f: Form; set: (p: Partial<Form>) => void; c: CampaignOut | null; busy: boolean; onSchedule: (s: { send_at: string | null; timezone: string }) => void }) {
  const t = useT();
  const fmt = useFmt();
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [when, setWhen] = useState<"now" | "later">(c?.scheduled_at ? "later" : "now");
  const [tz, setTz] = useState(c?.timezone ?? here);
  const [at, setAt] = useState(() => {
    const d = c?.scheduled_at ? new Date(c.scheduled_at) : new Date(Date.now() + 3600_000);
    const p = new Intl.DateTimeFormat("sv-SE", { timeZone: c?.timezone ?? here, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);
    return p.replace(" ", "T");
  });
  const [confirm, setConfirm] = useState(false);
  const reach = c?.estimate?.reachable ?? 0;
  const utc = when === "later" && at ? zonedToUtc(at, tz) : null;
  const minutes = reach ? Math.ceil(reach / f.rate_per_minute) : 0;
  const cap = useCapacity(c?.tenant_id ?? "").data;
  // More people than the mailbox may mail in a day: it goes out over several days.
  const perDay = cap?.daily_limit ?? null;
  const today = perDay ? Math.max(0, perDay - (cap?.sent_last_day ?? 0)) : null;
  const days = perDay && today != null && reach > today ? 1 + Math.ceil((reach - today) / perDay) : 1;
  const checks = [
    { ok: !!f.template_id && c?.template_status === "approved", text: t("campaigns.ready.template") },
    { ok: !!f.subject.trim(), text: t("campaigns.ready.subject") },
    { ok: reach > 0, text: t("campaigns.ready.audience", { count: reach }) },
    { ok: !!c?.mail_server, text: t("campaigns.ready.mail") },
  ];
  const ready = checks.every((x) => x.ok) && !!c;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4">
        <Box title={t("campaigns.send.when")}>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["now", "later"] as const).map((w) => (
              <button key={w} type="button" onClick={() => setWhen(w)}
                className={cx("flex items-start gap-3 rounded-xl p-4 text-left ring-2 transition", when === w ? "bg-brand/5 ring-brand" : "ring-slate-200 hover:ring-slate-300")}>
                {w === "now" ? <Send className="mt-0.5 size-5 text-brand" /> : <CalendarClock className="mt-0.5 size-5 text-brand" />}
                <span><b className="block text-sm">{t(`campaigns.send.${w}`)}</b><span className="text-xs text-slate-500">{t(`campaigns.send.${w}Hint`)}</span></span>
              </button>
            ))}
          </div>
          {when === "later" && (
            <div className="mt-4 grid gap-3 sm:grid-cols-2" data-tour="campaign-schedule">
              <L label={t("campaigns.send.at")}><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className={inputCls} /></L>
              <L label={t("campaigns.send.tz")}>
                <select value={tz} onChange={(e) => setTz(e.target.value)} className={inputCls}>{TIMEZONES.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}</select>
              </L>
              {utc && <p className="text-xs text-slate-500 sm:col-span-2">{t("campaigns.send.yourTime", { at: utc.toLocaleString(getLanguage()) })}</p>}
            </div>
          )}
        </Box>
        {days > 1 && perDay && cap && (
          <Alert tone="info">
            <p className="font-semibold">{t("campaigns.send.daysTitle", { count: days })}</p>
            <p className="mt-1">{t(cap.kind === "other" ? "campaigns.send.daysOther" : "campaigns.send.daysGmail", { email: cap.from_email ?? "", limit: fmt.num(perDay), server: fmt.num(cap.server_limit ?? perDay), reach: fmt.num(reach) })}</p>
            <p className="mt-1">{t("campaigns.send.daysTip")} <Link to="/campaigns/mail-settings#server" className="font-medium underline">{t("campaigns.send.daysLink")}</Link></p>
          </Alert>
        )}
        <Box title={t("campaigns.send.options")}>
          <div className="space-y-4">
            <L label={t("campaigns.send.rate", { n: f.rate_per_minute })} hint={!reach ? undefined : days > 1 ? t("campaigns.send.rateHintDays") : t("campaigns.send.rateHint", { minutes })}>
              <input type="range" min={10} max={2000} step={10} value={f.rate_per_minute} onChange={(e) => set({ rate_per_minute: Number(e.target.value) })} className="w-full accent-[var(--brand-primary)]" />
            </L>
            <Check label={t("campaigns.send.trackOpens")} hint={t("campaigns.send.trackOpensHint")} checked={f.track_opens} onChange={(v) => set({ track_opens: v })} />
            <Check label={t("campaigns.send.trackClicks")} hint={t("campaigns.send.trackClicksHint")} checked={f.track_clicks} onChange={(v) => set({ track_clicks: v })} />
          </div>
        </Box>
      </div>
      <aside className="h-fit space-y-4 lg:sticky lg:top-4">
        <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/80">
          <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.ready.title")}</div>
          <ul className="space-y-2">
            {checks.map((x) => (
              <li key={x.text} className="flex items-center gap-2 text-sm">
                {x.ok ? <CheckCircle2 className="size-4 text-emerald-500" /> : <XCircle className="size-4 text-slate-300" />}
                <span className={x.ok ? "text-slate-800" : "text-slate-500"}>{x.text}</span>
              </li>
            ))}
          </ul>
          {!c && <p className="mt-3 text-xs text-slate-500">{t("campaigns.ready.saveFirst")}</p>}
          <Button className="mt-4 w-full" disabled={!ready || (when === "later" && !utc)} busy={busy} onClick={() => setConfirm(true)} data-tour="campaign-send">
            {when === "now" ? <><Send className="size-4" />{t("campaigns.send.sendNow", { count: reach })}</> : <><CalendarClock className="size-4" />{t("campaigns.send.schedule")}</>}
          </Button>
          {reach > 0 && <p className="mt-2 text-center text-xs text-slate-500">{t("campaigns.send.toPeople", { n: fmt.num(reach) })}</p>}
        </div>
      </aside>
      {confirm && (
        <Modal title={when === "now" ? t("campaigns.send.confirmNowTitle") : t("campaigns.send.confirmLaterTitle")} onClose={() => setConfirm(false)}>
          <p className="text-sm text-slate-600">
            {when === "now" ? t("campaigns.send.confirmNow", { count: reach }) : t("campaigns.send.confirmLater", { count: reach, at: utc?.toLocaleString(getLanguage()) ?? "" })}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
            <Button busy={busy} onClick={() => { onSchedule({ send_at: utc ? utc.toISOString() : null, timezone: tz }); setConfirm(false); }}>
              {when === "now" ? <Send className="size-4" /> : <CalendarClock className="size-4" />}{t("campaigns.send.confirm")}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ── Report ── */

function ReportView({ c }: { c: CampaignOut }) {
  const t = useT();
  const fmt = useFmt();
  const nav = useNavigate();
  const changed = useCampaignsChanged();
  const live = c.status === "sending" || c.status === "paused";
  const r = useReport(c.id, live);
  const run = useRunning().data?.find((x) => x.id === c.id);
  const [preview, setPreview] = useState(false);
  const [status, setStatus] = useState("");
  const list = useRef<HTMLDivElement>(null);
  /** A tile lists its people below; pressed again it shows everyone. */
  const tile = (v: string) => ({
    on: !!v && status === v,
    onClick: () => { setStatus(v === status ? "" : v); list.current?.scrollIntoView({ behavior: "smooth", block: "start" }); },
  });
  const act = useMutation({
    mutationFn: (a: "pause" | "resume" | "cancel" | "duplicate" | "retry-failed") => call(api.POST(`/api/v1/campaigns/{campaign_id}/${a}` as "/api/v1/campaigns/{campaign_id}/pause", { params: { path: { campaign_id: c.id } } })),
    onSuccess: (d, a) => { changed(); if (a === "duplicate") nav(`/campaigns/${d.id}`); },
  });
  const s = r.data?.campaign ?? c;
  const done = s.sent + s.failed + s.bounced + s.skipped;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/campaigns" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><ArrowLeft className="size-5" /></Link>
        <div className="min-w-0 flex-1" data-tour="page-title">
          <h1 className="font-display truncate text-2xl text-slate-900"><Signature>{c.name}</Signature></h1>
          <p className="truncate text-sm text-slate-500">{c.subject} · {c.tenant_name}{c.template_name ? ` · ${c.template_name}` : ""}</p>
        </div>
        <Badge tone={statusTone(s.status)}>{t(`campaigns.status.${s.status}`)}</Badge>
        <Button variant="secondary" onClick={() => setPreview(true)}><Eye className="size-4" />{t("campaigns.designer.preview")}</Button>
        {c.can_manage && s.status === "sending" && <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate("pause")}><Pause className="size-4" />{t("campaigns.pause")}</Button>}
        {c.can_manage && s.status === "paused" && <Button busy={act.isPending} onClick={() => act.mutate("resume")}><Play className="size-4" />{t("campaigns.resume")}</Button>}
        {c.can_manage && live && <Button variant="danger" onClick={() => { if (window.confirm(t("campaigns.confirmCancel"))) act.mutate("cancel"); }}><XCircle className="size-4" />{t("campaigns.cancel")}</Button>}
        {c.can_manage && <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate("duplicate")}><Copy className="size-4" />{t("campaigns.duplicate")}</Button>}
      </div>
      {act.error && <Alert>{act.error.message}</Alert>}
      {s.status_note && <Alert tone="info">{s.status_note}</Alert>}
      {c.can_manage && !!r.data?.retryable && s.status !== "cancelled" && (
        <Alert tone="info">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("campaigns.run.retryText", { count: r.data.retryable })}</span>
            <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate("retry-failed")}><RotateCw className="size-4" />{t("campaigns.run.retry")}</Button>
          </div>
        </Alert>
      )}

      {live && (
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
          <div className="mb-2 flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium">{run ? t(`campaigns.run.state.${stateOf(run)}`) : t("campaigns.r.progress")}</span>
            <span className="tabular-nums text-slate-500"><b className="mr-2 text-lg text-slate-900">{percentOf(done, s.total)}%</b>{fmt.num(done)} / {fmt.num(s.total)}</span>
          </div>
          {run ? <RunBar c={run} className="h-3" /> : <div className="h-3 rounded-full bg-slate-100" />}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div>{run ? <RunNote c={run} /> : s.status === "paused" ? t("campaigns.r.paused") : t("campaigns.r.live")}</div>
            {run && c.can_manage && <RunActions c={run} only="try" />}
          </div>
          {c.can_manage && <SpeedBar c={c} />}
        </div>
      )}

      {!r.data ? <div className="flex justify-center py-16"><Spinner /></div> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" data-tour="report-kpis">
            <Big {...tile("")} icon={Users} label={t("campaigns.r.recipients")} value={fmt.num(s.total)} sub={t("campaigns.r.skipped", { count: s.skipped })} tone="from-slate-700 to-slate-900" />
            <Big {...tile("sent")} icon={MailCheck} label={t("campaigns.r.delivered")} value={fmt.num(s.sent)} sub={pct(r.data.delivery_rate)} tone="from-emerald-500 to-teal-600" />
            <Big {...tile("opened")} icon={MailOpen} label={t("campaigns.r.opened")} value={pct(r.data.open_rate)} sub={t("campaigns.r.openedSub", { people: s.opened, opens: r.data.opens })} tone="from-sky-500 to-blue-600" />
            <Big {...tile("clicked")} icon={MousePointerClick} label={t("campaigns.r.clicked")} value={pct(r.data.click_rate)} sub={t("campaigns.r.ctor", { rate: pct(r.data.click_to_open) })} tone="from-violet-500 to-fuchsia-600" />
            <Big {...tile("bounced")} icon={Undo2} label={t("campaigns.r.bounced")} value={r.data.bounce_reading || s.bounced > 0 ? fmt.num(s.bounced) : "–"} sub={r.data.bounce_reading || s.bounced > 0 ? t("campaigns.r.bouncedSub", { rate: pct((100 * s.bounced) / Math.max(1, s.sent + s.bounced)) }) : t("campaigns.r.bouncedOff")} tone="from-amber-500 to-orange-600" />
            <Big {...tile("failed")} icon={MailX} label={t("campaigns.r.failed")} value={fmt.num(s.failed)} sub={t("campaigns.r.unsubs", { count: s.unsubscribed, rate: pct(r.data.unsubscribe_rate) })} tone="from-rose-500 to-orange-500" />
          </div>
          {s.sent + s.bounced > 0 && (
            <p className="text-sm text-slate-500">
              {t(r.data.bounce_reading ? "campaigns.r.sentNoteReading" : "campaigns.r.sentNote")}
              {!r.data.bounce_reading && c.can_manage && <>{" "}<Link className="text-brand underline" to="/campaigns/mail-settings#server">{t("campaigns.r.turnOnBounces")}</Link></>}
            </p>
          )}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Panel title={t("campaigns.r.funnel")} icon={BarChart3}>
              <Funnel steps={[
                { label: t("campaigns.r.recipients"), v: s.total, c: "#475569" },
                { label: t("campaigns.r.delivered"), v: s.sent, c: "#10b981" },
                { label: t("campaigns.r.opened"), v: s.opened, c: "#0ea5e9" },
                { label: t("campaigns.r.clicked"), v: s.clicked, c: "#8b5cf6" },
              ]} />
              <div className="mt-5">
                <Split total={s.total} parts={[
                  { label: t("campaigns.rstatus.sent"), value: s.sent, color: "#10b981" },
                  { label: t("campaigns.rstatus.bounced"), value: s.bounced, color: "#f97316" },
                  { label: t("campaigns.rstatus.failed"), value: s.failed, color: "#ef4444" },
                  { label: t("campaigns.rstatus.skipped"), value: s.skipped, color: "#f59e0b" },
                  { label: t("campaigns.rstatus.queued"), value: s.queued, color: "#cbd5e1" },
                ]} />
              </div>
            </Panel>
            <Panel title={t("campaigns.r.activity")} icon={Clock} note={t("campaigns.r.activityNote")}>
              {r.data.hours.length ? (
                <Columns points={r.data.hours.map((h) => ({ ...h, at: h.at }))} height={180} ariaLabel={t("campaigns.r.activity")}
                  label={(p) => new Date(String(p.at)).toLocaleString(getLanguage(), { weekday: "short", hour: "numeric" })}
                  series={[{ key: "opens", label: t("campaigns.r.opens"), color: "#0ea5e9" }, { key: "clicks", label: t("campaigns.r.clicks"), color: "#8b5cf6" }]} />
              ) : <p className="text-sm text-slate-500">{t("campaigns.r.noActivity")}</p>}
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={t("campaigns.r.links")} icon={Link2}>
              {!r.data.links.length ? <p className="text-sm text-slate-500">{t("campaigns.r.noClicks")}</p> : (
                <ul className="space-y-2">
                  {r.data.links.map((l) => {
                    const max = r.data.links[0]?.clicks || 1;
                    return (
                      <li key={l.url} className="text-sm">
                        <div className="mb-1 flex justify-between gap-3"><a href={l.url} target="_blank" rel="noreferrer" className="truncate text-brand hover:underline">{l.url}</a><span className="shrink-0 tabular-nums text-slate-600">{l.clicks} · {t("campaigns.r.people", { count: l.people })}</span></div>
                        <div className="h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full bg-violet-500" style={{ width: `${(100 * l.clicks) / max}%` }} /></div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
            <Panel title={t("campaigns.r.byAccount")} icon={Users}>
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="py-1">{t("campaigns.account")}</th><th className="py-1 text-right">{t("campaigns.r.delivered")}</th><th className="py-1 text-right">{t("campaigns.r.opened")}</th><th className="py-1 text-right">{t("campaigns.r.clicked")}</th><th className="py-1 text-right">{t("campaigns.r.bounced")}</th><th className="py-1 text-right">{t("campaigns.r.failed")}</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {r.data.accounts.map((a) => (
                    <tr key={a.tenant_id}><td className="py-1.5">{a.tenant_name}</td><td className="py-1.5 text-right tabular-nums">{a.sent}</td><td className="py-1.5 text-right tabular-nums">{a.opened}</td><td className="py-1.5 text-right tabular-nums">{a.clicked}</td><td className="py-1.5 text-right tabular-nums">{a.bounced}</td><td className="py-1.5 text-right tabular-nums">{a.failed}</td></tr>
                  ))}
                </tbody>
              </table>
              {s.bounced > 0 && (
                <div className="mt-4">
                  <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-orange-600"><Undo2 className="size-3.5" />{t("campaigns.r.bounceReasons")}</div>
                  <ul className="space-y-1 text-sm">
                    {Object.entries(r.data.bounces).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                      <li key={k} className="flex justify-between gap-3"><span className="text-slate-700">{t(`campaigns.bounce.kind.${k}`)}</span><b className="tabular-nums">{fmt.num(n)}</b></li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-slate-500">{t("campaigns.r.bounceNote")}</p>
                </div>
              )}
              {r.data.errors.length > 0 && (
                <div className="mt-4">
                  <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-red-500"><AlertTriangle className="size-3.5" />{t("campaigns.r.errors")}</div>
                  <ul className="space-y-1 text-sm">{r.data.errors.map((e, i) => <li key={i} className="flex justify-between gap-3"><span className="truncate text-slate-700">{String(e.error)}</span><b className="tabular-nums">{String(e.count)}</b></li>)}</ul>
                </div>
              )}
            </Panel>
          </div>
          <div ref={list} className="scroll-mt-4"><Recipients id={c.id} status={status} onStatus={setStatus} /></div>
        </>
      )}
      {preview && <PreviewModal campaignId={c.id} subject={c.subject} onClose={() => setPreview(false)} />}
    </div>
  );
}

/** How fast a started campaign goes: applies from the next half minute on, without stopping it. */
function SpeedBar({ c }: { c: CampaignOut }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const [rate, setRate] = useState(c.rate_per_minute);
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/{campaign_id}/speed", { params: { path: { campaign_id: c.id } }, body: { rate_per_minute: rate } })),
    onSuccess: changed,
  });
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-sm">
      <label className="flex min-w-64 flex-1 items-center gap-3">
        <span className="shrink-0 text-slate-600">{t("campaigns.send.rate", { n: rate })}</span>
        <input type="range" min={10} max={2000} step={10} value={rate} onChange={(e) => { setRate(Number(e.target.value)); save.reset(); }} className="w-full accent-[var(--brand-primary)]" />
      </label>
      <Button variant="secondary" className="!py-1.5" disabled={rate === c.rate_per_minute} busy={save.isPending} onClick={() => save.mutate()}>{t("campaigns.run.setSpeed")}</Button>
      <p className="w-full text-xs text-slate-500">{t("campaigns.run.speedHint")}</p>
      {save.error && <Alert>{save.error.message}</Alert>}
    </div>
  );
}

function Big({ icon: Icon, label, value, sub, tone, on, onClick }: { icon: LucideIcon; label: string; value: string; sub: string; tone: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cx("relative overflow-hidden rounded-2xl bg-gradient-to-br p-4 text-left text-white shadow-md transition hover:-translate-y-0.5", on && "ring-2 ring-slate-900 ring-offset-2", tone)}>
      <Icon className="absolute -right-3 -top-3 size-20 opacity-15" />
      <div className="text-xs font-semibold uppercase tracking-wider text-white/75">{label}</div>
      <div className="font-display mt-1 text-3xl tabular-nums">{value}</div>
      <div className="mt-1 truncate text-xs text-white/80">{sub}</div>
    </button>
  );
}

function Funnel({ steps }: { steps: { label: string; v: number; c: string }[] }) {
  const max = Math.max(1, steps[0]?.v ?? 1);
  return (
    <div className="space-y-2">
      {steps.map((s, i) => (
        <div key={s.label} className="flex items-center gap-3">
          <span className="w-24 shrink-0 text-xs text-slate-500">{s.label}</span>
          <div className="relative h-8 flex-1 overflow-hidden rounded-lg bg-slate-50">
            <div className="h-full rounded-lg transition-all duration-700" style={{ width: `${Math.max(2, (100 * s.v) / max)}%`, background: s.c }} />
            <span className="absolute inset-y-0 left-2 flex items-center text-sm font-semibold text-white mix-blend-luminosity">{s.v.toLocaleString()}</span>
          </div>
          <span className="w-12 shrink-0 text-right text-xs tabular-nums text-slate-500">{i ? pct((100 * s.v) / max) : ""}</span>
        </div>
      ))}
    </div>
  );
}

function Recipients({ id, status, onStatus }: { id: string; status: string; onStatus: (v: string) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [status]);
  const r = useQuery({
    queryKey: ckeys.recipients(id, status, q, page),
    placeholderData: (p) => p,
    queryFn: () => call(api.GET("/api/v1/campaigns/{campaign_id}/recipients", {
      params: { path: { campaign_id: id }, query: { status: (status || undefined) as never, q: q || undefined, page, size: 25 } },
    })),
  });
  const pages = Math.max(1, Math.ceil((r.data?.total ?? 0) / 25));
  return (
    <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80" data-tour="report-recipients">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
        <h2 className="mr-2 font-semibold">{t("campaigns.r.recipientsTitle")}</h2>
        {["", "sent", "opened", "clicked", "bounced", "failed", "skipped", "unsubscribed", "queued"].map((s) => (
          <button key={s} onClick={() => onStatus(s)}
            className={cx("rounded-full px-2.5 py-1 text-xs font-medium", status === s ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
            {s ? t(`campaigns.rstatus.${s}`) : t("campaigns.all")}
          </button>
        ))}
        <div className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-slate-400" />
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t("campaigns.contacts.search")} className="w-56 rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-sm" />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="px-3 py-2">{t("campaigns.contacts.col.email")}</th><th className="px-3 py-2">{t("campaigns.account")}</th><th className="px-3 py-2">{t("campaigns.col.status")}</th><th className="px-3 py-2">{t("campaigns.r.sentAt")}</th><th className="px-3 py-2 text-right">{t("campaigns.r.opens")}</th><th className="px-3 py-2 text-right">{t("campaigns.r.clicks")}</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!r.data ? <EmptyRow cols={6}><Spinner /></EmptyRow> : !r.data.items.length ? <EmptyRow cols={6}>{t("campaigns.r.noRecipients")}</EmptyRow> : r.data.items.map((x) => (
              <tr key={x.id}>
                <td className="px-3 py-2"><div className="font-medium">{x.email}</div>{x.name && <div className="text-xs text-slate-500">{x.name}</div>}</td>
                <td className="px-3 py-2 text-slate-600">{x.tenant_name}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    <Badge tone={statusTone(x.status)}>{t(`campaigns.rstatus.${x.status}`)}</Badge>
                    {x.opened_at && <Badge tone="blue">{t("campaigns.rstatus.opened")}</Badge>}
                    {x.clicked_at && <Badge tone="green">{t("campaigns.rstatus.clicked")}</Badge>}
                    {x.unsubscribed_at && <Badge tone="red"><UserMinus className="mr-0.5 inline size-3" />{t("campaigns.rstatus.unsubscribed")}</Badge>}
                  </div>
                  {x.bounce_kind && <div className="mt-0.5 text-xs text-slate-600">{t(`campaigns.bounce.kind.${x.bounce_kind}`)}{x.bounced_at ? ` · ${fmtDate(x.bounced_at)}` : ""}</div>}
                  {x.error && <div className="mt-0.5 max-w-sm truncate text-xs text-red-600" title={x.error}>{x.error}</div>}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">{fmtDate(x.sent_at)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{x.opens}</td>
                <td className="px-3 py-2 text-right tabular-nums">{x.clicks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-3 py-2 text-sm">
          <Button variant="secondary" className="!py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>
          <span className="text-slate-500">{t("campaigns.pageOf", { page, pages })}</span>
          <Button variant="secondary" className="!py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</Button>
        </div>
      )}
    </div>
  );
}

/** Audience: the external contacts (another system's users), by activity category. */
function ExternalBox({ sender, tags, onTags }: { sender: string; tags: string[]; onTags: (v: string[]) => void }) {
  const t = useT();
  const fmt = useFmt();
  const q = useQuery({
    queryKey: [...ckeys.all, "external", "summary", sender, "below"],
    enabled: !!sender,
    queryFn: () => call(api.GET("/api/v1/campaigns/external/summary", { params: { query: { tenant_id: sender, below: true } } })),
  });
  const cats = q.data?.categories ?? [];
  const l = useExtLabels(cats);
  if (!q.data?.total) return null;
  const s = q.data;
  const flip = (tag: string) => onTags(tags.includes(tag) ? tags.filter((x) => x !== tag) : [...tags, tag]);
  const allOn = tags.includes("external");
  return (
    <Box title={t("campaigns.aud.external")} aside={<Link to="/campaigns/contacts?tab=external" className="text-xs font-medium text-brand hover:underline">{t("campaigns.aud.externalManage")}</Link>}>
      <p className="mb-3 text-sm text-slate-500">{t("campaigns.aud.externalHint")}</p>
      <button type="button" aria-pressed={allOn} onClick={() => flip("external")}
        className={cx("mb-3 flex w-full items-center justify-between gap-3 rounded-xl p-2.5 text-left ring-1 transition", allOn ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
        <span className="text-sm font-medium">{t("campaigns.aud.externalAll")}</span>
        <b className="font-display text-xl tabular-nums">{fmt.num(s.total)}</b>
      </button>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {EXT_STAGES.map((st) => (
          <div key={st}>
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span className={cx("size-2 rounded-full", EXT_TONE[st]?.dot)} />{l.stage(st)}
            </div>
            <div className="space-y-1.5">
              {cats.filter((c) => c.stage === st).map((c) => {
                const on = tags.includes(c.tag);
                const n = s.by_category[c.key] ?? 0;
                return (
                  <button key={c.key} type="button" aria-pressed={on} disabled={!n && !on} onClick={() => flip(c.tag)} title={c.tag}
                    className={cx("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ring-1 transition disabled:opacity-40",
                      on ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
                    <span>{l.win(c.window)}</span>
                    <b className="tabular-nums">{fmt.num(n)}</b>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Box>
  );
}

/** Audience: build the campaign on our own contacts, the external ones, or both. */
function BookBox({ sender, value, onChange }: { sender: string; value: Audience["contacts"]; onChange: (v: Audience["contacts"]) => void }) {
  const t = useT();
  const fmt = useFmt();
  const ext = useQuery({
    queryKey: [...ckeys.all, "external", "summary", sender, "below"],
    enabled: !!sender,
    queryFn: () => call(api.GET("/api/v1/campaigns/external/summary", { params: { query: { tenant_id: sender, below: true } } })),
  });
  const opts: { v: Audience["contacts"]; title: string; text: string; n?: number }[] = [
    { v: "internal", title: t("campaigns.aud.book.internal"), text: t("campaigns.aud.book.internalHint") },
    { v: "external", title: t("campaigns.aud.book.external"), text: t("campaigns.aud.book.externalHint"), n: ext.data?.total },
    { v: "all", title: t("campaigns.aud.book.all"), text: t("campaigns.aud.book.allHint") },
  ];
  return (
    <Box title={t("campaigns.aud.book.title")}>
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
        {opts.map((o) => {
          const on = value === o.v;
          return (
            <button key={o.v} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.v)}
              className={cx("rounded-xl p-3 text-left ring-1 transition", on ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{o.title}</span>
                {o.n != null && <b className="font-display text-lg tabular-nums">{fmt.num(o.n)}</b>}
              </span>
              <span className={cx("mt-1 block text-xs", on ? "text-slate-300" : "text-slate-500")}>{o.text}</span>
            </button>
          );
        })}
      </div>
    </Box>
  );
}
