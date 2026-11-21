import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { Alert, Badge, Button, Card, Check, Field, Spinner, cx } from "@/ui";

type State = Schemas["DatabaseState"];
const KEY = ["system-database"] as const;
const STEPS = ["New server", "Copy data", "Check and switch", "Done"];

const stepIndex = (s: State["step"]) => ({ idle: 0, tested: 1, copied: 2, done: 3 })[s];

export function DatabasePage() {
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
      <PageHeader title="Database server"
        subtitle="Move the platform to a different MySQL server. Each step waits for you; nothing moves until you confirm it." />
      <Card title="Current server" className="mb-6">
        <ServerLine info={s.current} version={s.current_version} />
        {s.managed_by_environment && (
          <div className="mt-3"><Alert tone="info">
            This server is set in the environment (DB_* variables), so it can't be changed here. To move, update those
            variables on the server and restart the API.
          </Alert></div>
        )}
      </Card>

      {!s.managed_by_environment && (
        <>
          <ol className="mb-6 grid grid-cols-4 gap-2 text-sm">
            {STEPS.map((label, i) => (
              <li key={label} className={cx("rounded-lg border px-3 py-2",
                i < current ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : i === current ? "border-brand bg-brand/10 font-medium text-brand" : "border-slate-200 text-slate-500")}>
                <span className="mr-1">{i < current ? "✓" : `${i + 1}.`}</span>{label}
              </li>
            ))}
          </ol>
          {s.read_only && (
            <div className="mb-4"><Alert>The platform is read-only until you switch or cancel. Partners can sign in and look, but can't make changes, and the Partner API is paused.</Alert></div>
          )}
          {s.step === "idle" && <TestStep onDone={set} />}
          {s.step === "tested" && <CopyStep s={s} onDone={set} />}
          {s.step === "copied" && <ActivateStep s={s} onDone={set} />}
          {s.step === "done" && (
            <Card title="Switched">
              <Alert tone="success">
                The platform now runs on {s.current.host} / {s.current.database}. The old database was not changed or
                deleted; keep it as a backup until you're sure, then remove it yourself.
              </Alert>
              <div className="mt-4"><Button variant="secondary" onClick={() => cancel.mutate()}>Finish</Button></div>
            </Card>
          )}
          {inProgress && (
            <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
              <span className="text-slate-600">Changed your mind? Cancel keeps the current server and ends read-only mode.</span>
              <Button variant="danger" busy={cancel.isPending} onClick={() => cancel.mutate()}>Cancel the move</Button>
            </div>
          )}
          {cancel.error && <div className="mt-3"><Alert>{cancel.error.message}</Alert></div>}
        </>
      )}
    </>
  );
}

function ServerLine({ info, version }: { info: { host: string; port: number; database: string; user: string }; version?: string | null }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
      <div><dt className="text-xs text-slate-500">Host</dt><dd className="font-mono">{info.host}:{info.port}</dd></div>
      <div><dt className="text-xs text-slate-500">Database</dt><dd className="font-mono">{info.database}</dd></div>
      <div><dt className="text-xs text-slate-500">User</dt><dd className="font-mono">{info.user}</dd></div>
      <div><dt className="text-xs text-slate-500">Version</dt><dd>{version ? `MySQL ${version.split("-")[0]}` : "—"}</dd></div>
    </dl>
  );
}

