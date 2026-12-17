/** Local work only: the super admin's "Update the app" (account menu). The API answers
 *  enabled only when ./dev.sh started it; dev.sh then pulls the combined branch, updates
 *  everything and restarts the servers, and this page reloads once they are back. */
import { useQuery } from "@tanstack/react-query";
import { CloudDownload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, call } from "@/api/client";
import type { components } from "@/api/schema";
import { useT } from "@/i18n";
import { Alert, Button, Modal, Spinner } from "@/ui";

type Status = components["schemas"]["UpdateStatus"];

const read = () => call(api.GET("/api/v1/dev/update"));

/** The menu row; nothing when the app isn't running under dev.sh. */
export function UpdateAppRow({ className, rowProps, onOpen }: { className: string; rowProps: object; onOpen: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["dev-update"], queryFn: read, staleTime: 60_000, retry: false });
  if (!q.data?.enabled) return null;
  return (
    <button type="button" data-testid="open-dev-update" className={className} {...rowProps} onClick={onOpen}>
      <CloudDownload className="h-4 w-4 text-slate-400" />
      <span className="flex-1 text-left">{t("devUpdate.menu")}</span>
    </button>
  );
}

export function UpdateAppDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [asked, setAsked] = useState<number | null>(null); // when "Update now" was pressed (s)
  const [away, setAway] = useState(false); // the servers are restarting
  const [error, setError] = useState("");
  const timer = useRef<number>();

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await read();
        if (stop) return;
        setStatus(s);
        setAway(false);
        // Back on the new code: reload the page.
        if (asked && s.state === "idle" && (s.at ?? 0) >= asked) {
          window.location.reload();
          return;
        }
      } catch {
        if (!stop) setAway(true);
      }
      if (!stop) timer.current = window.setTimeout(tick, asked ? 1500 : 5000);
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer.current); };
  }, [asked]);

  const start = async () => {
    setError("");
    try {
      setAsked(Math.floor(Date.now() / 1000) - 1);
      setStatus(await call(api.POST("/api/v1/dev/update")));
    } catch (e) {
      setAsked(null);
      setError(e instanceof Error ? e.message : t("errors.generic"));
    }
  };

  const running = asked !== null && (away || status?.state !== "failed");
  const failed = asked !== null && !away && status?.state === "failed";
  return (
    <Modal title={t("devUpdate.title")} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-600">
        {!status ? <Spinner /> : (
          <>
            <p>{t("devUpdate.intro", { branch: status.branch || "—" })}</p>
            <p className="rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
              {t("devUpdate.now")} {status.commit || "—"}
            </p>
            {running && (
              <div className="flex items-center gap-3 rounded-lg bg-blue-50 px-3 py-3 text-blue-900">
                <Spinner />
                <span>{away ? t("devUpdate.restarting") : status.state === "idle" ? t("devUpdate.starting") : status.step || t("devUpdate.restarting")}</span>
              </div>
            )}
            {failed && (
              <>
                <Alert>{status.error || t("devUpdate.failed")}</Alert>
                {status.log.length > 0 && (
                  <pre className="max-h-56 overflow-auto rounded-lg bg-slate-900 p-3 text-[0.7rem] leading-relaxed text-slate-100">{status.log.join("\n")}</pre>
                )}
                <p className="text-xs text-slate-500">{t("devUpdate.failedHint")}</p>
              </>
            )}
            {!running && status.state === "failed" && asked === null && status.error && <Alert>{status.error}</Alert>}
            {error && <Alert>{error}</Alert>}
            {!running && (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
                <Button onClick={start}>{failed ? t("devUpdate.again") : t("devUpdate.go")}</Button>
              </div>
            )}
            {!running && <p className="text-xs text-slate-500">{t("devUpdate.note")}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
