import { cx } from "@/ui";
import type { Layout } from "./simple";

const DOTS = ["var(--hue-teal)", "var(--hue-violet)", "var(--hue-amber)", "var(--hue-emerald)", "var(--hue-sky)", "var(--hue-rose)"];

/** The two layouts drawn small: the full menu (a menu down the left), or the simple view
 * (a greeting and big coloured tiles, no menu). */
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