function TestStep({ onDone }: { onDone: (s: State) => void }) {
  const [f, setF] = useState({ host: "", port: "3306", user: "", password: "", database: "kkbss" });
  const test = useMutation({
    mutationFn: () => call(api.POST("/api/v1/system/database/switch/test", { body: { ...f, port: Number(f.port) } })),
    onSuccess: onDone,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => { e.preventDefault(); test.mutate(); };
  return (
    <Card title="Step 1: the new server">
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-slate-600">Create an empty database on the new MySQL 8 server first. This step only connects and checks; nothing is copied yet.</p>
        <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
          <Field label="Host" name="host" required value={f.host} onChange={set("host")} placeholder="db.example.com" />
          <Field label="Port" name="port" type="number" required value={f.port} onChange={set("port")} />
        </div>
        <Field label="Database name" name="database" required pattern="[A-Za-z0-9_]+" value={f.database} onChange={set("database")} hint="Must be empty." />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="User" name="user" required value={f.user} onChange={set("user")} autoComplete="off" />
          <Field label="Password" name="password" type="password" required value={f.password} onChange={set("password")} autoComplete="new-password" />
        </div>
        {test.error && <Alert>{test.error.message}</Alert>}
        <div className="flex justify-end"><Button type="submit" busy={test.isPending}>Test connection</Button></div>
      </form>
    </Card>
  );
}

function Reauth({ label, warning, busy, error, onSubmit }: {
  label: string; warning: string; busy: boolean; error: Error | null; onSubmit: (b: { password: string; code: string | null; confirm: true }) => void;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [agree, setAgree] = useState(false);
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit({ password, code: code || null, confirm: true }); };
  return (
    <form className="mt-4 space-y-3 border-t border-slate-100 pt-4" onSubmit={submit}>
      <p className="text-sm font-medium text-slate-700">Confirm it's you</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your password" name="confirm_password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        <Field label="Code from your authenticator app" name="confirm_code" inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.trim())} />
      </div>
      <Check label={warning} checked={agree} onChange={setAgree} />
      {error && <Alert>{error.message}</Alert>}
      <div className="flex justify-end"><Button type="submit" busy={busy} disabled={!agree}>{label}</Button></div>
    </form>
  );
}

function CopyStep({ s, onDone }: { s: State; onDone: (s: State) => void }) {
  const copy = useMutation({
    mutationFn: (body: { password: string; code: string | null; confirm: true }) => call(api.POST("/api/v1/system/database/switch/copy", { body })),
    onSuccess: onDone,
  });
  return (
    <Card title="Step 2: copy the data">
      <Alert tone="success">Connected to the new server, and the database is empty.</Alert>
      <div className="mt-4">{s.target && <ServerLine info={s.target} version={s.target_version} />}</div>
      <p className="mt-4 text-sm text-slate-600">
        Copying creates the tables on the new server and copies every record. The platform stays on the current server
        and becomes read-only until you switch or cancel, so nothing changes while it copies.
      </p>
      <Reauth label="Start copying" busy={copy.isPending} error={copy.error}
        warning="I understand the platform will be read-only from now until I switch or cancel." onSubmit={(b) => copy.mutate(b)} />
    </Card>
  );
}

function ActivateStep({ s, onDone }: { s: State; onDone: (s: State) => void }) {
  const activate = useMutation({
    mutationFn: (body: { password: string; code: string | null; confirm: true }) => call(api.POST("/api/v1/system/database/switch/activate", { body })),
    onSuccess: onDone,
  });
  return (
    <Card title="Step 3: check the copy and switch">
      {s.all_match
        ? <Alert tone="success">Every table on the new server has the same number of records as the current one.</Alert>
        : <Alert>Some tables don't match. Cancel the move and try again.</Alert>}
      <table className="mt-4 w-full text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="py-1.5 pr-4">Table</th><th className="py-1.5 pr-4 text-right">Current</th><th className="py-1.5 pr-4 text-right">New</th><th /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {s.counts.map((c) => (
            <tr key={c.table}>
              <td className="py-1.5 pr-4 font-mono text-xs">{c.table}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{c.source}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{c.target}</td>
              <td className="py-1.5 text-right">{c.matches ? <Badge tone="green">match</Badge> : <Badge tone="red">differs</Badge>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.all_match && (
        <Reauth label="Switch to the new server" busy={activate.isPending} error={activate.error}
          warning="I want the platform to use the new server from now on. The current database will be kept, unchanged."
          onSubmit={(b) => activate.mutate(b)} />
      )}
    </Card>
  );
}
