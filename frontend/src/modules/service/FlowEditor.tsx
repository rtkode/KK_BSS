import { usePageActiveRef } from "@/app/drafts/context";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Copy, GripVertical, Maximize2, Minus, MousePointerClick, PanelLeftClose, Play, Plus, RotateCcw, Send, Settings2, Sparkles,
  Trash2, Wand2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Select, Spinner, cx, fmtDate } from "@/ui";
import { BotPicker, Choice, ListInput, Range, Tabs, TextArea, Toggle } from "./parts";
import {
  ACTIONS, CHECKS, INPUTS, NODE_W, PASS_THROUGH, branches, childSpot, dropPort, fkeys, hasNext, links, look, newId, optionColor, outputs, simulate, tidy,
  useFlow, useFlows, type ActionKind, type CheckKind, type Flow, type FlowNode, type InputKind, type Sim,
} from "./flows";
import { useServiceChanged } from "./service";

type Draft = {
  name: string; description: string; bot_id: string; start_on: "words" | "open"; triggers: string[];
  menu_label: string; language: "" | "en" | "es"; priority: number; is_active: boolean;
};
type Side = "step" | "flow" | "try";
type View = { x: number; y: number; z: number };
type Pt = { x: number; y: number };
/** What a new step is: a kind of step, a yes/no question, or one of the actions. */
type Kind = "message" | "question" | "yesno" | "ask" | "condition" | "end" | `action:${ActionKind}`;
type From = { node: string; port: string };

const toDraft = (f: Flow): Draft => ({
  name: f.name, description: f.description ?? "", bot_id: f.bot_id ?? "", start_on: f.start_on, triggers: [...f.triggers],
  menu_label: f.menu_label ?? "", language: (f.language ?? "") as Draft["language"], priority: f.priority, is_active: f.is_active,
});

/** /service/flows/:flowId — draw a chatbot automation: questions, answers and actions on a canvas. */
export function FlowEditor() {
  const { flowId = "" } = useParams();
  const q = useFlow(flowId);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return <Editor key={q.data.id} flow={q.data} />;
}

