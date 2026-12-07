/** A block on the page: its section (background, spacing, width, entrance) and, in the builder,
 *  its outline, name and toolbar; plus `Txt`, a text the partner can edit in place. */
import { createContext, useContext, useEffect, useRef, useState, type ElementType, type ReactNode } from "react";
import { inBuilder, post, startDrag, useBuilderState } from "./builder";
import { Icon } from "./icons";
import { tr } from "./i18n";
import { blockSpec, str, style, type Area, type Block, type Layout } from "./spec";
import { sectionLook } from "./theme";

const BlockCtx = createContext<{ block: Block; selected: boolean } | null>(null);

/** Plays the block's entrance once it scrolls into view (not in the builder, not for people
 *  who ask their device for less motion). */
function useReveal(kind: string) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(inBuilder || kind === "none");
  useEffect(() => {
    if (shown || !ref.current) return;
    if (document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(true);
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) { setShown(true); io.disconnect(); }
    }, { rootMargin: "0px 0px -8% 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [shown]);
  return { ref, shown };
}

export function Section({ block, area, layout, children, inner = true, as: Tag = "section", extraClass = "" }: {
  block: Block; area: Area; layout: Layout; children: ReactNode; inner?: boolean; as?: ElementType; extraClass?: string;
}) {
  const b = useBuilderState();
  const selected = inBuilder && b.selected === block.id;
  const look = sectionLook(block, layout);
  const anim = style(block, "animate");
  const { ref, shown } = useReveal(anim);
  const anchor = style<string | undefined>(block, "anchor") || undefined;
  const hideOn = style(block, "hide_on");
  const cls = [look.className, `anim-${anim}`, shown ? "in" : "", extraClass, block.hidden ? "is-hidden" : "",
    inBuilder ? "is-editable" : "", selected ? "is-selected" : ""].filter(Boolean).join(" ");
  return (
    <BlockCtx.Provider value={{ block, selected }}>
      <Tag ref={ref} id={anchor} className={cls} style={look.style} data-kk-block={block.id} data-kk-area={area} data-kk-type={block.type}>
        {inner ? <div className="sec-in">{children}</div> : children}
        {inBuilder && (
          <Chrome block={block} selected={selected}
            note={block.hidden ? tr("Hidden") : hideOn === "phone" ? tr("Hidden on phones") : hideOn === "desktop" ? tr("Hidden on desktops") : null} />
        )}
      </Tag>
    </BlockCtx.Provider>
  );
}

function Chrome({ block, selected, note }: { block: Block; selected: boolean; note: string | null }) {
  const spec = blockSpec(block.type);
  const act = (action: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    post({ type: "kk-builder-action", id: block.id, action });
  };
  return (
    <div className="kkb-chrome" data-kk-chrome="1" aria-hidden="true">
      <div className="kkb-tag">
        <button type="button" className="kkb-grip" title="Drag" onPointerDown={(e) => startDrag(block.id, e)}><Icon name="grip" size={14} /></button>
        <span>{spec?.label ?? block.type}</span>
        {note && <em>{note}</em>}
      </div>
      {selected && (
        <div className="kkb-tools">
          <button type="button" title="Move up" onClick={act("up")}><Icon name="up" size={15} /></button>
          <button type="button" title="Move down" onClick={act("down")}><Icon name="down" size={15} /></button>
          {!spec?.core && <button type="button" title="Duplicate" onClick={act("duplicate")}><Icon name="copy" size={15} /></button>}
          {!spec?.core && <button type="button" title="Hide" onClick={act("hide")}><Icon name="eye" size={15} /></button>}
          {!spec?.core && <button type="button" title="Delete" className="danger" onClick={act("delete")}><Icon name="trash" size={15} /></button>}
        </div>
      )}
    </div>
  );
}

/** A block's text field, written as the partner typed it (new lines kept). In the builder,
 *  the selected block's texts can be edited in place: the change goes to the builder. */
export function Txt({ k, as: Tag = "span", className, value, fallback = "" }: {
  k: string; as?: ElementType; className?: string; value?: string; fallback?: string;
}) {
  const ctx = useContext(BlockCtx);
  const text = value ?? (ctx ? str(ctx.block, k) : "") ?? fallback;
  const [editing, setEditing] = useState<string | null>(null);
  if (!inBuilder || !ctx) return text ? <Tag className={className}>{text}</Tag> : null;
  const editable = ctx.selected;
  if (!text && !editable) return null;
  const done = (el: HTMLElement) => {
    const next = el.innerText.replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();
    setEditing(null);
    if (next !== text) post({ type: "kk-builder-edit", id: ctx.block.id, key: k, value: next });
  };
  return (
    <Tag key={text} className={[className, editable ? "kkb-edit" : "", !text ? "kkb-empty" : ""].filter(Boolean).join(" ")}
      contentEditable={editable ? ("plaintext-only" as unknown as boolean) : undefined}
      suppressContentEditableWarning
      data-placeholder={editable && !text ? "…" : undefined}
      onFocus={() => setEditing(text)}
      onBlur={(e: React.FocusEvent<HTMLElement>) => done(e.currentTarget)}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
        if (e.key === "Escape") { e.currentTarget.innerText = text; e.currentTarget.blur(); }
      }}>
      {editing ?? text}
    </Tag>
  );
}
