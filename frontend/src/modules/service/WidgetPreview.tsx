import { Monitor, RotateCcw, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { loadWidget, type Bot } from "./service";

type Widget = { update: (cfg: unknown) => void; destroy: () => void };

/** The real chat widget on a mock web page. It follows the editor's changes live, and the chat
 * in it is a real test chat (marked as a test in the inbox). */
export function WidgetPreview({ bot, config }: { bot: Bot; config: unknown }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<Widget | null>(null);
  const [error, setError] = useState(false);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [round, setRound] = useState(0);
  const cfg = useRef(config);
  cfg.current = config;

  useEffect(() => {
    let gone = false;
    loadWidget(bot.script_url).then((K) => {
      if (gone || !box.current) return;
      // A fresh conversation each time the preview starts.
      try { localStorage.removeItem(`kkchat:${bot.public_key}:preview`); } catch { /* ignore */ }
      widget.current = K.preview(box.current, { key: bot.public_key, preview: bot.preview_token, config: cfg.current, open: true });
    }).catch(() => setError(true));
    return () => { gone = true; widget.current?.destroy(); widget.current = null; };
  }, [bot.public_key, bot.preview_token, bot.script_url, round]);

  useEffect(() => { widget.current?.update(config); }, [config]);

  return (
    <div className="flex h-full flex-col" data-tour="bot-preview">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{t("service.editor.preview")}</span>
        <div className="ml-auto inline-flex rounded-lg bg-slate-100 p-0.5">
          {(["desktop", "mobile"] as const).map((d) => (
            <button key={d} type="button" title={t(`service.editor.${d}`)} onClick={() => setDevice(d)}
              className={cx("rounded-md p-1.5", device === d ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>
              {d === "desktop" ? <Monitor className="size-4" /> : <Smartphone className="size-4" />}
            </button>
          ))}
        </div>
        <button type="button" title={t("service.editor.restart")} onClick={() => setRound((r) => r + 1)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><RotateCcw className="size-4" /></button>
      </div>
      <div className={cx("relative mx-auto w-full flex-1 overflow-hidden rounded-2xl ring-1 ring-slate-200", device === "mobile" ? "max-w-[380px]" : "")}
        style={{ minHeight: 720, background: "repeating-linear-gradient(0deg,#f8fafc,#f8fafc 22px,#f1f5f9 22px,#f1f5f9 23px)" }}>
        {/* A sketch of the partner's page behind the widget. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 p-5 opacity-70">
          <div className="mb-5 flex items-center gap-2"><div className="size-6 rounded-md bg-slate-300" /><div className="h-3 w-24 rounded bg-slate-300" /><div className="ml-auto h-3 w-40 rounded bg-slate-200" /></div>
          <div className="mb-3 h-6 w-2/3 rounded bg-slate-300" />
          <div className="mb-2 h-3 w-full rounded bg-slate-200" /><div className="mb-2 h-3 w-5/6 rounded bg-slate-200" /><div className="mb-6 h-3 w-1/2 rounded bg-slate-200" />
          <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map((i) => <div key={i} className="h-20 rounded-xl bg-slate-200/80" />)}</div>
        </div>
        <div ref={box} className="absolute inset-0" />
        {error && <p className="absolute inset-x-0 top-1/2 text-center text-sm text-slate-500">{t("service.editor.previewError")}</p>}
      </div>
      <p className="mt-2 text-xs text-slate-500">{t("service.editor.previewNote")}</p>
    </div>
  );
}