function Editor({ flow }: { flow: Flow }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const changed = useServiceChanged();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const [d, setD] = useState<Draft>(() => toDraft(flow));
  const [nodes, setNodesRaw] = useState<FlowNode[]>(() => flow.nodes.map((n) => ({ ...n, options: n.options?.map((o) => ({ ...o })) })));
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [side, setSide] = useState<Side>("flow");
  const [sim, setSim] = useState<Sim | null>(null);
  const past = useRef<FlowNode[][]>([]);

  const setNodes = useCallback((fn: (ns: FlowNode[]) => FlowNode[], record = true) => {
    setNodesRaw((ns) => {
      const next = fn(ns);
      if (record && next !== ns) past.current = [...past.current.slice(-40), ns];
      return next;
    });
    setDirty(true);
  }, []);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setD((x) => ({ ...x, [k]: v })); setDirty(true); };
  const undo = () => { const prev = past.current.pop(); if (prev) { setNodesRaw(prev); setDirty(true); } };

  const save = useMutation({
    mutationFn: (patch?: Partial<Draft>) => {
      const b = { ...d, ...patch };
      return call(api.PUT("/api/v1/service/flows/{flow_id}", {
        params: { path: { flow_id: flow.id } },
        body: {
          tenant_id: flow.tenant_id, bot_id: b.bot_id || null, name: b.name, description: b.description || null, start_on: b.start_on,
          triggers: b.triggers, menu_label: b.menu_label || null, language: b.language || null, priority: b.priority, is_active: b.is_active,
          nodes: nodes.map((n) => ({ ...n, x: Math.round(n.x), y: Math.round(n.y) })),
        },
      }));
    },
    onSuccess: (f) => {
      qc.setQueryData(fkeys.one(flow.id), f);
      void changed();
      setD(toDraft(f));
      setNodesRaw(f.nodes);
      setDirty(false); setSavedAt(Date.now());
    },
  });
  const act = useMutation({
    mutationFn: (what: "duplicate" | "reset" | "delete") =>
      what === "duplicate" ? call(api.POST("/api/v1/service/flows/{flow_id}/duplicate", { params: { path: { flow_id: flow.id } } }))
        : what === "reset" ? call(api.POST("/api/v1/service/flows/{flow_id}/reset-stats", { params: { path: { flow_id: flow.id } } }))
          : call(api.DELETE("/api/v1/service/flows/{flow_id}", { params: { path: { flow_id: flow.id } } })).then(() => null),
    onSuccess: (f, what) => {
      void changed();
      if (what === "delete") nav("/service/flows");
      else if (what === "duplicate" && f) nav(`/service/flows/${f.id}`);
      else if (f) qc.setQueryData(fkeys.one(flow.id), f);
    },
  });

  // Ctrl+S saves, Ctrl+Z undoes, Delete removes the selected step.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const typing = (e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]");
    if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (dirty && canManage) save.mutate(undefined); return; }
    if (typing || !canManage) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); undo(); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && sel) {
      const n = nodes.find((x) => x.id === sel);
      if (n && n.type !== "start") { e.preventDefault(); remove(sel); }
    }
  };
  const onScreen = usePageActiveRef();
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (onScreen.current) keys.current(e); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const remove = (id: string) => {
    setNodes((ns) => ns.filter((n) => n.id !== id).map((n) => ({
      ...n, next: n.next === id ? null : n.next, options: n.options?.map((o) => (o.next === id ? { ...o, next: null } : o)),
    })));
    setSel(null);
  };
  const patch = (id: string, p: Partial<FlowNode>) => setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, ...p } : n)));
  const connect = (from: string, port: string, to: string | null) =>
    setNodes((ns) => ns.map((n) => n.id !== from ? n : port === "next" ? { ...n, next: to } : { ...n, options: n.options?.map((o) => (o.id === port ? { ...o, next: to } : o)) }));

  /** A new step: at a spot, or hung on a step's way out (`from`) and placed beside it. */
  const add = (kind: Kind, at?: Pt, from?: From) => {
    const taken = new Set(nodes.map((n) => n.id));
    const id = newId(kind.startsWith("action") ? "a" : kind[0]!, taken);
    const parent = from ? nodes.find((n) => n.id === from.node) : undefined;
    const out = parent ? outputs(parent).find((o) => o.port === from!.port) : undefined;
    const after = out?.next ?? null;
    const old = after ? nodes.find((x) => x.id === after) : undefined;
    // Put in between two steps: the new one takes the old one's place and what follows moves right.
    const shift = new Set<string>();
    if (old && !at) {
      const todo = [old.id];
      while (todo.length) {
        const id = todo.pop()!;
        const x = nodes.find((m) => m.id === id);
        if (!x || shift.has(id) || id === from!.node || x.x < old.x) continue;
        shift.add(id);
        for (const o of outputs(x)) if (o.next) todo.push(o.next);
      }
    }
    const spot = at ?? (old ? { x: old.x, y: old.y } : parent ? childSpot(parent, out?.index ?? 0, nodes) : { x: 200, y: 200 });
    const base: FlowNode = { id, type: "message", x: spot.x, y: spot.y, text: "", next: null, options: [] };
    let n: FlowNode;
    if (kind === "message") n = { ...base, text: t("service.flows.new.message") };
    else if (kind === "question") n = { ...base, type: "question", text: t("service.flows.new.question"), options: [
      { id: `${id}o1`, label: t("service.flows.new.option", { n: 1 }), next: null }, { id: `${id}o2`, label: t("service.flows.new.option", { n: 2 }), next: null },
    ] };
    else if (kind === "yesno") n = { ...base, type: "question", text: t("service.flows.new.yesno"), options: [
      { id: `${id}o1`, label: t("service.flows.yes"), next: null }, { id: `${id}o2`, label: t("service.flows.no"), next: null },
    ] };
    else if (kind === "ask") n = { ...base, type: "ask", text: t("service.flows.new.ask"), input: "email", field: "email" };
    else if (kind === "condition") n = { ...base, type: "condition", check: "has_email", options: [
      { id: `${id}y`, label: "Yes", next: null }, { id: `${id}n`, label: "No", next: null },
    ] };
    else if (kind === "end") n = { ...base, type: "end", text: t("service.flows.new.end") };
    else {
      const a = kind.slice(7) as ActionKind;
      n = { ...base, type: "action", action: a, ...(a === "link" ? { url: "https://", label: t("service.flows.new.linkLabel") } : {}), ...(a === "tag" ? { tag: "flow" } : {}) };
    }
    // Dropped on a line that already leads somewhere: the new step goes in between.
    if (after && hasNext(n)) n.next = after;
    else if (after && branches(n) && n.options?.[0]) n.options[0].next = after;
    setNodes((ns) => {
      const all = [...ns.map((x) => (shift.has(x.id) ? { ...x, x: x.x + NODE_W + 110 } : x)), n];
      if (!from) return all;
      return all.map((x) => x.id !== from.node ? x : from.port === "next" ? { ...x, next: id } : { ...x, options: x.options?.map((o) => (o.id === from.port ? { ...o, next: id } : o)) });
    });
    setSel(id); setSide("step");
  };

  const hits = flow.node_hits;
  const problems = useMemo(() => {
    // Worked out from the chart on screen (the server's list is for the saved chart).
    const by = new Map(nodes.map((n) => [n.id, n]));
    const reach = new Set<string>();
    const todo = nodes.filter((n) => n.type === "start").map((n) => n.id);
    while (todo.length) {
      const id = todo.pop()!;
      if (reach.has(id) || !by.has(id)) continue;
      reach.add(id);
      const n = by.get(id)!;
      for (const o of outputs(n)) if (o.next) todo.push(o.next);
    }
    return { unreached: new Set(nodes.filter((n) => !reach.has(n.id)).map((n) => n.id)), open: nodes.reduce((k, n) => k + (n.options ?? []).filter((o) => !o.next).length, 0) };
  }, [nodes]);

  const selected = nodes.find((n) => n.id === sel) ?? null;
  const done = flow.runs ? Math.round((flow.finished / flow.runs) * 100) : null;

  return (
    <div>
      <div data-tour="flow-header" className="mb-4 flex flex-wrap items-center gap-3">
        <Link to="/service/flows" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label={t("service.back")}><ArrowLeft className="size-5" /></Link>
        <span className="brand-tile-soft flex size-11 items-center justify-center rounded-2xl"><Sparkles className="size-6" /></span>
        <div className="min-w-0">
          <h1 className="font-display truncate text-2xl text-slate-900">{d.name || t("service.flows.untitled")}</h1>
          <p className="text-xs text-slate-500">{flow.tenant_name}{flow.bot_name ? ` · ${flow.bot_name}` : ` · ${t("service.answers.allBots")}`} · {t("service.editor.updated", { at: fmtDate(flow.updated_at), by: flow.updated_by ?? "—" })}</p>
        </div>
        <Badge tone={d.is_active ? "green" : "slate"}>{d.is_active ? t("service.flows.on") : t("service.flows.off")}</Badge>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
          <Stat label={t("service.flows.stat.runs")} value={flow.runs} />
          <Stat label={t("service.flows.stat.finished")} value={done == null ? "—" : `${done}%`} />
          <Stat label={t("service.flows.stat.handoffs")} value={flow.handoffs} />
        </div>
        <div data-tour="flow-save" className="ml-auto flex items-center gap-2">
          {savedAt && !dirty && <span className="text-xs text-emerald-600">{t("common.saved")}</span>}
          {dirty && <span className="text-xs text-amber-600">{t("service.editor.unsaved")}</span>}
          {canManage && !d.is_active && (
            <Button variant="secondary" onClick={() => { set("is_active", true); save.mutate({ is_active: true }); }}>{t("service.flows.switchOn")}</Button>
          )}
          {canManage && <Button onClick={() => save.mutate(undefined)} busy={save.isPending} disabled={!dirty}>{t("common.saveChanges")}</Button>}
        </div>
      </div>
      {save.error && <div className="mb-3"><Alert>{save.error.message}</Alert></div>}
      {act.error && <div className="mb-3"><Alert>{act.error.message}</Alert></div>}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Canvas nodes={nodes} setNodes={setNodes} sel={sel} canManage={canManage} hits={hits} unreached={problems.unreached} sim={sim}
          onSelect={(id) => { setSel(id); if (id) setSide("step"); }} onAdd={add} onConnect={connect} onUndo={undo} canUndo={past.current.length > 0} />
        <div data-tour="flow-side" className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <Tabs value={side} onChange={setSide} tabs={[
            { id: "step", label: t("service.flows.side.step"), icon: MousePointerClick },
            { id: "flow", label: t("service.flows.side.flow"), icon: Settings2 },
            { id: "try", label: t("service.flows.side.try"), icon: Play },
          ]} />
          <div className="mt-4">
            {side === "step" && (selected
              ? <fieldset disabled={!canManage}><StepPanel n={selected} nodes={nodes} flow={flow} patch={(p) => patch(selected.id, p)} connect={connect}
                  onDelete={() => remove(selected.id)} onCopy={() => {
                    const id = newId(selected.id[0]!, new Set(nodes.map((n) => n.id)));
                    setNodes((ns) => [...ns, { ...selected, id, x: selected.x + 30, y: selected.y + 30, next: null,
                      options: selected.options?.map((o, i) => ({ ...o, id: selected.type === "condition" ? `${id}${o.id.slice(-1)}` : `${id}o${i + 1}`, next: null })) }]);
                    setSel(id);
                  }} /></fieldset>
              : <Hint />)}
            {side === "flow" && (
              <fieldset disabled={!canManage} className="space-y-4">
                <FlowPanel d={d} set={set} flow={flow} problems={problems} />
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" busy={act.isPending && act.variables === "duplicate"} onClick={() => act.mutate("duplicate")}><Copy className="size-4" />{t("service.flows.duplicate")}</Button>
                    <Button variant="secondary" onClick={() => { if (confirm(t("service.flows.confirmReset"))) act.mutate("reset"); }}><RotateCcw className="size-4" />{t("service.flows.resetStats")}</Button>
                    <Button variant="danger" onClick={() => { if (confirm(t("service.flows.confirmDelete"))) act.mutate("delete"); }}><Trash2 className="size-4" />{t("service.flows.delete")}</Button>
                  </div>
                )}
              </fieldset>
            )}
            {side === "try" && <TryPanel nodes={nodes} sim={sim} setSim={setSim} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return <span className="rounded-full bg-white px-2.5 py-1 ring-1 ring-slate-200"><b className="tabular-nums text-slate-800">{value}</b> {label}</span>;
}

