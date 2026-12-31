import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { geoKeys } from "@/modules/geo/geo";
import { Alert, Button, Card, Field, Select } from "@/ui";
import { useEngagementActions, type Overview } from "./engagement";

const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
const hours = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), label: clock(from + i) }));

/** When reminders and marketing may go out, how often, and where reviews are left. */
export function EngagementRules({ o, tenantId }: { o: Overview; tenantId: string }) {
  const t = useT();
  const { rules: save } = useEngagementActions(tenantId);
  const zones = useQuery({ queryKey: geoKeys.timezones, queryFn: () => call(api.GET("/api/v1/geo/timezones")), staleTime: Infinity });
  const [f, setF] = useState(o.rules);
  const dirty = JSON.stringify(f) !== JSON.stringify(o.rules);
  const names = [...new Set([f.timezone, ...(zones.data ?? [])])];
  return (
    <form className="max-w-5xl space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(f); }}>
      <fieldset disabled={!o.can_manage} className="space-y-5">
        <Card title={t("engagement.rules.hours")}>
          <p className="mb-4 text-sm text-slate-600">{t("engagement.rules.hoursHint")}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Select label={t("engagement.rules.from")} value={String(f.hour_from)} options={hours(0, 23)} onChange={(e) => setF({ ...f, hour_from: Number(e.target.value) })} />
            <Select label={t("engagement.rules.to")} value={String(f.hour_to)} options={hours(1, 24)} onChange={(e) => setF({ ...f, hour_to: Number(e.target.value) })} />
            <Select label={t("engagement.rules.timezone")} value={f.timezone} options={names.map((z) => ({ value: z, label: z.replace(/_/g, " ") }))} onChange={(e) => setF({ ...f, timezone: e.target.value })} />
          </div>
        </Card>
        <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title={t("engagement.rules.cap")}>
          <p className="mb-4 text-sm text-slate-600">{t("engagement.rules.capHint")}</p>
          <Field className="max-w-[12rem]" type="number" min={1} max={60} required label={t("engagement.rules.capDays")} value={f.cap_days || ""} onChange={(e) => setF({ ...f, cap_days: Number(e.target.value) })} />
        </Card>
        <Card title={t("engagement.rules.review")}>
          <Field type="url" placeholder="https://" label={t("engagement.rules.reviewUrl")} hint={t("engagement.rules.reviewHint")} value={f.review_url ?? ""} onChange={(e) => setF({ ...f, review_url: e.target.value || null })} />
        </Card>
        </div>
      </fieldset>
      {save.error && <Alert>{save.error.message}</Alert>}
      {o.can_manage && <Button type="submit" disabled={!dirty} busy={save.isPending}>{t("common.save")}</Button>}
    </form>
  );
}
