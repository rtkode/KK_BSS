import { cx } from "@/ui";
import type { Layout } from "./simple";

const DOTS = ["var(--hue-teal)", "var(--hue-violet)", "var(--hue-amber)", "var(--hue-emerald)", "var(--hue-sky)", "var(--hue-rose)"];

/** The layouts drawn small: the full menu (a menu down the left), the simple view (a greeting
 * and big coloured tiles, no menu) or the cockpit (a rail of coloured icons and one screen of
 * numbers and module cards). */
export function LayoutThumb({ layout, className }: { layout: Layout; className?: string }) {
  if (layout === "full") {
    return (
      <div aria-hidden className={cx("layout-thumb flex", className)}>
        <div className="flex w-[28%] flex-col gap-1.5 bg-white p-2 ring-1 ring-slate-200">
          <div className="mb-1 h-2 w-10 rounded-full bg-brand/70" />
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className={cx("h-1.5 rounded-full", i === 1 ? "w-4/5 bg-slate-400" : "w-3/5 bg-slate-200")} />)}
        </div>
        <div className="flex-1 p-2.5">
          <div className="h-2 w-16 rounded-full bg-slate-300" />
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => <div key={i} className="h-6 rounded-md bg-white ring-1 ring-slate-200" />)}
          </div>
          <div className="mt-1.5 space-y-1 rounded-md bg-white p-1.5 ring-1 ring-slate-200">
            {[0, 1, 2].map((i) => <div key={i} className="h-1.5 rounded-full bg-slate-200" />)}
          </div>
        </div>
      </div>
    );
  }
  if (layout === "cockpit") {
    return (
      <div aria-hidden className={cx("layout-thumb flex", className)}>
        <div className="flex w-[13%] flex-col items-center gap-1 bg-white py-2 ring-1 ring-slate-200">
          <span className="h-2.5 w-2.5 rounded-[4px] bg-slate-400" />
          {DOTS.map((c) => <span key={c} className="h-2.5 w-2.5 rounded-[4px]" style={{ background: c, opacity: 0.85 }} />)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
          <div className="flex items-center gap-2"><div className="h-2 w-12 rounded-full bg-slate-300" /><div className="ml-auto h-2.5 w-14 rounded-md bg-white ring-1 ring-slate-200" /></div>
          <div className="grid grid-cols-4 gap-1">
            {DOTS.slice(0, 4).map((c) => (
              <div key={c} className="flex h-4 items-center gap-1 rounded-md bg-white px-1 ring-1 ring-slate-200">
                <span className="h-2 w-2 rounded-[3px]" style={{ background: c }} /><span className="h-0.5 flex-1 rounded-full bg-slate-200" />
              </div>
            ))}
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-[1fr_28%] gap-1">
            <div className="grid grid-cols-3 grid-rows-2 gap-1 rounded-md bg-white p-1 ring-1 ring-slate-200">
              {DOTS.map((c) => (
                <div key={c} className="rounded-[4px] p-0.5" style={{ background: `color-mix(in oklab, ${c} 12%, white)` }}>
                  <span className="block h-1.5 w-1.5 rounded-[2px]" style={{ background: c }} />
                  <span className="mt-0.5 block h-0.5 w-3/4 rounded-full bg-slate-300" /><span className="mt-0.5 block h-0.5 w-1/2 rounded-full bg-slate-200" />
                </div>
              ))}
            </div>
            <div className="space-y-1 rounded-md bg-white p-1 ring-1 ring-slate-200">
              {[0, 1, 2, 3].map((i) => <div key={i} className="h-1 rounded-full bg-slate-200" />)}
            </div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div aria-hidden className={cx("layout-thumb flex flex-col items-center px-4 pt-2.5", className)}>
      <div className="h-2 w-20 rounded-full bg-slate-300" />
      <div className="mt-1.5 h-3 w-28 rounded-md bg-white ring-1 ring-slate-200" />
      <div className="mt-2.5 grid w-full max-w-[13rem] grid-cols-3 gap-1.5">
        {DOTS.map((c) => (
          <div key={c} className="flex h-[1.9rem] items-center gap-1 rounded-lg bg-white px-1.5 ring-1 ring-slate-200">
            <span className="h-3.5 w-3.5 shrink-0 rounded-[5px]" style={{ background: c }} />
            <span className="h-1 flex-1 rounded-full bg-slate-200" />
          </div>
        ))}
      </div>
    </div>
  );
}
