import { useLayoutEffect, useRef, useState } from "react";

const LG = "(min-width: 1024px) and (min-height: 600px)";

/** Fills the window below its top edge so the page never scrolls (large screens only). */
export function useFit(media = LG, min = 520) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  const [pull, setPull] = useState(0);
  const [fit, setFit] = useState(() => window.matchMedia(media).matches);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const on = window.matchMedia(media).matches;
      setFit(on);
      if (!on) { setH(null); return; }
      const r = el.getBoundingClientRect();
      const top = r.top + window.scrollY;
      // Padding the page keeps below this box (its containers' bottom padding).
      let below = 0;
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        below += parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth) + parseFloat(cs.marginBottom);
      }
      setH(Math.max(min, window.innerHeight - top - 16));
      setPull(Math.max(0, below - 16));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  });
  // The page's bottom padding is taken back so the cards reach the window's edge.
  return { ref, fit, style: h != null ? { height: h, marginBottom: -pull } : undefined };
}