function Hint() {
  const t = useT();
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-600">
      <p className="mb-2 font-medium text-slate-800">{t("service.flows.how.title")}</p>
      <ul className="list-disc space-y-1.5 pl-5">
        {(["palette", "connect", "drop", "move", "remove", "try"] as const).map((k) => <li key={k}>{t(`service.flows.how.${k}`)}</li>)}
      </ul>
    </div>
  );
}

/* ================================================================== the canvas */

type Drag =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
  | { kind: "node"; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: "link"; node: string; port: string }
  | { kind: "new"; k: Kind; sx: number; sy: number; moved: boolean };

function Canvas({ nodes, setNodes, sel, canManage, hits, unreached, sim, onSelect, onAdd, onConnect, onUndo, canUndo }: {
  nodes: FlowNode[]; setNodes: (fn: (ns: FlowNode[]) => FlowNode[], record?: boolean) => void; sel: string | null; canManage: boolean;
  hits: Record<string, number>; unreached: Set<string>; sim: Sim | null;
  onSelect: (id: string | null) => void; onAdd: (k: Kind, at?: Pt, from?: From) => void;
  onConnect: (from: string, port: string, to: string | null) => void; onUndo: () => void; canUndo: boolean;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const drag = useRef<Drag | null>(null);
  const [linking, setLinking] = useState<{ from: Pt; to: Pt; color: string } | null>(null);
  const [menu, setMenu] = useState<{ screen: Pt; at?: Pt; from?: From } | null>(null);
  const [anchors, setAnchors] = useState<Record<string, Pt>>({});
  const [palette, setPalette] = useState(canManage);
  // A new step being dragged from the palette: where it is (in the canvas) and what it would hang on.
  const [ghost, setGhost] = useState<{ k: Kind; x: number; y: number } | null>(null);
  const [target, setTarget] = useState<From | null>(null);
  const PAL_W = palette && canManage ? 228 : 0;

  /** What a new step let go at this point would hang on: an answer or dot under it, or a step's first open way out. */
  const dropAt = useCallback((cx: number, cy: number): From | null => {
    const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
    const port = el?.closest<HTMLElement>("[data-drop]")?.dataset.drop;
    if (port) { const [node, p] = port.split("|"); return { node: node!, port: p! }; }
    const nid = el?.closest<HTMLElement>("[data-flow-node]")?.dataset.flowNode;
    const n = nid ? nodes.find((x) => x.id === nid) : undefined;
    const o = n ? dropPort(n) : null;
    return n && o ? { node: n.id, port: o.port } : null;
  }, [nodes]);

  const toWorld = useCallback((cx: number, cy: number): Pt => {
    const r = box.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z };
  }, []);

  // Where each port and input is, measured from the steps as drawn.
  const measure = useCallback(() => {
    const w = world.current;
    if (!w) return;
    const base = w.getBoundingClientRect();
    const z = viewRef.current.z;
    const out: Record<string, Pt> = {};
    w.querySelectorAll<HTMLElement>("[data-anchor]").forEach((el) => {
      const r = el.getBoundingClientRect();
      out[el.dataset.anchor!] = { x: (r.left + r.width / 2 - base.left) / z, y: (r.top + r.height / 2 - base.top) / z };
    });
    setAnchors((old) => (JSON.stringify(old) === JSON.stringify(out) ? old : out));
  }, []);
  useLayoutEffect(measure, [nodes, view.z, measure]);
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    const ro = new ResizeObserver(measure);
    w.querySelectorAll("[data-flow-node]").forEach((n) => ro.observe(n));
    return () => ro.disconnect();
  }, [nodes, measure]);

  const fit = useCallback(() => {
    const el = box.current;
    if (!el || !nodes.length) return;
    const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
    const minX = Math.min(...xs) - 40, minY = Math.min(...ys) - 40;
    const maxX = Math.max(...xs) + NODE_W + 60, maxY = Math.max(...ys) + 260;
    const top = 56; // under the tools
    const w = el.clientWidth - PAL_W; // beside the palette
    const z = Math.max(0.35, Math.min(1.1, w / (maxX - minX), (el.clientHeight - top) / (maxY - minY)));
    setView({ z, x: PAL_W - minX * z + (w - (maxX - minX) * z) / 2, y: -minY * z + top });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length, PAL_W]);
  useEffect(() => { fit(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomAt = (factor: number, cx?: number, cy?: number) => {
    const el = box.current!;
    const r = el.getBoundingClientRect();
    const px = cx ?? r.left + el.clientWidth / 2, py = cy ?? r.top + el.clientHeight / 2;
    setView((v) => {
      const z = Math.max(0.3, Math.min(1.8, v.z * factor));
      const k = z / v.z;
      return { z, x: px - r.left - (px - r.left - v.x) * k, y: py - r.top - (py - r.top - v.y) * k };
    });
  };

  // Scroll pans, Ctrl/⌘ + scroll zooms.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const g = drag.current;
      if (!g) return;
      if (g.kind === "pan") setView((v) => ({ ...v, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy }));
      if (g.kind === "node") {
        const z = viewRef.current.z;
        const dx = (e.clientX - g.sx) / z, dy = (e.clientY - g.sy) / z;
        if (!g.moved && Math.hypot(dx, dy) < 3) return;
        if (!g.moved) setNodes((ns) => [...ns], true);
        g.moved = true;
        setNodes((ns) => ns.map((n) => (n.id === g.id ? { ...n, x: Math.round((g.ox + dx) / 10) * 10, y: Math.round((g.oy + dy) / 10) * 10 } : n)), false);
      }
      if (g.kind === "link") {
        const p = toWorld(e.clientX, e.clientY);
        setLinking((l) => (l ? { ...l, to: p } : l));
      }
      if (g.kind === "new") {
        if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 5) return;
        g.moved = true;
        const r = box.current!.getBoundingClientRect();
        setGhost({ k: g.k, x: e.clientX - r.left, y: e.clientY - r.top });
        const d = dropAt(e.clientX, e.clientY);
        setTarget((old) => (old?.node === d?.node && old?.port === d?.port ? old : d));
      }
    };
    const up = (e: PointerEvent) => {
      const g = drag.current;
      drag.current = null;
      if (g?.kind === "new") {
        setGhost(null); setTarget(null);
        if (!g.moved) {
          // A click: after the selected step's first open way out, else in the middle.
          const s = sel ? nodes.find((n) => n.id === sel) : undefined;
          const o = s ? dropPort(s) : null;
          if (s && o) onAdd(g.k, undefined, { node: s.id, port: o.port });
          else { const el = box.current!; const r = el.getBoundingClientRect(); onAdd(g.k, toWorld(r.left + PAL_W + (el.clientWidth - PAL_W) / 2 - NODE_W / 2, r.top + el.clientHeight / 3)); }
          return;
        }
        const d = dropAt(e.clientX, e.clientY);
        const r = box.current!.getBoundingClientRect();
        if (d) onAdd(g.k, undefined, d);
        else if (e.clientX > r.left + PAL_W && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) onAdd(g.k, toWorld(e.clientX - 40, e.clientY - 20));
        return;
      }
      if (g?.kind === "link") {
        setLinking(null);
        const hit = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-flow-node]");
        const target = hit?.dataset.flowNode;
        if (target && target !== g.node) {
          const tn = nodes.find((n) => n.id === target);
          if (tn && tn.type !== "start") onConnect(g.node, g.port, target);
        } else if (!hit && box.current?.contains(e.target as Node)) {
          const r = box.current.getBoundingClientRect();
          setMenu({ screen: { x: e.clientX - r.left, y: e.clientY - r.top }, at: toWorld(e.clientX, e.clientY - 24), from: { node: g.node, port: g.port } });
        }
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [nodes, onConnect, setNodes, toWorld, dropAt, onAdd, sel, PAL_W]);

  const startPan = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    setMenu(null);
    onSelect(null);
    drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  };
  const startNode = (e: RPointerEvent, n: FlowNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    setMenu(null);
    onSelect(n.id);
    if (canManage) drag.current = { kind: "node", id: n.id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y, moved: false };
  };
  const startLink = (e: RPointerEvent, n: FlowNode, port: string, color: string) => {
    if (!canManage || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setMenu(null);
    const from = anchors[`${n.id}:${port}`] ?? toWorld(e.clientX, e.clientY);
    drag.current = { kind: "link", node: n.id, port };
    setLinking({ from, to: toWorld(e.clientX, e.clientY), color });
  };

  const startNew = (e: RPointerEvent, k: Kind) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setMenu(null);
    drag.current = { kind: "new", k, sx: e.clientX, sy: e.clientY, moved: false };
  };
  const plus = (e: RMouseEvent, from: From) => {
    e.stopPropagation();
    const r = box.current!.getBoundingClientRect();
    setMenu({ screen: { x: e.clientX - r.left + 12, y: e.clientY - r.top - 20 }, from });
  };

  const lines = links(nodes);
  const hot = new Set(sim?.path ?? []);
  const visited = new Set(sim?.visited ?? []);

  return (
    <div ref={box} data-tour="flow-canvas" onPointerDown={startPan}
      className="flow-grid shadow-card relative h-[calc(100vh-210px)] min-h-[520px] touch-none select-none overflow-clip rounded-2xl border border-slate-200/80 bg-white"
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${18 * view.z}px ${18 * view.z}px` }}>
      <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
        <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1} aria-hidden>
          {lines.map((l) => {
            const a = anchors[`${l.from}:${l.port}`], b = anchors[`${l.to}:in`];
            if (!a || !b) return null;
            const d = curve(a, b);
            const key = `${l.from}>${l.port}`;
            const on = hot.has(key);
            return (
              <g key={key}>
                <path d={d} fill="none" stroke={l.color} strokeWidth={on ? 3 : 2} strokeOpacity={on ? 1 : 0.8} strokeLinecap="round" />
                {on && <path d={d} fill="none" stroke={l.color} strokeWidth={4} strokeLinecap="round" strokeDasharray="2 14" className="flow-dash" />}
                {canManage && (
                  <path d={d} fill="none" stroke="transparent" strokeWidth={14} className="pointer-events-auto cursor-pointer" onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onConnect(l.from, l.port, null)}><title>{t("service.flows.clickToCut")}</title></path>
                )}
              </g>
            );
          })}
          {linking && <path d={curve(linking.from, linking.to)} fill="none" stroke={linking.color} strokeWidth={2} strokeDasharray="5 6" />}
        </svg>
        {nodes.map((n) => (
          <NodeCard key={n.id} n={n} selected={sel === n.id} canManage={canManage} hits={hits} unreached={unreached.has(n.id)}
            current={sim?.at === n.id} visited={visited.has(n.id)} onDown={(e) => startNode(e, n)} onPort={(e, port, color) => startLink(e, n, port, color)}
            dragging={!!ghost} target={target?.node === n.id ? target.port : null} onPlus={(e, port) => plus(e, { node: n.id, port })} />
        ))}
      </div>

      {/* tools */}
      {canManage && palette && <Palette onDown={startNew} onHide={() => setPalette(false)} />}
      <div data-tour="flow-tools" className="absolute top-3 flex flex-wrap items-center gap-1.5" style={{ left: 12 + PAL_W }} onPointerDown={(e) => e.stopPropagation()}>
        {canManage && !palette && (
          <Button onClick={() => setPalette(true)}><Plus className="size-4" />{t("service.flows.addStep")}</Button>
        )}
        <div className="flex items-center rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
          <ToolBtn label={t("service.flows.zoomOut")} onClick={() => zoomAt(1 / 1.2)}><Minus className="size-4" /></ToolBtn>
          <span className="w-11 text-center text-xs tabular-nums text-slate-500">{Math.round(view.z * 100)}%</span>
          <ToolBtn label={t("service.flows.zoomIn")} onClick={() => zoomAt(1.2)}><Plus className="size-4" /></ToolBtn>
          <ToolBtn label={t("service.flows.fit")} onClick={fit}><Maximize2 className="size-4" /></ToolBtn>
        </div>
        {canManage && (
          <div className="flex items-center rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
            <ToolBtn label={t("service.flows.tidy")} onClick={() => { setNodes((ns) => tidy(ns)); setTimeout(fit, 30); }}><Wand2 className="size-4" /></ToolBtn>
            <ToolBtn label={t("service.flows.undo")} onClick={onUndo} disabled={!canUndo}><RotateCcw className="size-4" /></ToolBtn>
          </div>
        )}
      </div>
      <Legend left={12 + PAL_W} />
      {ghost && <Ghost k={ghost.k} x={ghost.x} y={ghost.y} on={!!target} />}
      {menu && (
        <AddMenu at={menu.screen} onPick={(k) => { onAdd(k, menu.at, menu.from); setMenu(null); }} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

function curve(a: Pt, b: Pt) {
  const back = b.x < a.x + 30;
  const k = back ? Math.max(90, Math.abs(b.y - a.y) / 2) : Math.max(40, (b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + k},${a.y} ${b.x - k},${b.y} ${b.x},${b.y}`;
}

