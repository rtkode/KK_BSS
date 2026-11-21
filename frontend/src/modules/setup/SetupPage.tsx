import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { keys } from "@/app/queries";
import { Alert, Button, Card, Field } from "@/ui";

type Form = { host: string; port: number; user: string; password: string; database: string };

/** First run: test and save the MySQL connection. Nothing else works until this passes. */
export function SetupPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [form, setForm] = useState<Form>({ host: "127.0.0.1", port: 3306, user: "", password: "", database: "kkbss" });
  const [tested, setTested] = useState<string | null>(null);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setTested(null);
    setForm({ ...form, [k]: k === "port" ? Number(e.target.value) : e.target.value });
  };

  const test = useMutation({
    mutationFn: () => call(api.POST("/api/v1/setup/database/test", { body: form, params: { header: { "x-setup-token": token } } })),
    onSuccess: (r) => setTested(r.ok ? r.server_version ?? "connected" : null),
  });
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/setup/database/save", { body: form, params: { header: { "x-setup-token": token } } })),
    onSuccess: async (r) => {
      if (!r.ok) return;
      await qc.invalidateQueries({ queryKey: keys.setup });
      navigate("/login", { replace: true });
    },
  });

  const onTest = (e: FormEvent) => {
    e.preventDefault();
    test.mutate();
  };
  const result = save.data ?? test.data;
  const error = save.error ?? test.error;

  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="text-2xl font-semibold">Set up the platform</h1>
      <p className="mt-1 text-sm text-slate-600">
        Connect a MySQL 8 database. The connection is tested, then saved encrypted on the server. The Super Admin
        account is created from the server's environment settings.
      </p>
      <Card className="mt-6">
        <form className="space-y-4" onSubmit={onTest}>
          <Field label="Setup token" name="token" type="password" autoComplete="off" required value={token}
            onChange={(e) => setToken(e.target.value)} hint="Printed in the API server log on first start, or set as SETUP_TOKEN." />
          <div className="grid grid-cols-3 gap-3">
            <Field className="col-span-2" label="Host" name="host" required value={form.host} onChange={set("host")} />
            <Field label="Port" name="port" type="number" min={1} max={65535} required value={form.port} onChange={set("port")} />
          </div>
          <Field label="Database name" name="database" required pattern="[A-Za-z0-9_]+" value={form.database} onChange={set("database")} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="User" name="user" autoComplete="off" required value={form.user} onChange={set("user")} />
            <Field label="Password" name="password" type="password" autoComplete="new-password" required value={form.password} onChange={set("password")} />
          </div>

          {error && <Alert>{error.message}</Alert>}
          {result && !result.ok && <Alert>Connection failed: {result.error}</Alert>}
          {tested && <Alert tone="success">Connected to MySQL {tested}. You can save and continue.</Alert>}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="submit" variant="secondary" busy={test.isPending}>Test connection</Button>
            <Button type="button" disabled={!tested} busy={save.isPending} onClick={() => save.mutate()}>
              Save and continue
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
