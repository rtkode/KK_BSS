import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Schemas } from "@/api/client";
import { Alert, Badge, Button, Card, Check, Field, Spinner, cx } from "@/ui";
import { ConfirmCodeField } from "@/modules/auth/ConfirmCodeField";
import { useT } from "@/i18n";

type State = Schemas["DatabaseState"];
const KEY = ["system-database"] as const;
const STEPS = ["new", "copy", "check", "done"];

const stepIndex = (s: State["step"]) => ({ idle: 0, tested: 1, copied: 2, done: 3 })[s];

/** Move the platform to another MySQL server: the "Move server" tab of the database panel. */
export function MoveServerPanel() {
  const t = useT();
  const qc = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/system/database")) });
  const set = (s: State) => qc.setQueryData(KEY, s);
  const cancel = useMutation({ mutationFn: () => call(api.POST("/api/v1/system/database/switch/cancel")), onSuccess: set });

  if (state.isPending) return <Spinner />;
  if (state.error) return <Alert>{state.error.message}</Alert>;
  const s = state.data;
  const current = stepIndex(s.step);
  const inProgress = s.step === "tested" || s.step === "copied";

  return (
    <>
      <Card title={t("db.current")} className="mb-6">
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-700" data-testid="db-where">
          <Badge tone={s.location.kind === "server" ? "green" : "amber"}>
            {s.location.kind === "server" ? t("db.where.server") : t("db.where.thisComputer")}
          </Badge>
          <span>
            {s.location.kind === "server"
              ? t(s.location.database_on_same_machine ? "db.where.serverSame" : "db.where.serverOther", { address: s.location.address, machine: s.location.machine })
              : t(s.location.database_on_same_machine ? "db.where.localSame" : "db.where.localOther", { machine: s.location.machine })}
          </span>
        </p>
        <ServerLine info={s.current} version={s.current_version} />
        {s.managed_by_environment && (
          <div className="mt-3"><Alert tone="info">
            {t("db.envManaged")}
          </Alert></div>
        )}
      </Card>

      {!s.managed_by_environment && (
        <>
          <ol className="mb-6 grid grid-cols-4 gap-2 text-sm">
            {STEPS.map((step, i) => (
              <li key={step} className={cx("rounded-lg border px-3 py-2",
                i < current ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : i === current ? "border-brand bg-brand/10 font-medium text-brand" : "border-slate-200 text-slate-500")}>
                <span className="mr-1">{i < current ? "✓" : `${i + 1}.`}</span>{t(`db.steps.${step}`)}
              </li>
            ))}
          </ol>
          {s.read_only && (
            <div className="mb-4"><Alert>{t("db.readOnly")}</Alert></div>
          )}
          {s.step === "idle" && <TestStep onDone={set} />}
          {s.step === "tested" && <CopyStep s={s} onDone={set} />}
          {s.step === "copied" && <ActivateStep s={s} onDone={set} />}
          {s.step === "done" && (
            <Card title={t("db.switched")}>
              <Alert tone="success">
                {t("db.switchedText", { host: s.current.host, database: s.current.database })}
              </Alert>
              <div className="mt-4"><Button variant="secondary" onClick={() => cancel.mutate()}>{t("db.finish")}</Button></div>
            </Card>
          )}
          {inProgress && (
            <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
              <span className="text-slate-600">{t("db.changedMind")}</span>
              <Button variant="danger" busy={cancel.isPending} onClick={() => cancel.mutate()}>{t("db.cancelMove")}</Button>
            </div>
          )}
          {cancel.error && <div className="mt-3"><Alert>{cancel.error.message}</Alert></div>}
        </>
      )}
    </>
  );
}

function ServerLine({ info, version }: { info: { host: string; port: number; database: string; user: string }; version?: string | null }) {
  const t = useT();
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
      <div><dt className="text-xs text-slate-500">{t("setup.host")}</dt><dd className="font-mono">{info.host}:{info.port}</dd></div>
      <div><dt className="text-xs text-slate-500">{t("dashboard.database")}</dt><dd className="font-mono">{info.database}</dd></div>
      <div><dt className="text-xs text-slate-500">{t("setup.user")}</dt><dd className="font-mono">{info.user}</dd></div>
      <div><dt className="text-xs text-slate-500">{t("db.version")}</dt><dd>{version ? `MySQL ${version.split("-")[0]}` : "—"}</dd></div>
    </dl>
  );
}