function ToolBtn({ label, onClick, children, disabled }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} disabled={disabled}
      className="flex size-9 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40">{children}</button>
  );
}

function Legend({ left }: { left: number }) {
  const t = useT();
  return (
    <div style={{ left }} className="pointer-events-none absolute bottom-3 hidden flex-wrap gap-3 rounded-xl bg-white/90 px-3 py-2 text-[11px] text-slate-500 shadow-sm ring-1 ring-slate-200 sm:flex">
      <span className="flex items-center gap-1.5"><i className="h-0.5 w-5 rounded bg-emerald-500" />{t("service.flows.legend.yes")}</span>
      <span className="flex items-center gap-1.5"><i className="h-0.5 w-5 rounded bg-rose-500" />{t("service.flows.legend.no")}</span>
      <span className="flex items-center gap-1.5"><i className="h-0.5 w-5 rounded bg-violet-500" />{t("service.flows.legend.option")}</span>
      <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-[var(--brand-primary)] shadow-[0_0_0_4px_color-mix(in_srgb,var(--brand-primary)_25%,transparent)]" />{t("service.flows.legend.now")}</span>
    </div>
  );
}

const KINDS: { group: "steps" | "actions"; kinds: Kind[] }[] = [
  { group: "steps", kinds: ["message", "yesno", "question", "ask", "condition", "end"] },
  { group: "actions", kinds: ACTIONS.map((a) => `action:${a}` as Kind) },
];

