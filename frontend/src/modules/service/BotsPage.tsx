import { useMutation } from "@tanstack/react-query";
import { Bell, Bot, Copy, HelpCircle, Headphones, MessageCircle, MessagesSquare, Plus, Sparkles, Star } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { StatePill, stateCard, type CardState } from "@/app/CardState";
import { AccountPicker } from "./parts";
import { useBots, useServiceAccounts, useServiceChanged, type BotRow } from "./service";

const LAUNCHERS: Record<string, typeof Bot> = { chat: MessageCircle, bot: Bot, help: HelpCircle, sparkle: Sparkles, headset: Headphones };
/** The launcher icon by its stored name. */
export const launcherIcon = (name: string): typeof Bot => LAUNCHERS[name] ?? MessageCircle;

/** /service/bots — every chatbot, and a new one. */
export function BotsPage() {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const [tenant, setTenant] = useState("");
  const [adding, setAdding] = useState(false);
  const bots = useBots(tenant);
  const changed = useServiceChanged();
  const dup = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/service/bots/{bot_id}/duplicate", { params: { path: { bot_id: id } } })),
    onSuccess: (b) => { void changed(); nav(`/service/bots/${b.id}`); },
  });

  return (
    <div>
      <PageHeader refresh title={t("service.bots.title")} subtitle={t("service.bots.subtitle")}
        actions={<>
          <AccountPicker value={tenant} onChange={setTenant} />
          {canManage && <Button onClick={() => setAdding(true)} data-tour="bots-new"><Plus className="size-4" />{t("service.bots.new")}</Button>}
        </>} />
      {bots.isPending ? <Spinner /> : bots.error ? <Alert>{bots.error.message}</Alert> : !bots.data.length ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <span className="brand-tile mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl text-white"><Bot className="size-7" /></span>
          <h2 className="text-lg font-semibold text-slate-900">{t("service.bots.emptyTitle")}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t("service.bots.empty")}</p>
          {canManage && <Button className="mt-5" onClick={() => setAdding(true)}><Plus className="size-4" />{t("service.bots.new")}</Button>}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-tour="bots-grid">
          {bots.data.map((b) => <BotCard key={b.id} b={b} onOpen={() => nav(`/service/bots/${b.id}`)} onCopy={canManage ? () => dup.mutate(b.id) : undefined} showAccount={!tenant && (bots.data?.some((x) => x.tenant_id !== b.tenant_id) ?? false)} />)}
        </div>
      )}
      {adding && <NewBot onClose={() => setAdding(false)} onDone={(id) => { void changed(); nav(`/service/bots/${id}`); }} />}
    </div>
  );
}

function BotCard({ b, onOpen, onCopy, showAccount }: { b: BotRow; onOpen: () => void; onCopy?: () => void; showAccount: boolean }) {
  const t = useT();
  const Icon = launcherIcon(b.launcher_icon);
  const st: CardState = b.status === "live" ? "live" : b.status === "draft" ? "part" : "off";
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === "Enter" && onOpen()} data-state={st}
      className={cx("group relative cursor-pointer overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-lg hover:ring-slate-300", stateCard(st))}>
      <div className="sc-dim relative h-24" style={{ background: `linear-gradient(135deg, ${b.primary_color}, ${b.primary_color}cc)` }}>
        <span className="absolute bottom-3 right-4 flex size-12 items-center justify-center rounded-full bg-white/95 shadow-lg" style={{ color: b.primary_color }}><Icon className="size-6" /></span>
        <div className="absolute left-4 top-3 flex gap-1.5">
          <StatePill state={st}>{t(`service.bots.status.${b.status}`)}</StatePill>
          {b.ai && <span className="inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-xs font-medium text-violet-700"><Sparkles className="size-3" />AI</span>}
        </div>
      </div>
      <div className="p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate font-semibold text-slate-900">{b.name}</h3>
            <p className="truncate text-xs text-slate-500">{showAccount ? `${b.tenant_name} · ` : ""}{b.languages.map((l) => l.toUpperCase()).join(" · ")}</p>
          </div>
          {onCopy && <button type="button" title={t("service.bots.duplicate")} onClick={(e) => { e.stopPropagation(); onCopy(); }} className="rounded-lg p-1.5 text-slate-400 opacity-0 transition hover:bg-slate-100 hover:text-slate-700 group-hover:opacity-100"><Copy className="size-4" /></button>}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
          <Stat icon={MessagesSquare} v={String(b.chats)} label={t("service.bots.chats")} />
          <Stat icon={Star} v={b.avg_rating == null ? "—" : b.avg_rating.toFixed(1)} label={t("service.bots.rating")} />
          <Stat icon={Bell} v={String(b.open_alerts)} label={t("service.bots.alerts")} bad={b.open_alerts > 0} />
        </div>
        <p className="mt-3 text-[11px] text-slate-400">{t("service.bots.updated", { at: fmtDate(b.updated_at) })}</p>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, v, label, bad }: { icon: typeof Bot; v: string; label: string; bad?: boolean }) {
  return (
    <div className={cx("rounded-lg py-1.5", bad ? "bg-red-50 text-red-700" : "bg-slate-50 text-slate-700")}>
      <div className="flex items-center justify-center gap-1 font-semibold tabular-nums"><Icon className="size-3.5 opacity-60" />{v}</div>
      <div className="text-[10px] uppercase tracking-wide opacity-60">{label}</div>
    </div>
  );
}

function NewBot({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const t = useT();
  const accounts = useServiceAccounts();
  const own = accounts.data?.filter((a) => a.enabled) ?? [];
  const [tenant, setTenant] = useState("");
  const [name, setName] = useState("");
  const [lang, setLang] = useState<"en" | "es">("en");
  const [both, setBoth] = useState(true);
  const [color, setColor] = useState("#4F46E5");
  const [starter, setStarter] = useState(true);
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/bots", {
      body: {
        tenant_id: tenant || null, name: name.trim(), default_language: lang,
        languages: both ? ["en", "es"] : [lang], primary_color: color, starter_articles: starter,
      },
    })),
    onSuccess: (b) => onDone(b.id),
  });
  return (
    <Modal title={t("service.bots.new")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        {own.length > 1 && (
          <Select label={t("service.account")} value={tenant} onChange={(e) => setTenant(e.target.value)}
            options={[{ value: "", label: t("service.ownAccount") }, ...own.filter((a) => !a.own).map((a) => ({ value: a.id, label: a.name }))]} />
        )}
        <Field label={t("service.bots.name")} value={name} onChange={(e) => setName(e.target.value)} required autoFocus placeholder={t("service.bots.namePh")} />
        <div className="grid grid-cols-2 gap-3">
          <Select label={t("service.bots.defaultLanguage")} value={lang} onChange={(e) => setLang(e.target.value as "en" | "es")}
            options={[{ value: "en", label: "English" }, { value: "es", label: "Español" }]} />
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.bots.color")}</span>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-[38px] w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1" />
          </label>
        </div>
        <Check label={t("service.bots.bothLanguages")} checked={both} onChange={setBoth} />
        <Check label={t("service.bots.starter")} hint={t("service.bots.starterHint")} checked={starter} onChange={setStarter} />
        {create.error && <Alert>{create.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={create.isPending} disabled={!name.trim()}>{t("service.bots.create")}</Button>
        </div>
      </form>
    </Modal>
  );
}
