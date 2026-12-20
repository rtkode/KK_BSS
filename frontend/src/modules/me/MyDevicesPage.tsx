import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, LogOut } from "lucide-react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { Alert, Badge, Button, Card, Spinner, fmtDate } from "@/ui";
import { useT } from "@/i18n";

const KEY = ["my-sessions"] as const;

/** Account menu > Signed-in devices: where this person is signed in, and signing out others. */
export function MyDevicesPage() {
  const t = useT();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/auth/sessions")) });
  const end = useMutation({
    mutationFn: (handle: string) => call(api.DELETE("/api/v1/auth/sessions/{handle}", { params: { path: { handle } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const others = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/sessions/sign-out-others")),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const rows = list.data ?? [];
  const more = rows.some((r) => !r.current);
  return (
    <>
      <PageHeader title={t("devices.title")} subtitle={t("devices.subtitle")} refresh />
      <Card title={t("devices.title")} actions={more ? (
        <Button variant="secondary" busy={others.isPending} onClick={() => others.mutate()}>
          <LogOut className="h-4 w-4" />{t("devices.signOutOthers")}
        </Button>
      ) : undefined}>
        {list.isPending && <Spinner />}
        {list.error && <Alert>{list.error.message}</Alert>}
        {(end.error ?? others.error) && <Alert>{(end.error ?? others.error)!.message}</Alert>}
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-4 py-3.5">
              <span className="brand-tile-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"><Laptop className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-medium text-slate-900">
                  {r.device}{r.current && <Badge tone="green">{t("devices.thisDevice")}</Badge>}
                </p>
                <p className="text-sm text-slate-500">
                  {r.place}{r.ip && <span className="font-mono"> · {r.ip}</span>}
                </p>
                <p className="text-xs text-slate-400">
                  {t("devices.signedIn", { when: fmtDate(r.signed_in_at as string) })} · {t("devices.lastSeen", { when: fmtDate(r.last_seen_at as string) })}
                </p>
              </div>
              {!r.current && (
                <Button variant="secondary" busy={end.isPending && end.variables === r.id} onClick={() => end.mutate(r.id)}>{t("devices.signOut")}</Button>
              )}
            </li>
          ))}
        </ul>
        {list.isSuccess && !more && <p className="pt-2 text-sm text-slate-500">{t("devices.onlyThis")}</p>}
      </Card>
    </>
  );
}