const kindLook = (k: Kind) =>
  k === "yesno" ? look({ type: "question" }) : k.startsWith("action:") ? look({ type: "action", action: k.slice(7) as ActionKind }) : look({ type: k as FlowNode["type"] });

/** The step types down the left of the canvas: drag one onto an answer or a step, or click to add it after the selected step. */
function Palette({ onDown, onHide }: { onDown: (e: RPointerEvent, k: Kind) => void; onHide: () => void }) {
  const t = useT();
  return (
    <div data-tour="flow-palette" className="absolute bottom-3 left-3 top-3 z-10 flex w-[216px] flex-col overflow-hidden rounded-2xl bg-white/95 shadow-lg ring-1 ring-slate-200 backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
        <span className="text-sm font-semibold text-slate-800">{t("service.flows.palette.title")}</span>
        <button type="button" onClick={onHide} title={t("service.flows.palette.hide")} aria-label={t("service.flows.palette.hide")}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><PanelLeftClose className="size-4" /></button>
      </div>
      <p className="px-3 pt-2 text-[11px] leading-snug text-slate-500">{t("service.flows.palette.hint")}</p>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {KINDS.map((g) => (
          <div key={g.group} className="mb-1">
            <p className="px-1.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t(`service.flows.group.${g.group}`)}</p>
            {g.kinds.map((k) => {
              const lk = kindLook(k);
              const Icon = lk.icon;
              return (
                <div key={k} role="button" tabIndex={0} onPointerDown={(e) => onDown(e, k)} title={t(`service.flows.kindHint.${k.replace(":", "_")}`)}
                  className="group flex cursor-grab items-center gap-2 rounded-xl px-1.5 py-1.5 hover:bg-slate-50 active:cursor-grabbing">
                  <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", lk.tile)}><Icon className="size-3.5" /></span>
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-700">{t(`service.flows.kind.${k.replace(":", "_")}`)}</span>
                  <GripVertical className="size-3.5 shrink-0 text-slate-300 group-hover:text-slate-500" />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The step following the pointer while it's dragged from the palette. */
function Ghost({ k, x, y, on }: { k: Kind; x: number; y: number; on: boolean }) {
  const t = useT();
  const lk = kindLook(k);
  const Icon = lk.icon;
  return (
    <div className={cx("pointer-events-none absolute z-30 flex w-52 items-center gap-2 rounded-2xl border-2 bg-white px-3 py-2 shadow-xl transition-transform", lk.ring, on && "scale-105")}
      style={{ left: x + 14, top: y + 10, opacity: 0.95 }}>
      <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", lk.tile)}><Icon className="size-3.5" /></span>
      <span className="truncate text-[13px] font-semibold text-slate-800">{t(`service.flows.kind.${k.replace(":", "_")}`)}</span>
    </div>
  );
}

function AddMenu({ at, onPick, onClose }: { at: Pt; onPick: (k: Kind) => void; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  // Kept inside the canvas: moved up or left when it would run over the edge.
  useLayoutEffect(() => {
    const el = ref.current, box = el?.parentElement;
    if (!el || !box) return;
    setPos({ x: Math.max(8, Math.min(at.x, box.clientWidth - el.offsetWidth - 8)), y: Math.max(8, Math.min(at.y, box.clientHeight - el.offsetHeight - 8)) });
  }, [at]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div ref={ref} className="absolute z-20 max-h-[calc(100%-16px)] w-64 overflow-y-auto rounded-2xl bg-white p-2 shadow-xl ring-1 ring-slate-200" style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}>
      {KINDS.map((g) => (
        <div key={g.group} className="mb-1 last:mb-0">
          <p className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t(`service.flows.group.${g.group}`)}</p>
          {g.kinds.map((k) => {
            const lk = kindLook(k);
            const Icon = lk.icon;
            return (
              <button key={k} type="button" onClick={() => onPick(k)} className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-slate-50">
                <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", lk.tile)}><Icon className="size-3.5" /></span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-800">{t(`service.flows.kind.${k.replace(":", "_")}`)}</span>
                  <span className="block truncate text-[11px] text-slate-500">{t(`service.flows.kindHint.${k.replace(":", "_")}`)}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function NodeCard({ n, selected, canManage, hits, unreached, current, visited, onDown, onPort, dragging, target, onPlus }: {
  n: FlowNode; selected: boolean; canManage: boolean; hits: Record<string, number>; unreached: boolean; current: boolean; visited: boolean;
  onDown: (e: RPointerEvent) => void; onPort: (e: RPointerEvent, port: string, color: string) => void;
  /** A new step is being dragged from the palette; `target` is the way out of this step it would hang on. */
  dragging: boolean; target: string | null; onPlus: (e: RMouseEvent, port: string) => void;
}) {
  const t = useT();
  const lk = look(n);
  const Icon = lk.icon;
  const count = hits[n.id] ?? 0;
  const title = n.type === "action" ? t(`service.flows.kind.action_${n.action ?? "handoff"}`) : t(`service.flows.kind.${n.type}`);
  const body = n.type === "action" && n.action === "link" ? (n.label || n.url) : n.type === "action" && n.action === "tag" ? `#${n.tag ?? ""}`
    : n.type === "ask" ? `${t(`service.flows.input.${n.input ?? "text"}`)} → {${n.field ?? n.input ?? "answer"}}`
      : n.type === "condition" ? (n.check === "answer" ? `{${n.field ?? ""}} ∋ ${n.value ?? ""}` : t(`service.flows.check.${n.check ?? "has_email"}`)) : null;
  const plusBtn = (port: string, className: string) => canManage && !dragging && (
    <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => onPlus(e, port)} title={t("service.flows.addNext")} aria-label={t("service.flows.addNext")}
      className={cx("absolute z-10 flex size-5 items-center justify-center rounded-full border border-dashed border-slate-300 bg-white text-slate-400 shadow-sm hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)]", className)}>
      <Plus className="size-3" />
    </button>
  );
  const nextOpen = hasNext(n) && !n.next;
  return (
    <div data-flow-node={n.id} onPointerDown={onDown}
      className={cx("absolute rounded-2xl border-2 bg-white shadow-sm transition-shadow", lk.ring,
        canManage ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        selected && "ring-2 ring-[var(--brand-primary)] ring-offset-2",
        unreached && "border-dashed opacity-75",
        visited && !current && "shadow-[0_0_0_4px_rgba(16,185,129,0.15)]",
        current && "flow-glow",
        target === "next" && "shadow-[0_0_0_4px_color-mix(in_srgb,var(--brand-primary)_30%,transparent)]")}
      style={{ left: n.x, top: n.y, width: n.type === "start" ? 200 : NODE_W }}>
      {n.type !== "start" && <span data-anchor={`${n.id}:in`} className="absolute -left-[7px] top-[22px] size-3 rounded-full border-2 border-white bg-slate-400 shadow" />}
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", lk.tile)}><Icon className="size-3.5" /></span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-900">{title}</span>
        {count > 0 && <span className="rounded-full bg-slate-100 px-1.5 text-[10.5px] font-semibold tabular-nums text-slate-600" title={t("service.flows.reached", { count })}>{count}</span>}
        {unreached && <span title={t("service.flows.unreached")}><AlertTriangle className="size-3.5 text-amber-500" /></span>}
      </div>
      <div className="px-3 pb-3 pt-1.5">
        {n.text && <p className={cx("line-clamp-3 whitespace-pre-line text-xs leading-relaxed", n.type === "condition" ? "italic text-slate-400" : "text-slate-600")}>{n.text}</p>}
        {body && <p className={cx("mt-1 truncate text-xs font-medium", n.type === "ask" ? "text-cyan-700" : n.type === "condition" ? "text-orange-700" : "text-teal-700")}>{body}</p>}
        {n.type === "start" && !n.text && <p className="text-xs text-slate-500">{t("service.flows.startHint")}</p>}
        {n.type === "action" && n.action && !PASS_THROUGH.includes(n.action) && <p className="mt-1 text-[11px] text-slate-400">{t("service.flows.endsFlow")}</p>}
        {dragging && target === "next" && <p className="mt-1.5 rounded-lg bg-[color-mix(in_srgb,var(--brand-primary)_12%,transparent)] px-2 py-1 text-center text-[11px] font-semibold text-[var(--brand-primary)]">{t("service.flows.dropHere")}</p>}
      </div>
      {branches(n) && (
        <ul className="space-y-1 border-t border-slate-100 px-2 py-2">
          {(n.options ?? []).map((o) => {
            const c = optionColor(o.label, lk.stroke);
            const picked = hits[`${n.id}:${o.id}`] ?? 0;
            const label = n.type === "condition" ? t(o.id.endsWith("y") ? "service.flows.yes" : "service.flows.no") : o.label;
            const on = target === o.id;
            return (
              <li key={o.id} data-drop={`${n.id}|${o.id}`}
                className={cx("relative flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition", on ? "bg-[color-mix(in_srgb,var(--brand-primary)_16%,transparent)] ring-2 ring-[var(--brand-primary)]" : dragging ? "bg-slate-50 ring-1 ring-dashed ring-slate-300" : "bg-slate-50")}>
                <span className="size-2 shrink-0 rounded-full" style={{ background: c }} />
                <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{label}</span>
                {on && <span className="text-[10px] font-semibold text-[var(--brand-primary)]">{t("service.flows.dropHere")}</span>}
                {!on && picked > 0 && <span className="tabular-nums text-[10.5px] text-slate-400">{picked}</span>}
                {!on && !o.next && <span className="text-[10px] text-amber-600">{t("service.flows.open")}</span>}
                <Port anchor={`${n.id}:${o.id}`} color={c} onDown={(e) => onPort(e, o.id, c)} canManage={canManage} className="-right-[15px] top-1/2 -translate-y-1/2" />
                {!o.next && plusBtn(o.id, "-right-[44px] top-1/2 -translate-y-1/2")}
              </li>
            );
          })}
        </ul>
      )}
      {hasNext(n) && (
        <span data-drop={`${n.id}|next`} className="absolute -right-[16px] top-[8px] z-10 size-8">
          <Port anchor={`${n.id}:next`} color={lk.stroke} onDown={(e) => onPort(e, "next", lk.stroke)} canManage={canManage} className="left-[10px] top-[14px]" />
        </span>
      )}
      {nextOpen && plusBtn("next", "-right-[40px] top-[18px]")}
    </div>
  );
}

function Port({ anchor, color, onDown, canManage, className }: { anchor: string; color: string; onDown: (e: RPointerEvent) => void; canManage: boolean; className?: string }) {
  const t = useT();
  return (
    <span data-anchor={anchor} onPointerDown={onDown} title={canManage ? t("service.flows.dragToConnect") : undefined}
      className={cx("absolute z-10 size-3.5 rounded-full border-2 border-white shadow", canManage && "cursor-crosshair hover:scale-125", className)}
      style={{ background: color }} />
  );
}

/* ================================================================== side panels */

function nodeName(t: ReturnType<typeof useT>, n: FlowNode) {
  const kind = n.type === "action" ? t(`service.flows.kind.action_${n.action ?? "handoff"}`) : t(`service.flows.kind.${n.type}`);
  const text = (n.text || n.label || n.tag || "").replace(/\s+/g, " ").slice(0, 38);
  return text ? `${kind}: ${text}` : kind;
}

function GoesTo({ label, value, self, nodes, onChange }: { label: string; value: string | null | undefined; self: string; nodes: FlowNode[]; onChange: (v: string | null) => void }) {
  const t = useT();
  return (
    <Select label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}
      options={[{ value: "", label: t("service.flows.endsHere") }, ...nodes.filter((x) => x.id !== self && x.type !== "start").map((x) => ({ value: x.id, label: nodeName(t, x) }))]} />
  );
}

function StepPanel({ n, nodes, flow, patch, connect, onDelete, onCopy }: {
  n: FlowNode; nodes: FlowNode[]; flow: Flow; patch: (p: Partial<FlowNode>) => void; connect: (from: string, port: string, to: string | null) => void;
  onDelete: () => void; onCopy: () => void;
}) {
  const t = useT();
  const others = useFlows(flow.tenant_id, "").data?.filter((f) => f.id !== flow.id) ?? [];
  const lk = look(n);
  const Icon = lk.icon;
  const opts = n.options ?? [];
  const setOpt = (i: number, p: Partial<{ label: string; next: string | null }>) => patch({ options: opts.map((o, j) => (j === i ? { ...o, ...p } : o)) });
  return (
    <div className="space-y-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
      <div className="flex items-center gap-2.5">
        <span className={cx("flex size-9 items-center justify-center rounded-xl", lk.tile)}><Icon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-900">{n.type === "action" ? t(`service.flows.kind.action_${n.action}`) : t(`service.flows.kind.${n.type}`)}</p>
          <p className="text-xs text-slate-500">{t(`service.flows.kindHint.${n.type === "action" ? `action_${n.action}` : n.type}`)}</p>
        </div>
      </div>

      {n.type === "action" && (
        <Select label={t("service.flows.field.action")} value={n.action ?? "handoff"} onChange={(e) => {
          const a = e.target.value as ActionKind;
          patch({ action: a, next: PASS_THROUGH.includes(a) ? n.next : null, ...(a === "link" && !n.url ? { url: "https://" } : {}), ...(a === "tag" && !n.tag ? { tag: "flow" } : {}) });
        }} options={ACTIONS.map((a) => ({ value: a, label: t(`service.flows.kind.action_${a}`) }))} />
      )}

      <TextArea label={t(`service.flows.field.text.${n.type}`)} hint={t(`service.flows.field.textHint.${n.type}`)} value={n.text} rows={n.type === "question" ? 3 : 4}
        maxLength={2000} onChange={(v) => patch({ text: v })} />

      {n.type === "question" && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700">{t("service.flows.field.answers")}</span>
            <button type="button" className="text-xs font-medium text-[var(--brand-primary)] hover:underline"
              onClick={() => patch({ options: [{ id: opts[0]?.id ?? `${n.id}o1`, label: t("service.flows.yes"), next: opts[0]?.next ?? null }, { id: opts[1]?.id ?? `${n.id}o2`, label: t("service.flows.no"), next: opts[1]?.next ?? null }] })}>
              {t("service.flows.makeYesNo")}
            </button>
          </div>
          <p className="mb-2 text-xs text-slate-500">{t("service.flows.field.answersHint")}</p>
          <div className="space-y-2">
            {opts.map((o, i) => (
              <div key={o.id} className="rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200/70">
                <div className="flex items-end gap-2">
                  <span className="mb-2.5 size-2.5 shrink-0 rounded-full" style={{ background: optionColor(o.label, lk.stroke) }} />
                  <div className="min-w-0 flex-1"><Field label={t("service.flows.field.answerN", { n: i + 1 })} value={o.label} maxLength={60} onChange={(e) => setOpt(i, { label: e.target.value })} /></div>
                  <button type="button" disabled={opts.length < 2} onClick={() => patch({ options: opts.filter((_, j) => j !== i) })} aria-label={t("common.delete")}
                    className="mb-1.5 rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-rose-600 disabled:opacity-30"><Trash2 className="size-4" /></button>
                </div>
                <div className="mt-2"><GoesTo label={t("service.flows.field.thenGoTo")} value={o.next} self={n.id} nodes={nodes} onChange={(v) => connect(n.id, o.id, v)} /></div>
              </div>
            ))}
          </div>
          {opts.length < 8 && (
            <Button variant="secondary" className="mt-2" onClick={() => {
              const taken = new Set(opts.map((o) => o.id));
              let k = opts.length + 1;
              while (taken.has(`${n.id}o${k}`)) k++;
              patch({ options: [...opts, { id: `${n.id}o${k}`, label: t("service.flows.new.option", { n: opts.length + 1 }), next: null }] });
            }}><Plus className="size-4" />{t("service.flows.addAnswer")}</Button>
          )}
        </div>
      )}

      {n.type === "ask" && (
        <>
          <div>
            <Select label={t("service.flows.field.input")} value={n.input ?? "text"}
              onChange={(e) => {
                const v = e.target.value as InputKind;
                patch({ input: v, ...(!n.field || n.field === (n.input ?? "text") ? { field: v } : {}) });
              }} options={INPUTS.map((k) => ({ value: k, label: t(`service.flows.input.${k}`) }))} />
            <p className="mt-1 text-xs text-slate-500">{t(`service.flows.inputHint.${n.input ?? "text"}`)}</p>
          </div>
          <Field label={t("service.flows.field.saveAs")} hint={t("service.flows.field.saveAsHint", { example: `{${n.field || n.input || "answer"}}` })} value={n.field ?? ""} maxLength={24}
            onChange={(e) => patch({ field: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} />
        </>
      )}
      {n.type === "condition" && (
        <>
          <Select label={t("service.flows.field.check")} value={n.check ?? "has_email"} onChange={(e) => patch({ check: e.target.value as CheckKind })}
            options={CHECKS.map((k) => ({ value: k, label: t(`service.flows.check.${k}`) }))} />
          {n.check === "answer" && (
            <>
              <Select label={t("service.flows.field.checkField")} value={n.field ?? ""} onChange={(e) => patch({ field: e.target.value })}
                options={[{ value: "", label: "—" }, ...[...new Set(nodes.filter((x) => x.type === "ask").map((x) => x.field || x.input || "text"))].map((f) => ({ value: f, label: `{${f}}` }))]} />
              <Field label={t("service.flows.field.checkValue")} hint={t("service.flows.field.checkValueHint")} value={n.value ?? ""} maxLength={80} onChange={(e) => patch({ value: e.target.value })} />
            </>
          )}
          {opts.map((o) => (
            <GoesTo key={o.id} label={t(o.id.endsWith("y") ? "service.flows.field.yesGoTo" : "service.flows.field.noGoTo")} value={o.next} self={n.id} nodes={nodes} onChange={(v) => connect(n.id, o.id, v)} />
          ))}
        </>
      )}
      {n.type === "action" && n.action === "link" && (
        <>
          <Field label={t("service.flows.field.url")} value={n.url ?? ""} onChange={(e) => patch({ url: e.target.value })} placeholder="https://" />
          <Field label={t("service.flows.field.linkLabel")} value={n.label ?? ""} maxLength={80} onChange={(e) => patch({ label: e.target.value })} />
        </>
      )}
      {n.type === "action" && n.action === "tag" && (
        <Field label={t("service.flows.field.tag")} hint={t("service.flows.field.tagHint")} value={n.tag ?? ""} maxLength={40} onChange={(e) => patch({ tag: e.target.value })} />
      )}
      {n.type === "action" && n.action === "flow" && (
        <Select label={t("service.flows.field.flow")} value={n.flow_id ?? ""} onChange={(e) => patch({ flow_id: e.target.value || null })}
          options={[{ value: "", label: t("service.flows.field.chooseFlow") }, ...others.map((f) => ({ value: f.id, label: f.name }))]} />
      )}

      {hasNext(n) && <GoesTo label={t("service.flows.field.thenGoTo")} value={n.next} self={n.id} nodes={nodes} onChange={(v) => connect(n.id, "next", v)} />}

      {n.type !== "start" && (
        <div className="flex gap-2 border-t border-slate-100 pt-3">
          <Button variant="secondary" onClick={onCopy}><Copy className="size-4" />{t("service.flows.copyStep")}</Button>
          <Button variant="danger" onClick={onDelete}><Trash2 className="size-4" />{t("service.flows.deleteStep")}</Button>
        </div>
      )}
    </div>
  );
}

function FlowPanel({ d, set, flow, problems }: { d: Draft; set: <K extends keyof Draft>(k: K, v: Draft[K]) => void; flow: Flow; problems: { unreached: Set<string>; open: number } }) {
  const t = useT();
  return (
    <div className="space-y-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
      <Field label={t("service.flows.field.name")} value={d.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
      <TextArea label={t("service.flows.field.description")} value={d.description} rows={2} maxLength={300} onChange={(v) => set("description", v)} />
      <div>
        <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.flows.field.bot")}</span>
        <BotPicker tenant={flow.tenant_id} value={d.bot_id} onChange={(v) => set("bot_id", v)} allLabel={t("service.answers.allBots")} />
      </div>
      <Choice label={t("service.flows.field.startOn")} value={d.start_on} onChange={(v) => set("start_on", v)}
        options={[{ value: "words", label: t("service.flows.startOn.words") }, { value: "open", label: t("service.flows.startOn.open") }]} />
      <p className="-mt-2 text-xs text-slate-500">{t(`service.flows.startOnHint.${d.start_on}`)}</p>
      {d.start_on === "words" && (
        <>
          <Field label={t("service.flows.field.menuLabel")} hint={t("service.flows.field.menuLabelHint")} value={d.menu_label} maxLength={60}
            onChange={(e) => set("menu_label", e.target.value)} placeholder={t("service.flows.field.menuLabelPh")} />
          <ListInput label={t("service.flows.field.triggers")} hint={t("service.flows.field.triggersHint")} value={d.triggers} onChange={(v) => set("triggers", v)} placeholder={t("service.flows.field.triggersPh")} />
        </>
      )}
      <Select label={t("service.answers.language")} value={d.language} onChange={(e) => set("language", e.target.value as Draft["language"])}
        options={[{ value: "", label: t("service.answers.anyLanguage") }, { value: "en", label: t("service.lang.en") }, { value: "es", label: t("service.lang.es") }]} />
      <Range label={t("service.answers.priority")} value={d.priority} onChange={(v) => set("priority", v)} min={0} max={100} />
      <Toggle label={t("service.flows.field.active")} hint={t("service.flows.field.activeHint")} checked={d.is_active} onChange={(v) => set("is_active", v)} />
      {(problems.unreached.size > 0 || problems.open > 0) && (
        <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 ring-1 ring-amber-200">
          <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-3.5" />{t("service.flows.checks")}</p>
          {problems.unreached.size > 0 && <p className="mt-1">{t("service.flows.unreachedN", { count: problems.unreached.size })}</p>}
          {problems.open > 0 && <p className="mt-1">{t("service.flows.openN", { count: problems.open })}</p>}
        </div>
      )}
    </div>
  );
}

function TryPanel({ nodes, sim, setSim }: { nodes: FlowNode[]; sim: Sim | null; setSim: (s: Sim | null) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const note = (n: FlowNode, data: Record<string, string>) =>
    n.type === "condition" ? t("service.flows.sim.check", { check: t(`service.flows.check.${n.check ?? "has_email"}`) })
      : t(`service.flows.sim.${n.action ?? "handoff"}`, { tag: n.tag ?? "", flow: "", country: data.country ?? t("service.flows.sim.anyCountry") });
  const restart = () => {
    const st = nodes.find((n) => n.type === "start");
    setSim(simulate(nodes, st?.id ?? null, { lines: [], at: null, options: [], visited: [], path: [] }, note));
  };
  useEffect(() => { if (!sim) restart(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [sim]);
  const choose = (label: string, oid: string) => {
    if (!sim?.at) return;
    const o = sim.options.find((x) => x.id === oid)!;
    const prev: Sim = { ...sim, lines: [...sim.lines, { who: "you", text: label }], path: [...sim.path, `${sim.at}>${oid}`] };
    setSim(o.next ? simulate(nodes, o.next, prev, note) : { ...prev, at: null, options: [], lines: [...prev.lines, { who: "bot", text: t("service.flows.sim.done") }] });
  };
  const typed = () => {
    const v = text.trim();
    if (!v || !sim?.at) return;
    if (sim.asking) {
      // A collect-info step: keep the answer and go on.
      const n = nodes.find((x) => x.id === sim.at);
      setText("");
      if (!n) return;
      if (n.input === "email" && !/[\w.+-]+@[\w-]+(\.[\w-]+)+/.test(v)) {
        setSim({ ...sim, lines: [...sim.lines, { who: "you", text: v }, { who: "bot", text: t("service.flows.sim.pick") }] });
        return;
      }
      const prev: Sim = { ...sim, asking: false, lines: [...sim.lines, { who: "you", text: v }], data: { ...sim.data, [n.field || n.input || "text"]: v }, path: [...sim.path, `${n.id}>next`] };
      setSim(n.next ? simulate(nodes, n.next, prev, note) : { ...prev, at: null, options: [], lines: [...prev.lines, { who: "bot", text: t("service.flows.sim.done") }] });
      return;
    }
    const f = v.toLowerCase();
    const o = sim.options.find((x) => x.label.toLowerCase() === f)
      ?? (/^\d+$/.test(f) ? sim.options[Number(f) - 1] : undefined)
      ?? sim.options.find((x) => optionColor(x.label, "") !== "" && optionColor(x.label, "") === optionColor(v, ""))
      ?? sim.options.find((x) => f.includes(x.label.toLowerCase()));
    setText("");
    if (o) choose(v, o.id);
    else setSim({ ...sim, lines: [...sim.lines, { who: "you", text: v }, { who: "bot", text: t("service.flows.sim.pick") }] });
  };
  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <p className="text-sm font-medium text-slate-800">{t("service.flows.tryTitle")}</p>
        <button type="button" onClick={restart} className="flex items-center gap-1 text-xs font-medium text-[var(--brand-primary)] hover:underline"><RotateCcw className="size-3.5" />{t("service.flows.restart")}</button>
      </div>
      <div className="h-[420px] space-y-2.5 overflow-y-auto bg-slate-50/70 p-4">
        {sim?.lines.map((l, i) => (
          <div key={i} className={cx("flex", l.who === "you" && "justify-end")}>
            <div className={cx("max-w-[85%] rounded-2xl px-3 py-2 text-sm", l.who === "you" ? "rounded-br-md bg-[var(--brand-primary)] text-white" : "rounded-bl-md bg-white text-slate-700 shadow-sm ring-1 ring-slate-200/70")}>
              {l.text && <p className="whitespace-pre-line">{l.text}</p>}
              {l.links?.map((k) => <span key={k.url} className="mt-1.5 block rounded-lg bg-teal-50 px-2 py-1 text-xs font-medium text-teal-700">↗ {k.label}</span>)}
              {l.note && <p className="mt-1.5 rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-500">{l.note}</p>}
            </div>
          </div>
        ))}
        {sim?.at && (
          <div className="flex flex-wrap justify-end gap-1.5 pt-1">
            {sim.options.map((o) => (
              <button key={o.id} type="button" onClick={() => choose(o.label, o.id)}
                className="rounded-full bg-white px-3 py-1 text-xs font-medium text-[var(--brand-primary)] ring-1 ring-[var(--brand-primary)] hover:bg-[var(--brand-primary)] hover:text-white">{nodes.find((x) => x.id === sim.at)?.type === "condition" ? t(o.id.endsWith("y") ? "service.flows.yes" : "service.flows.no") : o.label}</button>
            ))}
          </div>
        )}
        {sim && !sim.at && <p className="pt-2 text-center text-[11px] text-slate-400">{t("service.flows.sim.ended")}</p>}
        <div ref={end} />
      </div>
      <form className="flex gap-2 border-t border-slate-100 p-2" onSubmit={(e) => { e.preventDefault(); typed(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} disabled={!sim?.at} placeholder={sim?.asking ? t("service.flows.sim.asks") : t("service.flows.typeAnswer")}
          className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50" />
        <Button type="submit" disabled={!sim?.at}><Send className="size-4" /></Button>
      </form>
    </div>
  );
}
