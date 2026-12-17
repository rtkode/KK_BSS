import { useEffect, useState } from "react";
import { deliveryText } from "@kit/customer";
import { href, money, type Ctx, type StoreInfo } from "../lib/store";

type Order = {
  number: string; status: string; fulfilment: string | null; email: string; total: number | null;
  currency: string | null; plan_name: string | null; data: string | null; esim?: { added: boolean; iccid: string } | null;
};

/** After the payment page: reads ?order=&key= in the browser (the key never reaches the
 *  server's logs as part of a rendered page) and follows the order until it is settled. */
export function OrderPage({ ctx }: { ctx: Ctx; store: StoreInfo }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [state, setState] = useState<"loading" | "none" | "error" | "ok">("loading");
  const [cancelled, setCancelled] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get("order"), key = p.get("key");
    setCancelled(p.get("cancelled") === "1");
    if (!id || !key) { setState("none"); return; }
    let stop = false, timer = 0;
    const q = new URLSearchParams({ key, ...(ctx.preview ? { preview: ctx.preview } : {}) });
    const load = async () => {
      try {
        const r = await fetch(`${ctx.api}/orders/${encodeURIComponent(id)}?${q}`);
        if (!r.ok) throw new Error(String(r.status));
        const o: Order = await r.json();
        if (stop) return;
        setOrder(o);
        setState("ok");
        if (o.status === "pending" || (o.status === "paid" && o.fulfilment === "waiting")) timer = window.setTimeout(load, 2000);
      } catch {
        if (!stop) setState("error");
      }
    };
    void load();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [ctx.api, ctx.preview]);

  if (state === "loading") return <section className="wrap empty"><p className="muted">Loading your order…</p></section>;
  if (state !== "ok" || !order) {
    return (
      <section className="wrap empty">
        <h1>{state === "none" ? "No order to show" : "We couldn’t load your order"}</h1>
        <p><a className="btn" href={href(ctx)}>Back to the shop</a></p>
      </section>
    );
  }
  const paid = order.status === "paid";
  const words = paid ? deliveryText(order.fulfilment, order.email, order.esim) : null;
  return (
    <section className="wrap empty">
      <p className="muted">Order {order.number}</p>
      {paid && words && <><h1>{words.title}</h1><p>{words.body}</p></>}
      {order.status === "pending" && !cancelled && <><h1>Waiting for your payment…</h1><p className="muted">This page updates by itself.</p></>}
      {(order.status === "failed" || order.status === "expired" || cancelled) && !paid && <><h1>Payment not completed</h1><p className="muted">You haven’t been charged. You can try again.</p></>}
      {order.status === "refunded" && <><h1>Refunded</h1><p className="muted">This order was refunded.</p></>}
      <p className="muted">{order.plan_name} · {money(order.total, order.currency)}</p>
      <p><a className="btn" href={href(ctx)}>Back to the shop</a></p>
    </section>
  );
}
