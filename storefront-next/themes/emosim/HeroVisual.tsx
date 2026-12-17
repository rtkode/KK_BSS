import { useEffect, useRef } from "react";
import { ASSETS, setting } from "./store";

const HERO = `${ASSETS}assets/hero/`;
const A = `${ASSETS}assets/`;

/**
 * Hero artwork: three rotating orbit rings behind the phone, the phone floating,
 * and three labels that pop in one by one and then drift gently.
 * On desktops the layers shift slightly with the mouse for a sense of depth.
 */
export default function HeroVisual() {
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!fine || calm) return;

    let frame = 0;
    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    const tick = () => {
      // ease toward the pointer so movement feels smooth, not jittery
      current.x += (target.x - current.x) * 0.08;
      current.y += (target.y - current.y) * 0.08;
      el.style.setProperty("--px", current.x.toFixed(3));
      el.style.setProperty("--py", current.y.toFixed(3));
      if (Math.abs(target.x - current.x) > 0.001 || Math.abs(target.y - current.y) > 0.001) {
        frame = requestAnimationFrame(tick);
      } else {
        frame = 0;
      }
    };
    const kick = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const hero = el.closest("section") ?? el;
    const onMove = (e: Event) => {
      const { clientX, clientY } = e as PointerEvent;
      const r = el.getBoundingClientRect();
      target.x = Math.max(-1, Math.min(1, (clientX - (r.left + r.width / 2)) / (r.width / 2)));
      target.y = Math.max(-1, Math.min(1, (clientY - (r.top + r.height / 2)) / (r.height / 2)));
      kick();
    };
    const onLeave = () => {
      target.x = 0;
      target.y = 0;
      kick();
    };
    hero.addEventListener("pointermove", onMove);
    hero.addEventListener("pointerleave", onLeave);
    return () => {
      hero.removeEventListener("pointermove", onMove);
      hero.removeEventListener("pointerleave", onLeave);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="phone-visual" ref={stage} aria-hidden="true">
      <div className="hv-glow" />

      {/* Rings: furthest layer */}
      <div className="hv-layer hv-depth-1">
        <div className="hv-ring hv-ring--500">
          <img src={`${HERO}orbit-500.png`} alt="" />
          <i className="hv-dot hv-dot--blue" />
        </div>
        <div className="hv-ring hv-ring--380">
          <img src={`${HERO}orbit-380.png`} alt="" />
          <i className="hv-dot hv-dot--pink" />
        </div>
        <div className="hv-ring hv-ring--260">
          <img src={`${HERO}orbit-260.png`} alt="" />
          <i className="hv-dot hv-dot--yellow" />
        </div>
      </div>

      {/* Phone */}
      <div className="hv-layer hv-depth-2">
        <img className="hv-phone" src={`${HERO}phone.png`} alt="" />
      </div>

      {/* Labels: closest layer */}
      <div className="hv-layer hv-depth-3">
        <div className="hv-chip-wrap chip-verified">
          <div className="float-chip">
            <span>
              <img src={`${A}80977.svg`} alt="" />
            </span>
            <div>
              <b>{setting("chip_check_title", "Identity verified")}</b>
              <small>{setting("chip_check_text", "Passport · 2 min ago")}</small>
            </div>
          </div>
        </div>
        <div className="hv-chip-wrap chip-flight">
          <div className="float-chip">
            <span>
              <img src={`${A}494f8.svg`} alt="" />
            </span>
            <div>
              <b>{setting("chip_trip_title", "Lagos → Tokyo")}</b>
              <small>{setting("chip_trip_text", "Online on landing")}</small>
            </div>
          </div>
        </div>
        {setting("chip_offer", "15% discount on your first eSIM") && (
          <div className="hv-chip-wrap saving-chip-wrap">
            <div className="saving-chip">
              <img src={`${A}84f70.svg`} alt="" />
              {setting("chip_offer", "15% discount on your first eSIM")}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
