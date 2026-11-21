import { useQuery } from "@tanstack/react-query";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys, useMe } from "@/app/queries";
import { Alert, Card, Spinner, cx } from "@/ui";

export function DashboardPage() {
  const { data: me } = useMe();
  const canView = me?.permissions.includes("platform.settings.view");
  const status = useQuery({
    queryKey: keys.system,
    enabled: !!canView,
    queryFn: () => call(api.GET("/api/v1/system/status")),
  });

  return (
    <>
      <PageHeader title={`Welcome, ${me?.full_name ?? ""}`} subtitle={`${me?.tenant_name} · ${me?.roles.join(", ")}`} />
      {canView && (
        <div className="space-y-6">
          {status.isPending && <Spinner />}
          {status.error && <Alert>{status.error.message}</Alert>}
          {status.data && (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Stat label="Database" value={`MySQL ${status.data.database_version.split("-")[0]}`} />
                <Stat label="Tenants" value={String(status.data.tenants)} />
                <Stat label="Users" value={String(status.data.users)} />
              </div>
              <Card title="Modules">
                <ul className="divide-y divide-slate-100">
                  {status.data.modules.map((m) => (
                    <li key={m.key} className="flex items-center justify-between py-2.5">
                      <div>
                        <p className="text-sm font-medium">{m.name}</p>
                        <p className="text-xs text-slate-500">{m.description}</p>
                      </div>
                      <span className={cx("rounded-full px-2.5 py-0.5 text-xs font-medium",
                        m.enabled ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                        {m.enabled ? "On" : "Coming later"}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
    </div>
  );
}
