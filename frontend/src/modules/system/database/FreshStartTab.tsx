import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Eraser, Eye, Lock, Mail, ShieldAlert, Smartphone } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Modal, Spinner, cx } from "@/ui";
import { useFmt } from "./DatabasePage";

type Info = Schemas["CleanupInfo"];
type Group = Schemas["CleanupGroupOut"];
type Preview = Schemas["CleanupPreviewOut"];
type RunOut = Schemas["CleanupRunOut"];
const BASE = "/api/v1/system/database/cleanup";

/** Keep `key` (and what it needs) or clear it (and what needs it). */
function toggle(groups: Group[], keep: Set<string>, key: string, on: boolean): Set<string> {
  const next = new Set(keep);
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
  const add = (k: string) => { if (next.has(k)) return; next.add(k); byKey[k]?.requires.forEach(add); };
  const drop = (k: string) => { if (!next.has(k)) return; next.delete(k); groups.filter((g) => g.requires.includes(k)).forEach((g) => drop(g.key)); };
  if (on) add(key); else drop(key);
  return next;
}

export function FreshStartTab({ goBackups }: { goBackups: () => void }) {
  const t = useT();
  const f = useFmt();
  const info = useQuery({ queryKey: ["db-panel", "cleanup"], queryFn: () => call(api.GET(BASE)) });
  const [keep, setKeep] = useState<Set<string> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<RunOut | null>(null);
  useEffect(() => {
    if (info.data && keep === null) setKeep(new Set(info.data.groups.filter((g) => g.keep_by_default).map((g) => g.key)));
  }, [info.data, keep]);
  const preview = useMutation({ mutationFn: (k: string[]) => call(api.POST(`${BASE}/preview`, { body: { keep: k } })) });
  if (info.isPending || keep === null) return <Spinner />;
  if (info.error) return <Alert>{info.error.message}</Alert>;
  const d = info.data;
  const set = (key: string, on: boolean) => { setKeep(toggle(d.groups, keep, key, on)); preview.reset(); };
  const activity = d.groups.filter((g) => g.kind === "activity");
  const master = d.groups.filter((g) => g.kind === "master");

  if (done) return <Done out={done} onAgain={() => { setDone(null); preview.reset(); void info.refetch(); }} goBackups={goBackups} />;

  return (
    <div className="space-y-6">
      <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div>
          <p className="font-semibold">{t("dbp.fresh.introTitle")}</p>
          <p className="mt-1">{t("dbp.fresh.intro")}</p>
          <p className="mt-2 text-amber-800">
            {d.last_backup_at ? t("dbp.fresh.lastBackup", { when: f.ago(d.last_backup_at) }) : t("dbp.fresh.noBackup")}{" "}
            <button type="button" onClick={goBackups} className="font-medium underline underline-offset-2">{t("dbp.fresh.openBackups")}</button>
          </p>
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <GroupCard title={t("dbp.fresh.activityTitle")} text={t("dbp.fresh.activityText")} groups={activity} all={d.groups} keep={keep} onChange={set} />
        <div className="space-y-4">
          <GroupCard title={t("dbp.fresh.masterTitle")} text={t("dbp.fresh.masterText")} groups={master} all={d.groups} keep={keep} onChange={set} />
          <Card title={t("dbp.fresh.alwaysTitle")}>
            <ul className="grid gap-2 sm:grid-cols-2">
              {d.always_kept.map((k) => (
                <li key={k} className="flex items-start gap-2 text-sm text-slate-700">
                  <Lock className="mt-0.5 size-3.5 shrink-0 text-slate-400" />{t(`dbp.fresh.always.${k}`)}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      <Card title={t("dbp.fresh.previewTitle")}>
        {!preview.data ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" busy={preview.isPending} onClick={() => preview.mutate([...keep])}><Eye className="mr-1 size-4" />{t("dbp.fresh.preview")}</Button>
            <span className="text-xs text-slate-500">{t("dbp.fresh.previewHint")}</span>
          </div>
        ) : <PreviewView p={preview.data} />}
        {preview.error && <div className="mt-3"><Alert>{preview.error.message}</Alert></div>}
        {preview.data && (
          <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <Button variant="secondary" onClick={() => preview.mutate([...keep])} busy={preview.isPending}>{t("dbp.fresh.recount")}</Button>
            <Button variant="danger" disabled={preview.data.removed_total === 0} onClick={() => setConfirming(true)}><Eraser className="mr-1 size-4" />{t("dbp.fresh.continue")}</Button>
          </div>
        )}
      </Card>

      {confirming && preview.data && (
        <ConfirmModal info={d} word={d.confirm_word} title={t("dbp.fresh.confirmTitle")} text={t("dbp.fresh.confirmText", { n: f.num(preview.data.removed_total) })} action={t("dbp.fresh.run")}
          onRun={(b) => call(api.POST(`${BASE}/run`, { body: { keep: [...keep], ...b } }))} onClose={() => setConfirming(false)}
          onDone={(r) => { setConfirming(false); setDone(r); }} />
      )}
    </div>
  );
}

function GroupCard({ title, text, groups, all, keep, onChange }: {
  title: string; text: string; groups: Group[]; all: Group[]; keep: Set<string>; onChange: (k: string, on: boolean) => void;
}) {
  const t = useT();
  const f = useFmt();
  const name = (k: string) => t(`dbp.fresh.groups.${k}.name`);
  return (
    <Card title={title}>
      <p className="mb-4 text-sm text-slate-500">{text}</p>
      <ul className="divide-y divide-slate-100">
        {groups.map((g) => {
          const kept = keep.has(g.key);
          const neededBy = all.filter((o) => o.requires.includes(g.key) && keep.has(o.key)).map((o) => name(o.key));
          return (
            <li key={g.key} className="flex items-start justify-between gap-3 py-3">
              <Check label={name(g.key)} checked={kept} onChange={(v) => onChange(g.key, v)}
                hint={[t(`dbp.fresh.groups.${g.key}.text`), g.requires.length ? t("dbp.fresh.needs", { names: g.requires.map(name).join(", ") }) : "",
                  neededBy.length ? t("dbp.fresh.neededBy", { names: neededBy.join(", ") }) : ""].filter(Boolean).join(" ")} />
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={kept ? "green" : g.rows ? "red" : "slate"}>{kept ? t("dbp.fresh.keep") : t("dbp.fresh.clear")}</Badge>
                <span className="text-xs tabular-nums text-slate-400">{t("dbp.fresh.rows", { count: g.rows, n: f.num(g.rows) })}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function PreviewView({ p, done }: { p: Preview; done?: boolean }) {
  const t = useT();
  const f = useFmt();
  const [all, setAll] = useState(false);
  const groups = Object.entries(p.groups).sort((a, b) => b[1] - a[1]);
  if (p.removed_total === 0) return <Alert tone="success">{t("dbp.fresh.nothing")}</Alert>;
  const tables = all ? p.tables : p.tables.slice(0, 8);
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-700">{t(done ? "dbp.fresh.wereRemoved" : "dbp.fresh.willRemove", { n: f.num(p.removed_total) })}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {groups.map(([k, n]) => (
          <div key={k} className="flex items-center justify-between rounded-xl border border-red-100 bg-red-50/60 px-3 py-2 text-sm">
            <span className="text-red-900">{k === "linked" ? t("dbp.fresh.linked") : t(`dbp.fresh.groups.${k}.name`)}</span>
            <span className="font-semibold tabular-nums text-red-700">{f.num(n)}</span>
          </div>
        ))}
      </div>
      {p.groups.linked ? <p className="text-xs text-slate-500">{t("dbp.fresh.linkedHint")}</p> : null}
      <div className="-mx-1 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-slate-200 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <th className="px-3 py-2">{t("dbp.fresh.col.table")}</th><th className="px-3 py-2 text-right">{t("dbp.fresh.col.now")}</th><th className="px-3 py-2 text-right">{t("dbp.fresh.col.removed")}</th><th className="px-3 py-2 text-right">{t("dbp.fresh.col.left")}</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {tables.map((x) => (
              <tr key={x.table}>
                <td className="px-3 py-1.5 font-mono text-xs text-slate-700">{x.table}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{f.num(x.before)}</td>
                <td className="px-3 py-1.5 text-right font-medium tabular-nums text-red-700">−{f.num(x.removed)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{f.num(x.before - x.removed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.tables.length > 8 && (
        <button type="button" className="text-xs font-medium text-brand hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? t("dbp.fresh.fewer") : t("dbp.fresh.allTables", { count: p.tables.length })}
        </button>
      )}
    </div>
  );
}

type Proof = { code: string; confirm_word: string; backup_first: boolean; confirm: true };

/** The last step before data goes: one-time code (can be left out when optional), typed confirmation, backup first. */
export function ConfirmModal<R>({ info, codeOptional, word: expected, title, text, action, onRun, onClose, onDone }: {
  info: Pick<Info, "backups_ok" | "code_by_email" | "has_app">; codeOptional?: boolean; word: string; title: string; text: string; action: string;
  onRun: (proof: Proof) => Promise<R>; onClose: () => void; onDone: (r: R) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [word, setWord] = useState("");
  const [backup, setBackup] = useState(info.backups_ok);
  const [agree, setAgree] = useState(false);
  const [wait, setWait] = useState(0);
  const send = useMutation({ mutationFn: () => call(api.POST(`${BASE}/code`)), onSuccess: (r) => setWait(r.resend_after) });
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const run = useMutation({
    mutationFn: () => onRun({ code, confirm_word: word, backup_first: backup, confirm: true }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["db-panel"] }); onDone(r); },
  });
  const wordOk = word.trim().toLowerCase() === expected.trim().toLowerCase();
  const via = send.data?.via;
  const ready = ((!!via && code.length >= 6) || (!!codeOptional && !code)) && wordOk && agree;
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) run.mutate(); };
  const hint = useMemo(() => (via === "email" ? t("dbp.fresh.codeSent", { email: send.data?.sent_to ?? "", minutes: send.data?.valid_minutes ?? 10 }) : via === "app" ? t("dbp.fresh.codeApp") : undefined), [via, send.data, t]);
  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <Alert>{text}</Alert>
        <div className="rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-800">{t(codeOptional ? "dbp.remove.codeOptional" : "dbp.fresh.step1")}</p>
          {codeOptional && <p className="mt-1 text-xs text-slate-500">{t("dbp.remove.codeOptionalHint")}</p>}
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <Button type="button" variant="secondary" busy={send.isPending} disabled={wait > 0} onClick={() => send.mutate()}>
              {info.code_by_email || !info.has_app ? <Mail className="mr-1 size-4" /> : <Smartphone className="mr-1 size-4" />}
              {wait > 0 ? t("dbp.fresh.resendIn", { s: wait }) : via ? t("dbp.fresh.resend") : info.code_by_email || !info.has_app ? t("dbp.fresh.sendCode") : t("dbp.fresh.useApp")}
            </Button>
            {via && (
              <Field className="w-48" label={t("dbp.fresh.code")} name="cleanup_code" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
                value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            )}
          </div>
          {hint && <p className="mt-2 text-xs text-slate-500">{hint}</p>}
          {send.error && <div className="mt-2"><Alert>{send.error.message}</Alert></div>}
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-800">{t("dbp.fresh.step2", { word: expected })}</p>
          <Field className="mt-3 max-w-xs" label={t("dbp.fresh.typeHere")} name="confirm_word" autoComplete="off" value={word} onChange={(e) => setWord(e.target.value)}
            trailing={wordOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
        </div>
        <div className="space-y-3 rounded-xl border border-slate-200 p-4">
          <Check label={t("dbp.fresh.backupFirst")} hint={info.backups_ok ? t("dbp.fresh.backupFirstHint") : t("dbp.fresh.backupMissing")}
            checked={backup} disabled={!info.backups_ok} onChange={setBackup} />
          <Check label={t("dbp.fresh.agree")} checked={agree} onChange={setAgree} />
        </div>
        {run.error && <Alert>{run.error.message}</Alert>}
        {run.isPending && <p className="text-sm text-slate-500">{backup ? t("dbp.fresh.workingBackup") : t("dbp.fresh.working")}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={run.isPending} disabled={!ready} className={cx(ready && "!bg-red-600 !text-white !ring-red-600 hover:brightness-110")} variant="danger">
            <Eraser className="mr-1 size-4" />{action}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Done({ out, onAgain, goBackups }: { out: RunOut; onAgain: () => void; goBackups: () => void }) {
  const t = useT();
  const f = useFmt();
  return (
    <div className="space-y-4">
      <div className="flex gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-900">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" />
        <div>
          <p className="font-semibold">{t("dbp.fresh.doneTitle")}</p>
          <p className="mt-1">{t("dbp.fresh.doneText", { n: f.num(out.removed_total) })}</p>
          {out.backup_id && (
            <p className="mt-2">{t("dbp.fresh.doneBackup")}{" "}
              <button type="button" onClick={goBackups} className="font-medium underline underline-offset-2">{t("dbp.fresh.openBackups")}</button>
            </p>
          )}
        </div>
      </div>
      <Card title={t("dbp.fresh.removedTitle")}><PreviewView p={out} done /></Card>
      <div className="flex justify-end"><Button variant="secondary" onClick={onAgain}>{t("dbp.fresh.back")}</Button></div>
    </div>
  );
}
