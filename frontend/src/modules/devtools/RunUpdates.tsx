/** Local work only: "Run updates" in Settings. The API answers enabled only when ./dev.sh
 *  started it and this computer has aws/live.conf. Pasted text is matched to the API's list of
 *  setup scripts and only their names are sent, so nothing else can be run from here. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Play, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Reauth } from "@/modules/system/MoveServerPanel";
import { Alert, Badge, Button, Card, Modal, Spinner } from "@/ui";
import { matchCommands } from "./commands";

type Status = Schemas["ServerSetupStatus"];
type Key = Schemas["SetupScript"]["key"];
const KEY = ["dev-setup"] as const;
const when = (at: number | null | undefined) => (at ? new Date(at * 1000).toLocaleString() : "");

export function RunUpdatesCard() {
  const { data: me } = useMe();
  // Partners and other admins never have it, so don't ask for them.
  return me?.roles.includes("super_admin") && !me.view_as ? <Panel /> : null;
}

function Panel() {
  const t = useT();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [asking, setAsking] = useState<Key[] | null>(null);
  // Pressed Run, but dev.sh hasn't picked it up yet: the status is still the one from before.
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => call(api.GET("/api/v1/dev/setup")),
    retry: false,
    refetchInterval: ({ state }) => (waitingSince !== null || state.data?.state === "running" ? 1500 : false),
  });
  const s = q.data;
  const waiting = waitingSince !== null && (s?.at ?? 0) < waitingSince;
  useEffect(() => { if (waitingSince !== null && !waiting) setWaitingSince(null); }, [waiting, waitingSince]);

  const run = useMutation({
    mutationFn: (body: Schemas["SetupRun"]) => call(api.POST("/api/v1/dev/setup", { body })),
    onSuccess: (r: Status) => {
      // The computer that answers is this one, so both clocks are the same.
      setWaitingSince(Math.floor(Date.now() / 1000) - 1);
      qc.setQueryData(KEY, r);
      setAsking(null);
      setText("");
    },
  });

  // The messages come below the list: bring them into view when a run starts.
  const result = useRef<HTMLDivElement>(null);
  const busy = waiting || s?.state === "running";
  useEffect(() => { if (busy) result.current?.scrollIntoView({ block: "nearest" }); }, [busy, s?.log.length]);

  if (!s?.enabled) return null;
  const command = (k: Key | null | undefined) => s.scripts.find((x) => x.key === k)?.command ?? "";
  const { keys, unknown } = matchCommands(text, s.scripts);
  const ask = (list: Key[]) => { run.reset(); setAsking(list); };

  return (
    <Card title={t("devSetup.title")} actions={<Badge tone="amber">{t("devSetup.badge")}</Badge>} className="mt-6">
      <div className="space-y-5 text-sm text-slate-600" data-testid="run-updates">
        <p>{t("devSetup.intro")}</p>
        <div>
          <label htmlFor="setup-commands" className="mb-1.5 block font-medium text-slate-700">{t("devSetup.paste")}</label>
          <textarea id="setup-commands" rows={4} maxLength={2000} spellCheck={false} autoCapitalize="off" autoCorrect="off"
            value={text} onChange={(e) => setText(e.target.value)} placeholder={t("devSetup.placeholder")} aria-describedby="setup-commands-note"
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs leading-relaxed text-slate-900 outline-none placeholder:text-slate-400 focus:border-brand focus:ring-4 focus:ring-brand/15" />
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div id="setup-commands-note" className="min-w-0 flex-1 text-xs" aria-live="polite">
              {unknown.length === 0 ? <p className="text-slate-500">{t("devSetup.hint")}</p> : unknown.map((line) => (
                <p key={line} className="break-words text-red-700">
                  {t("devSetup.unknown", { line })} {/(publish|promote)\.sh/.test(line) && t("devSetup.publishHint")}
                </p>
              ))}
            </div>
            <Button disabled={busy || keys.length === 0 || unknown.length > 0} onClick={() => ask(keys)} data-testid="run-pasted">
              <Play className="h-4 w-4" />{t("devSetup.runPasted")}
            </Button>
          </div>
        </div>

        <div>
          <h3 className="mb-2 font-medium text-slate-700">{t("devSetup.list")}</h3>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {s.scripts.map((x) => (
              <li key={x.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="break-all font-mono text-xs text-slate-900">{x.command}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{t(`devSetup.about.${x.key}`)}</p>
                </div>
                <span className="flex items-center gap-1.5 text-xs text-slate-500">
                  {x.last === "ok" && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                  {x.last === "failed" && <XCircle className="h-4 w-4 text-red-600" />}
                  {x.last ? t(x.last === "ok" ? "devSetup.ok" : "devSetup.failedAt", { when: when(x.last_at) }) : t("devSetup.never")}
                </span>
                <Button variant="secondary" disabled={busy} onClick={() => ask([x.key])} aria-label={`${t("devSetup.run")} ${x.command}`} data-testid={`run-${x.key}`}>
                  {t("devSetup.run")}
                </Button>
              </li>
            ))}
          </ul>
        </div>

        <div ref={result} className="scroll-mb-6 space-y-3 empty:hidden">
        {busy && (
          <div className="flex items-center gap-3 rounded-lg bg-blue-50 px-3 py-3 text-blue-900" role="status">
            <Spinner />
            <span>{waiting || !s.current ? t("devSetup.starting") : <>{t("devSetup.running", { command: command(s.current) })}{s.step && ` · ${s.step}`}</>}</span>
          </div>
        )}
        {!busy && s.state === "done" && <Alert tone="success">{t("devSetup.done")}</Alert>}
        {!busy && s.state === "failed" && <Alert>{s.current ? t("devSetup.failed", { command: command(s.current) }) : t("devSetup.failedAny")}</Alert>}
        {!waiting && s.log.length > 0 && <Output lines={s.log} label={t("devSetup.output")} />}
        </div>
      </div>

      {asking && (
        <Modal title={t("devSetup.confirmTitle")} onClose={() => setAsking(null)}>
          <div className="text-sm text-slate-600">
            <p>{t("devSetup.confirmText")}</p>
            <ol className="mt-3 list-decimal space-y-1 rounded-lg bg-slate-50 py-2 pl-8 pr-3 font-mono text-xs text-slate-800">
              {asking.map((k) => <li key={k}>{command(k)}</li>)}
            </ol>
            <Reauth label={t("devSetup.go")} warning={t("devSetup.sure")} busy={run.isPending} error={run.error}
              onSubmit={(b) => run.mutate({ ...b, scripts: asking })} />
          </div>
        </Modal>
      )}
    </Card>
  );
}

/** The script's messages; follows the newest line while it runs. */
function Output({ lines, label }: { lines: string[]; label: string }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines]);
  return (
    <pre ref={box} tabIndex={0} aria-label={label} data-testid="setup-output"
      className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 text-[0.7rem] leading-relaxed text-slate-100">{lines.join("\n").trim()}</pre>
  );
}