function TestStep({ onDone }: { onDone: (s: State) => void }) {
  const t = useT();
  const [f, setF] = useState({ host: "", port: "3306", user: "", password: "", database: "kkbss" });
  const test = useMutation({
    mutationFn: () => call(api.POST("/api/v1/system/database/switch/test", { body: { ...f, port: Number(f.port) } })),
    onSuccess: onDone,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => { e.preventDefault(); test.mutate(); };
  return (
    <Card title={t("db.step1")}>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-slate-600">{t("db.step1Text")}</p>
        <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
          <Field label={t("setup.host")} name="host" required value={f.host} onChange={set("host")} placeholder="db.example.com" />
          <Field label={t("setup.port")} name="port" type="number" required value={f.port} onChange={set("port")} />
        </div>
        <Field label={t("setup.database")} name="database" required pattern="[A-Za-z0-9_]+" value={f.database} onChange={set("database")} hint={t("db.mustBeEmpty")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("setup.user")} name="user" required value={f.user} onChange={set("user")} autoComplete="off" />
          <Field label={t("setup.password")} name="password" type="password" required value={f.password} onChange={set("password")} autoComplete="new-password" />
        </div>
        {test.error && <Alert>{test.error.message}</Alert>}
        <div className="flex justify-end"><Button type="submit" busy={test.isPending}>{t("setup.test")}</Button></div>
      </form>
    </Card>
  );
}

export function Reauth({ label, warning, busy, error, onSubmit }: {
  label: string; warning: string; busy: boolean; error: Error | null; onSubmit: (b: { password: string; code: string | null; confirm: true }) => void;
}) {
  const t = useT();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [agree, setAgree] = useState(false);
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit({ password, code: code || null, confirm: true }); };
  return (
    <form className="mt-4 space-y-3 border-t border-slate-100 pt-4" onSubmit={submit}>
      <p className="text-sm font-medium text-slate-700">{t("db.confirmYou")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("security.yourPassword")} name="confirm_password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        <ConfirmCodeField value={code} onChange={setCode} />
      </div>
      <Check label={warning} checked={agree} onChange={setAgree} />
      {error && <Alert>{error.message}</Alert>}
      <div className="flex justify-end"><Button type="submit" busy={busy} disabled={!agree}>{label}</Button></div>
    </form>
  );
}

function CopyStep({ s, onDone }: { s: State; onDone: (s: State) => void }) {
  const t = useT();
  const copy = useMutation({
    mutationFn: (body: { password: string; code: string | null; confirm: true }) => call(api.POST("/api/v1/system/database/switch/copy", { body })),
    onSuccess: onDone,
  });
  return (
    <Card title={t("db.step2")}>
      <Alert tone="success">{t("db.connectedEmpty")}</Alert>
      <div className="mt-4">{s.target && <ServerLine info={s.target} version={s.target_version} />}</div>
      <p className="mt-4 text-sm text-slate-600">
        {t("db.copyText")}
      </p>
      <Reauth label={t("db.startCopy")} busy={copy.isPending} error={copy.error}
        warning={t("db.copyWarning")} onSubmit={(b) => copy.mutate(b)} />
    </Card>
  );
}

function ActivateStep({ s, onDone }: { s: State; onDone: (s: State) => void }) {
  const t = useT();
  const activate = useMutation({
    mutationFn: (body: { password: string; code: string | null; confirm: true }) => call(api.POST("/api/v1/system/database/switch/activate", { body })),
    onSuccess: onDone,
  });
  return (
    <Card title={t("db.step3")}>
      {s.all_match
        ? <Alert tone="success">{t("db.allMatch")}</Alert>
        : <Alert>{t("db.someDiffer")}</Alert>}
      <table className="mt-4 w-full text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="py-1.5 pr-4">{t("db.table")}</th><th className="py-1.5 pr-4 text-right">{t("db.currentCol")}</th><th className="py-1.5 pr-4 text-right">{t("db.newCol")}</th><th /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {s.counts.map((c) => (
            <tr key={c.table}>
              <td className="py-1.5 pr-4 font-mono text-xs">{c.table}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{c.source}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{c.target}</td>
              <td className="py-1.5 text-right">{c.matches ? <Badge tone="green">{t("db.match")}</Badge> : <Badge tone="red">{t("db.differs")}</Badge>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.all_match && (
        <Reauth label={t("db.switchNow")} busy={activate.isPending} error={activate.error}
          warning={t("db.switchWarning")}
          onSubmit={(b) => activate.mutate(b)} />
      )}
    </Card>
  );
}
