/** Local work only: the super admin's "Publish to live" (account menu). The API answers
 *  enabled only when ./dev.sh started it and this computer has aws/live.conf; dev.sh then runs
 *  deploy/live/publish.sh, which copies this computer's code to the live server and restarts
 *  it there. The live data stays as it is. */
import { useQuery } from "@tanstack/react-query";
import { Rocket } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, call } from "@/api/client";
import type { components } from "@/api/schema";
import { useT } from "@/i18n";
import { Alert, Button, Check, Modal, Spinner } from "@/ui";

type Status = components["schemas"]["PublishStatus"];

const read = () => call(api.GET("/api/v1/dev/publish"));
const readPromote = () => call(api.GET("/api/v1/dev/promote"));

/** The menu row; nothing unless this computer can publish. */
export function PublishLiveRow({ className, rowProps, onOpen }: { className: string; rowProps: object; onOpen: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["dev-publish"], queryFn: read, staleTime: 60_000, retry: false });
  if (!q.data?.enabled) return null;
  return (
    <button type="button" data-testid="open-publish-live" className={className} {...rowProps} onClick={onOpen}>
      <Rocket className="h-4 w-4 text-slate-400" />
      <span className="flex-1 text-left">{t(q.data.staged ? "devPublish.staged.menu" : "devPublish.menu")}</span>
    </button>
  );
}

const when = (at: number | null | undefined) => (at ? new Date(at * 1000).toLocaleString() : "");

export function PublishLiveDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [asked, setAsked] = useState<number | null>(null); // when "Publish now" was pressed (s)
  const [sure, setSure] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number>();

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await read();
        if (stop) return;
        setStatus(s);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : t("errors.generic"));
      }
      if (!stop) timer.current = window.setTimeout(tick, asked ? 1500 : 5000);
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer.current); };
  }, [asked, t]);

  const start = async () => {
    setError("");
    try {
      setAsked(Math.floor(Date.now() / 1000) - 1);
      setStatus(await call(api.POST("/api/v1/dev/publish")));
    } catch (e) {
      setAsked(null);
      setError(e instanceof Error ? e.message : t("errors.generic"));
    }
  };

  // Until dev.sh picks the request up the file still says idle/done from before.
  const fresh = asked !== null && (status?.at ?? 0) >= asked;
  const running = status?.state === "publishing" || (asked !== null && !fresh);
  const failed = !running && status?.state === "failed";
  const done = !running && fresh && status?.state === "done";
  const staged = !!status?.staged;
  const k = (key: string) => (staged ? `devPublish.staged.${key}` : `devPublish.${key}`);
  return (
    <Modal title={t(k("title"))} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-600">
        {!status ? <Spinner /> : (
          <>
            <p>{t(k("intro"), { target: status.target || "—" })}</p>
            <dl className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <div className="flex gap-2"><dt className="w-28 shrink-0 text-slate-500">{t("devPublish.thisComputer")}</dt><dd className="font-mono">{status.commit || "—"}</dd></div>
              <div className="flex gap-2"><dt className="w-28 shrink-0 text-slate-500">{t(k("live"))}</dt>
                <dd className="font-mono" data-testid="published-commit">
                  {status.published_commit ? `${status.published_commit} · ${when(status.published_at)}` : t("devPublish.notYet")}
                </dd></div>
            </dl>
            {running && (
              <div className="flex items-center gap-3 rounded-lg bg-blue-50 px-3 py-3 text-blue-900">
                <Spinner />
                <span>{fresh && status.step ? status.step : t("devPublish.starting")}</span>
              </div>
            )}
            {done && <Alert tone="success">{t(k("done"))}</Alert>}
            {failed && (
              <>
                <Alert>{status.error || t("devPublish.failed")}</Alert>
                {status.log.length > 0 && (
                  <pre className="max-h-56 overflow-auto rounded-lg bg-slate-900 p-3 text-[0.7rem] leading-relaxed text-slate-100">{status.log.join("\n")}</pre>
                )}
              </>
            )}
            {error && <Alert>{error}</Alert>}
            {!running && !done && (
              <>
                <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
                  <li>{t(k("what1"))}</li>
                  <li>{t(k("what2"))}</li>
                  <li>{t(k("what3"))}</li>
                </ul>
                <Check label={t(k("sure"))} checked={sure} onChange={setSure} />
              </>
            )}
            {!running && (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
                {!done && <Button disabled={!sure} onClick={start} data-testid="publish-now">{failed ? t("devPublish.again") : t(k("go"))}</Button>}
              </div>
            )}
            {staged && !running && <PromoteSection busy={running} />}
          </>
        )}
      </div>
    </Modal>
  );
}

/** "Make live": copies the version checked on the development site to live (promote.sh). */
function PromoteSection({ busy }: { busy: boolean }) {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number>();

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await readPromote();
        if (!stop) setStatus(s);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : t("errors.generic"));
      }
      if (!stop) timer.current = window.setTimeout(tick, asked ? 1500 : 5000);
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer.current); };
  }, [asked, t]);

  const start = async () => {
    setError("");
    try {
      setAsked(Math.floor(Date.now() / 1000) - 1);
      setStatus(await call(api.POST("/api/v1/dev/promote")));
    } catch (e) {
      setAsked(null);
      setError(e instanceof Error ? e.message : t("errors.generic"));
    }
  };

  if (!status?.enabled) return null;
  const fresh = asked !== null && (status.at ?? 0) >= asked;
  const running = status.state === "publishing" || (asked !== null && !fresh);
  const failed = !running && fresh && status.state === "failed";
  const done = !running && fresh && status.state === "done";
  return (
    <section className="space-y-3 border-t border-slate-200 pt-4" data-testid="promote-section">
      <h3 className="text-sm font-semibold text-slate-800">{t("devPublish.promote.title")}</h3>
      <p>{t("devPublish.promote.intro")}</p>
      <p className="text-xs text-slate-500" data-testid="promoted-commit">
        {t("devPublish.promote.liveNow")} <span className="font-mono">{status.published_commit ? `${status.published_commit} · ${when(status.published_at)}` : t("devPublish.notYet")}</span>
      </p>
      {running && (
        <div className="flex items-center gap-3 rounded-lg bg-blue-50 px-3 py-3 text-blue-900">
          <Spinner />
          <span>{fresh && status.step ? status.step : t("devPublish.starting")}</span>
        </div>
      )}
      {done && <Alert tone="success">{t("devPublish.promote.done")}</Alert>}
      {failed && (
        <>
          <Alert>{status.error || t("devPublish.failed")}</Alert>
          {status.log.length > 0 && (
            <pre className="max-h-56 overflow-auto rounded-lg bg-slate-900 p-3 text-[0.7rem] leading-relaxed text-slate-100">{status.log.join("\n")}</pre>
          )}
        </>
      )}
      {error && <Alert>{error}</Alert>}
      {!running && !done && (
        <>
          <Check label={t("devPublish.promote.sure")} checked={sure} onChange={setSure} />
          <div className="flex justify-end">
            <Button disabled={!sure || busy} onClick={start} data-testid="promote-now">{failed ? t("devPublish.again") : t("devPublish.promote.go")}</Button>
          </div>
        </>
      )}
    </section>
  );
}
