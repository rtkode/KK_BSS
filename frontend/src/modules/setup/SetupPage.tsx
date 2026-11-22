import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { keys } from "@/app/queries";
import { useT } from "@/i18n";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { Alert, Button, Card, Field } from "@/ui";

type Form = { host: string; port: number; user: string; password: string; database: string };

/** First run: test and save the MySQL connection. Nothing else works until this passes. */
export function SetupPage() {
  const t = useT();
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
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t("setup.title")}</h1>
        <LanguagePicker compact className="pt-2 text-slate-500" />
      </div>
      <p className="mt-1 text-sm text-slate-600">{t("setup.intro")}</p>
      <Card className="mt-6">
        <form className="space-y-4" onSubmit={onTest}>
          <Field label={t("setup.token")} name="token" type="password" autoComplete="off" required value={token}
            onChange={(e) => setToken(e.target.value)} hint={t("setup.tokenHint")} />
          <div className="grid grid-cols-3 gap-3">
            <Field className="col-span-2" label={t("setup.host")} name="host" required value={form.host} onChange={set("host")} />
            <Field label={t("setup.port")} name="port" type="number" min={1} max={65535} required value={form.port} onChange={set("port")} />
          </div>
          <Field label={t("setup.database")} name="database" required pattern="[A-Za-z0-9_]+" value={form.database} onChange={set("database")} />
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("setup.user")} name="user" autoComplete="off" required value={form.user} onChange={set("user")} />
            <Field label={t("setup.password")} name="password" type="password" autoComplete="new-password" required value={form.password} onChange={set("password")} />
          </div>

          {error && <Alert>{error.message}</Alert>}
          {result && !result.ok && <Alert>{t("setup.failed", { error: result.error })}</Alert>}
          {tested && <Alert tone="success">{t("setup.connected", { version: tested })}</Alert>}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="submit" variant="secondary" busy={test.isPending}>{t("setup.test")}</Button>
            <Button type="button" disabled={!tested} busy={save.isPending} onClick={() => save.mutate()}>
              {t("setup.save")}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
