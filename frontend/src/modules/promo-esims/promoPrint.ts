/** The coupons a brand hands out, a QR code each, written into their own window (no app CSS). */

import QRCode from "qrcode";
import type { Schemas } from "@/api/client";
import { esc } from "@/modules/network/voucherPrint";
import { lastDay } from "./promoEsims";

type Tr = (key: string, vars?: Record<string, string | number>) => string;

export async function printCoupons(t: Tr, sheet: Schemas["PromoEsimCodes"], win: Window | null) {
  if (!win) return;
  const b = sheet.batch;
  const qrs = await Promise.all(sheet.codes.map((c) => QRCode.toDataURL(c.url, { margin: 1, width: 360, errorCorrectionLevel: "M" })));
  const color = /^#[0-9a-f]{3,8}$/i.test(sheet.color) ? sheet.color : "#2563EB";
  const logo = sheet.logo_url ? `<img class="logo" src="${esc(new URL(sheet.logo_url, location.origin).href)}" alt="">` : `<span class="name">${esc(sheet.partner_name)}</span>`;
  const facts = [b.data_label, t("promoEsims.days", { count: b.validity_days })].filter(Boolean).join(" · ");
  const cards = sheet.codes.map((c, i) => `<div class="card"><div class="band">${logo}<span class="tag">eSIM</span></div>
    <div class="row"><img class="qr" src="${qrs[i]}" alt=""><div><div class="gift">${esc(t("promoEsims.coupon.gift", { brand: b.brand_name }))}</div>
    <div class="plan">${esc(b.plan_name)}</div><div class="facts">${esc(facts)}</div>
    <div class="scan">${esc(t("promoEsims.coupon.scan"))}</div><div class="until">${esc(t("promoEsims.coupon.until", { date: lastDay(b.expires_at) }))}</div></div></div>
    <div class="iccid">ICCID ${esc(c.iccid)}</div></div>`).join("");
  const css = `
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; font: 9.5pt system-ui, -apple-system, "Segoe UI", sans-serif; color: #0f172a; }
    .bar { padding: 12px 16px; background: #f1f5f9; display: flex; gap: 12px; align-items: center; font-size: 13px; }
    .bar button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 0; background: ${color}; color: #fff; cursor: pointer; }
    .page { display: flex; flex-wrap: wrap; gap: 4mm; padding: 4mm; }
    .card { width: 85.6mm; height: 54mm; border: .3mm dashed #cbd5e1; border-radius: 3mm; overflow: hidden; break-inside: avoid; }
    .band { background: ${color}; color: #fff; display: flex; align-items: center; justify-content: space-between; padding: 2mm 3mm; height: 10mm; }
    .logo { max-height: 6mm; max-width: 40mm; filter: brightness(0) invert(1); } .name { font-weight: 700; }
    .tag { font-size: 7pt; font-weight: 700; letter-spacing: .08em; border: .3mm solid #fff; border-radius: 1mm; padding: .3mm 1.2mm; }
    .row { display: flex; gap: 3mm; padding: 2.5mm 3mm 1mm; } .qr { width: 32mm; height: 32mm; }
    .gift { color: ${color}; font-weight: 700; font-size: 9pt; } .plan { font-weight: 700; font-size: 10.5pt; line-height: 1.2; margin-top: .8mm; }
    .facts { color: #475569; margin-top: .6mm; } .scan { font-size: 7.5pt; color: #64748b; margin-top: 1.5mm; }
    .until { font-size: 7.5pt; font-weight: 600; margin-top: 1mm; } .iccid { padding: 0 3mm; font: 6.5pt ui-monospace, monospace; color: #64748b; }
    @media print { .bar { display: none; } .page { padding: 0; } }`;
  win.document.open();
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(`${b.number} ${b.brand_name}`)}</title><style>${css}</style></head>
    <body><div class="bar"><button onclick="window.print()">${esc(t("promoEsims.page.print"))}</button><span>${esc(t("promoEsims.coupon.count", { count: sheet.codes.length }))}</span></div>
    <div class="page">${cards}</div><script>window.onload = () => setTimeout(() => window.print(), 300);</script></body></html>`);
  win.document.close();
}
