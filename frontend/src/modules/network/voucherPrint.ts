/** The printed page of vouchers, written into its own window (no app CSS in the way). */

import QRCode from "qrcode";
import type { Schemas } from "@/api/client";

export type Sheet = Schemas["VoucherSheet"];
type Tr = (key: string, vars?: Record<string, string | number>) => string;

const money = (v: string | number, currency?: string | null) =>
  `${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;

export const esc = (s: string | null | undefined) => (s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function openPrint(t: Tr, sheet: Sheet, showPrice: boolean, win: Window | null) {
  if (!win) return;
  const qrs = await Promise.all(sheet.vouchers.map((v) => QRCode.toDataURL(v.activation_code, { margin: 1, width: 360, errorCorrectionLevel: "M" })));
  const b = sheet.brand;
  const logo = b.logo_url ? `<img class="logo" src="${esc(new URL(b.logo_url, location.origin).href)}" alt="">` : `<span class="name">${esc(b.name)}</span>`;
  const facts = (v: Sheet["vouchers"][number]) => [
    v.data, v.validity_days ? t("vouchers.days", { n: v.validity_days }) : "",
    v.service === "full" ? t("vouchers.callsTexts", { min: v.voice_minutes ?? 0, sms: v.sms_count ?? 0 }) : "",
  ].filter(Boolean).join(" · ");
  const price = (v: Sheet["vouchers"][number]) => (showPrice && v.price ? `<div class="price">${esc(money(v.price, v.currency))}</div>` : "");
  const steps = [t("vouchers.step1"), t("vouchers.step2"), t("vouchers.step3"), t("vouchers.step4")];
  const body = sheet.vouchers.map((v, i) => {
    const manual = `<div class="manual"><b>SM-DP+</b> ${esc(v.smdp_address)}<br><b>${esc(t("vouchers.code"))}</b> ${esc(v.matching_id)}</div>`;
    if (sheet.template === "label") {
      return `<div class="v label"><img class="qr" src="${qrs[i]}" alt=""><div><div class="plan">${esc(v.plan_name)}</div><div class="iccid">${esc(v.iccid)}</div></div></div>`;
    }
    if (sheet.template === "sheet") {
      return `<div class="v sheet"><div class="band">${logo}<span class="tag">eSIM</span></div>
        <div class="row"><img class="qr" src="${qrs[i]}" alt=""><div><div class="plan">${esc(v.plan_name)}</div><div class="facts">${esc(facts(v))}</div>${price(v)}
        <ol>${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>${manual}</div></div>
        <div class="foot"><span>ICCID ${esc(v.iccid)}</span><span>${esc(b.support_email ? t("vouchers.help", { email: b.support_email }) : sheet.reseller_name)}</span></div></div>`;
    }
    return `<div class="v card"><div class="band">${logo}<span class="tag">eSIM</span></div>
      <div class="row"><img class="qr" src="${qrs[i]}" alt=""><div><div class="plan">${esc(v.plan_name)}</div><div class="facts">${esc(facts(v))}</div>${price(v)}
      <div class="scan">${esc(t("vouchers.scan"))}</div></div></div><div class="iccid">ICCID ${esc(v.iccid)}</div></div>`;
  }).join("");
  const css = `
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; } body { margin: 0; font: 10pt system-ui, -apple-system, "Segoe UI", sans-serif; color: #0f172a; }
    .bar { padding: 12px 16px; background: #f1f5f9; display: flex; gap: 12px; align-items: center; font-size: 13px; }
    .bar button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 0; background: ${b.color}; color: #fff; cursor: pointer; }
    .page { display: flex; flex-wrap: wrap; gap: 4mm; padding: 4mm; }
    .v { break-inside: avoid; border: 0.3mm dashed #cbd5e1; overflow: hidden; }
    .band { background: ${b.color}; color: #fff; display: flex; align-items: center; justify-content: space-between; padding: 2mm 3mm; }
    .logo { max-height: 7mm; max-width: 40mm; filter: brightness(0) invert(1); } .name { font-weight: 700; }
    .tag { font-size: 7pt; font-weight: 700; letter-spacing: .08em; border: .3mm solid #fff; border-radius: 1mm; padding: .3mm 1.2mm; }
    .row { display: flex; gap: 3mm; padding: 2.5mm 3mm; align-items: flex-start; }
    .plan { font-weight: 700; font-size: 10.5pt; line-height: 1.2; } .facts { color: #475569; margin-top: 1mm; }
    .price { font-weight: 700; font-size: 12pt; margin-top: 1.5mm; color: ${b.color}; } .scan { color: #64748b; font-size: 7.5pt; margin-top: 2mm; }
    .iccid { font: 7pt ui-monospace, monospace; color: #64748b; } .card .iccid { padding: 0 3mm 2mm; }
    .card { width: 85.6mm; height: 54mm; border-radius: 3mm; } .card .qr { width: 27mm; height: 27mm; }
    .sheet { width: 100%; height: 133mm; border-radius: 3mm; display: flex; flex-direction: column; }
    .sheet .band { padding: 4mm 6mm; } .sheet .logo { max-height: 10mm; } .sheet .row { padding: 6mm; gap: 7mm; flex: 1; }
    .sheet .qr { width: 60mm; height: 60mm; } .sheet .plan { font-size: 15pt; } .sheet .facts { font-size: 11pt; }
    .sheet ol { margin: 4mm 0 0; padding-left: 5mm; line-height: 1.5; } .manual { margin-top: 3mm; font-size: 8pt; color: #475569; word-break: break-all; }
    .sheet .foot { display: flex; justify-content: space-between; padding: 2mm 6mm 4mm; font-size: 8pt; color: #64748b; }
    .label { width: 62mm; height: 29mm; display: flex; gap: 2mm; align-items: center; padding: 1.5mm; border-radius: 1.5mm; }
    .label .qr { width: 26mm; height: 26mm; } .label .plan { font-size: 8.5pt; }
    @media print { .bar { display: none; } .page { padding: 0; } }`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(t("vouchers.docTitle", { name: sheet.reseller_name }))}</title><style>${css}</style></head>
    <body><div class="bar"><button onclick="window.print()">${esc(t("vouchers.print"))}</button><span>${esc(t("vouchers.printed", { n: sheet.vouchers.length }))}</span></div>
    <div class="page">${body}</div><script>window.onload = () => setTimeout(() => window.print(), 300);</script></body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}
