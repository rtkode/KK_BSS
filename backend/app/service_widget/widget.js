/*!
 * KK BSS chat widget. Put a chatbot on any page:
 *
 *   <script src="https://<platform>/store-api/v1/chat/widget.js" data-bot="<key>" async></script>
 *
 * Optional, before the script: window.KKChatSettings = {
 *   language: "es",                       // else the bot's default / the browser's
 *   user: { email, signature, name },     // a signed-in customer, email signed by your server
 *   storeToken: "...",                    // or the shop's customer session
 *   open: true,                           // open on load
 * }
 * Then: KKChat.open(), KKChat.close(), KKChat.toggle(), KKChat.identify({...}),
 * KKChat.setLanguage("en"), KKChat.on("message" | "open" | "close", fn), KKChat.destroy().
 * The admin uses KKChat.preview(container, { key, preview, config }) for its live preview.
 * No cookies; everything runs in a Shadow DOM so the page's styles don't leak in or out.
 */
(function () {
  "use strict";
  if (window.KKChat && window.KKChat.__loaded) return;

  var SCRIPT = document.currentScript || document.querySelector("script[data-bot]");
  var ORIGIN = SCRIPT && SCRIPT.src ? new URL(SCRIPT.src, location.href).origin : location.origin;
  var API = ORIGIN + "/store-api/v1/chat/";

  var UI = {
    en: {
      send: "Send", close: "Close chat", minimize: "Minimise", menu: "Options", end: "End chat",
      transcript: "Download transcript", language: "Language", typing: "Typing…",
      online: "Online", away: "We'll reply by email", you: "You", rate: "How did we do?",
      rateThanks: "Thanks for your feedback!", comment: "Anything to add? (optional)",
      submit: "Send", skip: "Skip", buy: "Buy", data: "data", days: "days", left: "left",
      used: "used", ticket: "Your ticket", viewTicket: "View your ticket", helpful: "Helpful", notHelpful: "Not helpful", sources: "Sources",
      prechatTitle: "Before we start", name: "Your name", email: "Your email",
      start: "Start chat", leaveTitle: "Leave us a message", message: "Your question",
      leave: "Send message", sent: "Thanks! We'll get back to you by email.",
      mic: "Speak", newChat: "New chat", error: "Something went wrong. Please try again.",
      verified: "Verified", poweredBy: "Powered by", open: "Open chat", minutes: "min",
      sms: "SMS", countries: "countries", talk: "Talk to a person",
    },
    es: {
      send: "Enviar", close: "Cerrar chat", minimize: "Minimizar", menu: "Opciones",
      end: "Terminar chat", transcript: "Descargar conversación", language: "Idioma",
      typing: "Escribiendo…", online: "En línea", away: "Te responderemos por correo",
      you: "Tú", rate: "¿Qué tal te hemos atendido?", rateThanks: "¡Gracias por tu opinión!",
      comment: "¿Algo más? (opcional)", submit: "Enviar", skip: "Omitir", buy: "Comprar",
      data: "datos", days: "días", left: "restantes", used: "usados", ticket: "Tu ticket", viewTicket: "Ver tu ticket", helpful: "Útil",
      notHelpful: "No útil", sources: "Fuentes", prechatTitle: "Antes de empezar",
      name: "Tu nombre", email: "Tu correo", start: "Empezar", leaveTitle: "Déjanos un mensaje",
      message: "Tu pregunta", leave: "Enviar mensaje",
      sent: "¡Gracias! Te responderemos por correo.", mic: "Hablar", newChat: "Nuevo chat",
      error: "Algo ha fallado. Inténtalo de nuevo.", verified: "Verificado",
      poweredBy: "Con la tecnología de", open: "Abrir chat", minutes: "min", sms: "SMS",
      countries: "países", talk: "Hablar con una persona",
    },
  };

  var ICONS = {
    chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z"/>',
    bot: '<rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M8.5 12.5h.01M15.5 12.5h.01M9 16h6"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/>',
    sparkle: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z"/>',
    headset: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/><path d="M19 20c0 1-1.5 2-4 2h-2"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    min: '<path d="M6 12h12"/>',
    dots: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    up: '<path d="M7 11v9H4v-9zM7 11l4-8c1.5 0 2.5 1 2.5 2.5V9H19a2 2 0 0 1 2 2.3l-1.2 6.5A2.5 2.5 0 0 1 17.3 20H7"/>',
    down: '<path d="M17 13V4h3v9zM17 13l-4 8c-1.5 0-2.5-1-2.5-2.5V15H5a2 2 0 0 1-2-2.3l1.2-6.5A2.5 2.5 0 0 1 6.7 4H17"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  };
  function icon(name, size, fill) {
    return '<svg width="' + (size || 20) + '" height="' + (size || 20) + '" viewBox="0 0 24 24" fill="' +
      (fill ? "currentColor" : "none") + '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      ICONS[name] + "</svg>";
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function safeUrl(u) {
    try { var x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; }
  }
  /** A small, safe markdown: **bold**, *italic*, `code`, [links](https://..), bare links, lists. */
  function md(text) {
    var lines = esc(text).split(/\n/);
    var out = [], list = null;
    lines.forEach(function (raw) {
      var m = raw.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (m) {
        if (!list) { list = []; }
        list.push("<li>" + inline(m[1]) + "</li>");
        return;
      }
      if (list) { out.push("<ul>" + list.join("") + "</ul>"); list = null; }
      out.push(raw.trim() ? "<p>" + inline(raw) + "</p>" : "");
    });
    if (list) out.push("<ul>" + list.join("") + "</ul>");
    return out.join("");
  }
  function inline(s) {
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (_, t, u) {
      return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + "</a>";
    });
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, function (_, p, u) {
      return p + '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u.replace(/^https?:\/\//, "") + "</a>";
    });
    return s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, "$1<em>$2</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }
  function hexToRgb(h) {
    var m = /^#?([0-9a-f]{6})$/i.exec(h || "");
    if (!m) return [79, 70, 229];
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function shade(h, amt) {
    var c = hexToRgb(h).map(function (v) { return Math.max(0, Math.min(255, Math.round(v + amt * 255))); });
    return "rgb(" + c.join(",") + ")";
  }
  function store(key) {
    var k = "kkchat:" + key;
    return {
      get: function () { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch (e) { return {}; } },
      set: function (v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    };
  }
  function uid() {
    return "v_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  // ------------------------------------------------------------------ styles

  function css(cfg, inline) {
    var a = cfg.appearance, p = a.primary_color, on = a.text_on_primary;
    var r = a.radius, rgb = hexToRgb(p).join(",");
    var dark = a.theme === "dark";
    var side = a.position === "left" ? "left" : "right";
    var pos = inline ? "absolute" : "fixed";
    var font = a.font === "inherit" ? "inherit" : '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
    var bubbleR = a.bubble_style === "square" ? "6px" : "18px";
    var head = a.header_style === "gradient" ? "linear-gradient(135deg," + p + "," + shade(p, -0.12) + ")"
      : a.header_style === "solid" ? p : "var(--bg)";
    var headText = a.header_style === "minimal" ? "var(--text)" : on;
    return [
      ":host{all:initial}",
      ".kk{--p:" + p + ";--on:" + on + ";--prgb:" + rgb + ";--bg:" + (dark ? "#0f172a" : a.background) + ";--text:" + (dark ? "#e2e8f0" : "#0f172a") +
        ";--muted:" + (dark ? "#94a3b8" : "#64748b") + ";--line:" + (dark ? "#1e293b" : "#e2e8f0") + ";--bot:" + (dark ? "#1e293b" : a.bot_bubble) +
        ";--soft:" + (dark ? "#172033" : "#f8fafc") + ";font-family:" + font + ";font-size:14px;line-height:1.45;color:var(--text);-webkit-font-smoothing:antialiased}",
      a.theme === "auto" ? "@media (prefers-color-scheme:dark){.kk{--bg:#0f172a;--text:#e2e8f0;--muted:#94a3b8;--line:#1e293b;--bot:#1e293b;--soft:#172033}}" : "",
      ".kk *{box-sizing:border-box}",
      ".launch{position:" + pos + ";" + side + ":" + a.offset_x + "px;bottom:" + a.offset_y + "px;z-index:2147483000;display:flex;align-items:center;gap:8px;border:0;cursor:pointer;background:var(--p);color:var(--on);box-shadow:0 10px 30px -8px rgba(var(--prgb),.6),0 2px 6px rgba(0,0,0,.12);transition:transform .2s,box-shadow .2s;font:inherit;font-weight:600}",
      ".launch:hover{transform:translateY(-2px) scale(1.03)}",
      ".launch.circle{width:60px;height:60px;border-radius:50%;justify-content:center}",
      ".launch.pill{height:54px;padding:0 22px 0 18px;border-radius:27px}",
      ".launch .badge{position:absolute;top:-4px;" + (side === "left" ? "left" : "right") + ":-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#ef4444;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff}",
      ".launch svg{width:26px;height:26px}",
      "[hidden]{display:none!important}",
      ".nudge{position:" + pos + ";" + side + ":" + a.offset_x + "px;bottom:" + (a.offset_y + 72) + "px;z-index:2147483000;max-width:260px;background:var(--bg);color:var(--text);padding:12px 32px 12px 14px;border-radius:16px;box-shadow:0 12px 32px -8px rgba(15,23,42,.3);font-size:13.5px;cursor:pointer;animation:pop .3s ease-out}",
      ".nudge button{position:absolute;top:6px;right:6px;border:0;background:none;color:var(--muted);cursor:pointer;padding:2px}",
      ".panel{position:" + pos + ";" + side + ":" + a.offset_x + "px;bottom:" + (a.offset_y + 74) + "px;z-index:2147483001;width:" + a.width + "px;height:" + a.height + "px;max-height:calc(100% - " + (a.offset_y + 90) + "px);background:var(--bg);border-radius:" + r + "px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 24px 60px -12px rgba(15,23,42,.35),0 0 0 1px rgba(15,23,42,.06);transform-origin:bottom " + side + ";animation:open .25s cubic-bezier(.2,.9,.3,1.2)}",
      ".panel[hidden]{display:none}",
      "@keyframes open{from{opacity:0;transform:translateY(12px) scale(.96)}to{opacity:1;transform:none}}",
      "@keyframes pop{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}",
      ".head{background:" + head + ";color:" + headText + ";padding:16px 14px 16px 16px;display:flex;align-items:center;gap:12px;flex-shrink:0;" + (a.header_style === "minimal" ? "border-bottom:1px solid var(--line)" : "") + "}",
      ".ava{width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;position:relative}",
      ".ava img{width:100%;height:100%;object-fit:cover}",
      ".ava.logo{background:#fff}.ava.logo img{object-fit:contain;padding:5px}",
      ".dot{position:absolute;bottom:1px;right:1px;width:10px;height:10px;border-radius:50%;background:#22c55e;border:2px solid #fff}",
      ".dot.off{background:#94a3b8}",
      ".ht{flex:1;min-width:0}.ht b{display:block;font-size:15.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".ht span{display:block;font-size:12.5px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".hb{border:0;background:transparent;color:inherit;cursor:pointer;padding:7px;border-radius:10px;display:flex;opacity:.9}.hb:hover{background:rgba(255,255,255,.18);opacity:1}",
      ".menu{position:absolute;top:62px;right:12px;background:var(--bg);color:var(--text);border-radius:12px;box-shadow:0 12px 30px -6px rgba(15,23,42,.3),0 0 0 1px var(--line);padding:6px;z-index:5;min-width:200px;animation:pop .15s}",
      ".menu button{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;padding:9px 10px;border-radius:8px;cursor:pointer}.menu button:hover{background:var(--soft)}",
      ".menu .sel{color:var(--p);font-weight:600}",
      ".body{flex:1;overflow-y:auto;padding:16px 14px 8px;display:flex;flex-direction:column;gap:10px;scroll-behavior:smooth;background:var(--bg)}",
      ".row{display:flex;gap:8px;align-items:flex-end;max-width:100%;animation:pop .2s ease-out}",
      ".row.me{justify-content:flex-end}",
      ".mini{width:26px;height:26px;border-radius:50%;background:var(--p);color:var(--on);display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;font-size:11px;font-weight:700}",
      ".mini img{width:100%;height:100%;object-fit:cover}",
      ".col{display:flex;flex-direction:column;gap:6px;max-width:82%;min-width:0}",
      ".row.me .col{align-items:flex-end}",
      ".msg{padding:9px 13px;border-radius:" + bubbleR + ";background:var(--bot);color:var(--text);word-wrap:break-word;overflow-wrap:anywhere}",
      ".row.bot .msg{border-bottom-left-radius:6px}",
      ".row.me .msg{background:var(--p);color:var(--on);border-bottom-right-radius:6px}",
      ".row.agent .msg{background:var(--soft);border:1px solid var(--line);border-bottom-left-radius:6px}",
      ".msg p{margin:0 0 6px}.msg p:last-child{margin:0}.msg ul{margin:4px 0;padding-left:18px}.msg li{margin:2px 0}",
      ".msg a{color:inherit;text-decoration:underline;text-underline-offset:2px}",
      ".msg code{font-family:ui-monospace,monospace;font-size:12.5px;background:rgba(0,0,0,.06);padding:1px 4px;border-radius:4px}",
      ".who{font-size:11px;color:var(--muted);margin:0 4px}",
      ".sys{align-self:center;font-size:12px;color:var(--muted);background:var(--soft);padding:5px 12px;border-radius:999px;text-align:center;max-width:90%}",
      ".fb{display:flex;gap:2px}.fb button{border:0;background:none;color:var(--muted);cursor:pointer;padding:3px;border-radius:6px;display:flex}.fb button:hover,.fb button.on{color:var(--p);background:rgba(var(--prgb),.08)}",
      ".src{display:flex;flex-wrap:wrap;gap:6px}.src a,.src span{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--p);background:rgba(var(--prgb),.07);padding:3px 9px;border-radius:999px;text-decoration:none;max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".qr{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;padding:2px 0 4px}",
      ".qr button{border:1.5px solid rgba(var(--prgb),.45);color:var(--p);background:var(--bg);border-radius:999px;padding:6px 13px;font:inherit;font-size:13px;cursor:pointer;transition:all .15s}",
      ".qr button:hover{background:var(--p);color:var(--on);border-color:var(--p)}",
      ".cards{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 6px;scroll-snap-type:x mandatory;max-width:100%}",
      ".card{flex:0 0 200px;scroll-snap-align:start;border:1px solid var(--line);border-radius:14px;padding:12px;background:var(--bg);display:flex;flex-direction:column;gap:4px}",
      ".card .t{font-weight:650;font-size:13.5px}.card .s{font-size:12px;color:var(--muted)}",
      ".card .big{font-size:20px;font-weight:750;letter-spacing:-.01em}",
      ".card .chips{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}.card .chips span{font-size:11.5px;background:var(--soft);border-radius:6px;padding:2px 7px}",
      ".card a.buy{margin-top:auto;text-align:center;background:var(--p);color:var(--on);text-decoration:none;border-radius:10px;padding:7px;font-weight:600;font-size:13px}",
      ".card.tk{flex:1 1 auto;border-color:var(--p);background:var(--soft)}.card.tk .num{font-size:20px;font-weight:750;letter-spacing:.02em}",
      ".card.tk a.buy{align-self:flex-start;padding:7px 14px}",
      ".pill{display:inline-block;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--soft)}",
      ".pill.active,.pill.ready{background:#dcfce7;color:#166534}.pill.failed,.pill.suspended{background:#fee2e2;color:#991b1b}.pill.expired{background:#f1f5f9;color:#475569}",
      ".bar{height:6px;background:var(--soft);border-radius:3px;overflow:hidden;margin:4px 0}.bar i{display:block;height:100%;background:var(--p);border-radius:3px}",
      ".typing{display:flex;gap:4px;padding:12px 14px;background:var(--bot);border-radius:18px;border-bottom-left-radius:6px;width:fit-content}",
      ".typing i{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:b 1.2s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}",
      "@keyframes b{0%,60%,100%{transform:none;opacity:.5}30%{transform:translateY(-4px);opacity:1}}",
      ".foot{border-top:1px solid var(--line);padding:10px 10px 8px;background:var(--bg);flex-shrink:0}",
      ".inp{display:flex;align-items:flex-end;gap:6px;background:var(--soft);border:1px solid var(--line);border-radius:14px;padding:5px 5px 5px 12px;transition:border-color .15s,box-shadow .15s}",
      ".inp:focus-within{border-color:rgba(var(--prgb),.6);box-shadow:0 0 0 3px rgba(var(--prgb),.12)}",
      "textarea{flex:1;border:0;outline:0;background:transparent;resize:none;font:inherit;color:var(--text);max-height:120px;min-height:22px;padding:6px 0;line-height:1.4}",
      ".ib{border:0;width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;cursor:pointer;background:transparent;color:var(--muted);flex-shrink:0}",
      ".ib.send{background:var(--p);color:var(--on)}.ib.send:disabled{opacity:.4;cursor:default}.ib.rec{color:#ef4444;animation:b 1s infinite}",
      ".brand{text-align:center;font-size:11px;color:var(--muted);padding-top:6px}",
      ".sheet{padding:16px;display:flex;flex-direction:column;gap:10px;background:var(--soft);border-radius:14px;margin:4px 0;border:1px solid var(--line)}",
      ".sheet h4{margin:0;font-size:14px}",
      ".sheet input,.sheet textarea{width:100%;border:1px solid var(--line);background:var(--bg);color:var(--text);border-radius:10px;padding:9px 11px;font:inherit;outline:none}",
      ".sheet input:focus,.sheet textarea:focus{border-color:var(--p)}",
      ".btn{border:0;background:var(--p);color:var(--on);border-radius:10px;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer}.btn.ghost{background:transparent;color:var(--muted)}",
      ".stars{display:flex;gap:4px;justify-content:center}.stars button{border:0;background:none;cursor:pointer;color:#cbd5e1;padding:2px;transition:transform .1s}.stars button:hover{transform:scale(1.15)}.stars button.on{color:#f59e0b}",
      ".err{color:#b91c1c;font-size:12.5px}",
      "@media (max-width:480px){" + (a.mobile_fullscreen ? ".panel{" + (inline ? "" : "left:0;right:0;bottom:0;top:0;width:100%;height:100%;max-height:100%;border-radius:0") + "}" : ".panel{width:calc(100% - 24px);" + side + ":12px}") + "}",
    ].join("\n");
  }

  // ------------------------------------------------------------------ the widget

  function Widget(opts) {
    this.key = opts.key;
    this.preview = opts.preview || null;
    this.inline = !!opts.container;
    this.host = opts.container || document.body;
    this.settings = opts.settings || {};
    this.cfg = opts.config || null;
    this.listeners = {};
    this.mem = store(this.key + (this.preview ? ":preview" : ""));
    this.conv = null;
    this.seq = 0;
    this.open = false;
    this.busy = false;
    this.unread = 0;
    this.timer = null;
    this.rendered = {};
    this.init();
  }

  Widget.prototype.emit = function (ev, data) {
    (this.listeners[ev] || []).forEach(function (fn) { try { fn(data); } catch (e) { /* ignore */ } });
  };

  Widget.prototype.req = function (method, path, body) {
    var url = API + encodeURIComponent(this.key) + path;
    var init = { method: method, headers: {}, credentials: "omit" };
    if (body) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { var e = new Error(j.detail || r.status); e.status = r.status; throw e; });
      return r.json();
    });
  };

  Widget.prototype.init = function () {
    var self = this;
    var ready = this.cfg ? Promise.resolve(this.cfg) : this.req("GET", this.preview ? "?preview=" + encodeURIComponent(this.preview) : "");
    ready.then(function (cfg) {
      self.cfg = cfg;
      var saved = self.mem.get();
      var langs = cfg.languages || ["en"];
      var want = self.settings.language || saved.language || (navigator.language || "en").slice(0, 2);
      self.lang = langs.indexOf(want) >= 0 ? want : cfg.default_language || langs[0];
      self.build();
      if (saved.conversation_id && saved.token) {
        self.resume(saved);
      }
      if (self.settings.open || saved.open || cfg.appearance.open_on_load) self.show();
      else if (cfg.appearance.proactive_delay > 0 && !sessionStorageGet("kkchat-nudged:" + self.key)) {
        self.nudgeTimer = setTimeout(function () { self.nudge(); }, cfg.appearance.proactive_delay * 1000);
      }
    }).catch(function (e) {
      if (window.console) console.warn("[KKChat] not started:", e && e.message);
    });
  };

  function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } }

  Widget.prototype.t = function (k) { return (UI[this.lang] || UI.en)[k] || UI.en[k] || k; };
  Widget.prototype.texts = function () { var tx = this.cfg.texts || {}; return tx[this.lang] || tx[this.cfg.default_language] || tx[Object.keys(tx)[0]] || {}; };

  Widget.prototype.build = function () {
    var self = this, cfg = this.cfg, a = cfg.appearance;
    if (this.root) this.root.remove();
    this.root = document.createElement("div");
    this.root.setAttribute("data-kkchat", this.key);
    if (this.inline) { this.root.style.position = "absolute"; this.root.style.inset = "0"; this.root.style.pointerEvents = "none"; }
    this.host.appendChild(this.root);
    var shadow = this.root.attachShadow({ mode: "open" });
    this.shadow = shadow;
    var tx = this.texts();
    var avatar = a.avatar_url ? '<img src="' + esc(ORIGIN + a.avatar_url) + '" alt="">' : a.logo_url ? '<img src="' + esc(ORIGIN + a.logo_url) + '" alt="">' : icon(a.launcher_icon === "chat" ? "bot" : a.launcher_icon, 22);
    var online = cfg.features.online;
    shadow.innerHTML = "<style>" + css(cfg, this.inline) + "</style>" +
      '<div class="kk" style="pointer-events:auto">' +
      '<button class="launch ' + a.launcher_style + '" aria-label="' + esc(this.t("open")) + '">' + icon(a.launcher_icon, 26) +
      (a.launcher_style === "pill" ? "<span>" + esc(a.launcher_label || tx.title || "") + "</span>" : "") + '<span class="badge" hidden></span></button>' +
      '<div class="panel" role="dialog" aria-label="' + esc(tx.title || cfg.name) + '" hidden>' +
      '<div class="head"><div class="ava' + (!a.avatar_url && a.logo_url ? " logo" : "") + '">' + avatar + '<span class="dot' + (online ? "" : " off") + '"></span></div>' +
      '<div class="ht"><b>' + esc(tx.title || cfg.name) + "</b><span>" + esc(online ? tx.subtitle || this.t("online") : this.t("away")) + "</span></div>" +
      '<button class="hb" data-a="menu" aria-label="' + esc(this.t("menu")) + '">' + icon("dots", 20, true) + "</button>" +
      '<button class="hb" data-a="min" aria-label="' + esc(this.t("minimize")) + '">' + icon("min") + "</button></div>" +
      '<div class="body" aria-live="polite"></div>' +
      '<div class="foot"><div class="inp"><textarea rows="1" aria-label="' + esc(tx.placeholder) + '" placeholder="' + esc(tx.placeholder) + '"></textarea>' +
      ((window.SpeechRecognition || window.webkitSpeechRecognition) ? '<button class="ib" data-a="mic" aria-label="' + esc(this.t("mic")) + '">' + icon("mic", 19) + "</button>" : "") +
      '<button class="ib send" data-a="send" aria-label="' + esc(this.t("send")) + '" disabled>' + icon("send", 18) + "</button></div>" +
      (a.show_branding ? '<div class="brand">' + esc(this.t("poweredBy")) + " " + esc(cfg.brand) + "</div>" : "") +
      "</div></div></div>";
    this.$ = function (s) { return shadow.querySelector(s); };
    this.body = this.$(".body");
    this.input = this.$("textarea");
    this.panel = this.$(".panel");
    this.launcher = this.$(".launch");
    this.launcher.addEventListener("click", function () { self.toggle(); });
    shadow.addEventListener("click", function (e) {
      var b = e.target.closest("[data-a]");
      if (!b) return;
      var act = b.getAttribute("data-a");
      if (act === "min") self.hide();
      else if (act === "send") self.submit();
      else if (act === "menu") self.menu();
      else if (act === "mic") self.listen(b);
    });
    this.input.addEventListener("input", function () {
      self.$(".send").disabled = !self.input.value.trim();
      self.input.style.height = "auto";
      self.input.style.height = Math.min(120, self.input.scrollHeight) + "px";
    });
    this.input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); self.submit(); }
    });
    shadow.addEventListener("keydown", function (e) { if (e.key === "Escape" && self.open) self.hide(); });
    this.rendered = {};
    if (this.conv) this.renderAll();
    if (this.open) { this.panel.hidden = false; }
  };

  Widget.prototype.nudge = function () {
    var self = this, tx = this.texts();
    if (this.open || !tx.proactive) return;
    sessionStorageSet("kkchat-nudged:" + this.key, "1");
    var n = document.createElement("div");
    n.className = "nudge";
    n.innerHTML = esc(tx.proactive) + '<button aria-label="' + esc(this.t("close")) + '">' + icon("close", 14) + "</button>";
    n.addEventListener("click", function (e) { n.remove(); if (!e.target.closest("button")) self.show(); });
    this.$(".kk").appendChild(n);
    this.chime();
  };

  Widget.prototype.toggle = function () { this.open ? this.hide() : this.show(); };

  Widget.prototype.show = function () {
    var self = this;
    if (!this.cfg) return;
    var n = this.$(".nudge"); if (n) n.remove();
    clearTimeout(this.nudgeTimer);
    this.open = true;
    this.panel.hidden = false;
    this.unread = 0; this.badge();
    this.remember();
    this.emit("open");
    if (this.resuming) {
      // A returning visitor's chat is still loading: wait for it instead of starting another.
      this.resuming.then(function () { if (self.open && !self.conv) self.begin(); });
    } else if (!this.conv) {
      this.begin();
    } else {
      this.poll();
    }
    setTimeout(function () { self.input.focus(); self.scroll(); }, 50);
    this.schedule();
  };

  Widget.prototype.hide = function () {
    this.open = false;
    this.panel.hidden = true;
    var m = this.$(".menu"); if (m) m.remove();
    this.remember();
    this.emit("close");
    this.schedule();
  };

  Widget.prototype.remember = function () {
    var v = this.mem.get();
    v.open = this.open && !this.inline;
    v.language = this.lang;
    if (this.conv) { v.conversation_id = this.conv.id; v.token = this.conv.token; }
    v.visitor_id = v.visitor_id || uid();
    this.mem.set(v);
    return v;
  };

  Widget.prototype.identity = function () {
    var s = this.settings, out = {};
    if (s.storeToken) out.store_token = s.storeToken;
    if (s.user && s.user.email && s.user.signature) {
      out.user_email = s.user.email; out.user_signature = s.user.signature; out.user_name = s.user.name || null;
    }
    return out;
  };

  Widget.prototype.start = function (extra) {
    var self = this, v = this.remember();
    var body = Object.assign({ visitor_id: v.visitor_id, language: this.lang, page_url: location.href.slice(0, 1000), preview: this.preview }, this.identity(), extra || {});
    this.body.innerHTML = "";
    this.typing(true);
    this.starting = this.req("POST", "/conversations", body).then(function (st) {
      self.typing(false);
      self.conv = { id: st.id, token: st.token };
      self.remember();
      self.apply(st);
      self.starting = null;
    }).catch(function () { self.starting = null; self.typing(false); self.sys(self.t("error")); });
    return this.starting;
  };

  Widget.prototype.begin = function () {
    if (this.cfg.features.prechat !== "off" && !this.settings.user) this.prechat();
    else this.start({});
  };

  Widget.prototype.resume = function (saved) {
    var self = this;
    var body = Object.assign({ visitor_id: saved.visitor_id, conversation_id: saved.conversation_id, token: saved.token, preview: this.preview }, this.identity());
    this.resuming = this.req("POST", "/conversations", body).then(function (st) {
      self.resuming = null;
      if (st.id !== saved.conversation_id) { self.conv = { id: st.id, token: st.token }; self.remember(); }
      else self.conv = { id: st.id, token: saved.token };
      self.apply(st, true);
      self.schedule();
    }).catch(function () {
      self.resuming = null;
      var v = self.mem.get(); delete v.conversation_id; delete v.token; self.mem.set(v);
    });
    return this.resuming;
  };

  Widget.prototype.apply = function (st, quiet) {
    var self = this;
    this.status = st.status;
    this.verified = st.verified;
    if (st.language && st.language !== this.lang && (this.cfg.languages || []).indexOf(st.language) >= 0) {
      // The customer writes in another language: the widget follows, keeping the chat.
      this.lang = st.language; this.remember(); this.build(); this.panel.hidden = !this.open; this.renderAll();
    }
    var fresh = 0;
    (st.messages || []).forEach(function (m) {
      if (self.rendered[m.id]) return;
      self.messages = self.messages || [];
      self.messages.push(m);
      self.seq = Math.max(self.seq, m.seq);
      self.render(m);
      if (m.role === "agent" || m.role === "bot") fresh++;
      self.emit("message", m);
    });
    if (fresh && !this.open && !quiet) { this.unread += fresh; this.badge(); this.chime(); }
    else if (fresh && this.open && !quiet) { var last = st.messages[st.messages.length - 1]; if (last && last.role === "agent") this.chime(); }
    this.chips();
    this.scroll();
  };

  Widget.prototype.renderAll = function () {
    var self = this, list = this.messages || [];
    this.body.innerHTML = ""; this.rendered = {};
    list.forEach(function (m) { self.render(m); });
    this.chips(); this.scroll();
  };

  Widget.prototype.render = function (m) {
    var self = this, a = this.cfg.appearance;
    this.rendered[m.id] = true;
    if (m.role === "system") { this.sys(m.body); if (m.actions && m.actions.indexOf("rate") >= 0) this.rateSheet(); return; }
    var row = document.createElement("div");
    var me = m.role === "visitor";
    row.className = "row " + (me ? "me" : m.role);
    row.setAttribute("data-id", m.id);
    var mini = "";
    if (!me) {
      var img = a.avatar_url ? '<img src="' + esc(ORIGIN + a.avatar_url) + '" alt="">' : "";
      mini = '<div class="mini">' + (m.role === "agent" ? esc((m.author || "?").slice(0, 1).toUpperCase()) : img || icon("bot", 15)) + "</div>";
    }
    var html = '<div class="col">';
    if (m.role === "agent" && m.author) html += '<span class="who">' + esc(m.author) + "</span>";
    html += '<div class="msg">' + md(m.body) + "</div>";
    if (m.cards && m.cards.length) html += this.cards(m.cards);
    if (m.sources && m.sources.length && this.cfg.features.sources) {
      html += '<div class="src">' + m.sources.map(function (s) {
        var u = s.url && safeUrl(s.url);
        return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + icon("link", 12) + esc(s.title) + "</a>" : "<span>" + esc(s.title) + "</span>";
      }).join("") + "</div>";
    }
    if (m.role === "bot" && m.seq > 1) {
      html += '<div class="fb"><button data-fb="1" title="' + esc(this.t("helpful")) + '"' + (m.feedback === 1 ? ' class="on"' : "") + ">" + icon("up", 14) + '</button><button data-fb="-1" title="' + esc(this.t("notHelpful")) + '"' + (m.feedback === -1 ? ' class="on"' : "") + ">" + icon("down", 14) + "</button></div>";
    }
    html += "</div>";
    row.innerHTML = (me ? "" : mini) + html;
    row.querySelectorAll("[data-fb]").forEach(function (b) {
      b.addEventListener("click", function () {
        var v = parseInt(b.getAttribute("data-fb"), 10);
        row.querySelectorAll("[data-fb]").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        self.req("POST", "/conversations/" + self.conv.id + "/feedback", { token: self.conv.token, preview: self.preview, message_id: m.id, value: v }).catch(function () {});
      });
    });
    this.body.appendChild(row);
    if (m.actions && m.actions.indexOf("rate") >= 0 && this.cfg.features.csat) this.rateSheet();
    if (m.actions && m.actions.indexOf("email") >= 0) this.contactSheet();
  };

  Widget.prototype.cards = function (cards) {
    var t = this.t.bind(this);
    return '<div class="cards">' + cards.map(function (c) {
      if (c.type === "plan") {
        var u = c.url && safeUrl(c.url);
        var chips = ["<span>" + esc(c.data) + "</span>", "<span>" + esc(c.days) + " " + esc(t("days")) + "</span>"];
        if (c.voice) chips.push("<span>" + esc(c.voice) + " " + esc(t("minutes")) + "</span>");
        if (c.sms) chips.push("<span>" + esc(c.sms) + " " + esc(t("sms")) + "</span>");
        if (c.countries > 1) chips.push("<span>" + esc(c.countries) + " " + esc(t("countries")) + "</span>");
        var price = c.price != null ? Number(c.price).toLocaleString(undefined, { style: c.currency ? "currency" : "decimal", currency: c.currency || undefined }) : "";
        return '<div class="card"><div class="t">' + esc(c.title) + '</div><div class="s">' + esc(c.subtitle || "") + '</div><div class="chips">' + chips.join("") +
          '</div><div class="big">' + esc(price) + "</div>" + (u ? '<a class="buy" href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(t("buy")) + "</a>" : "") + "</div>";
      }
      if (c.type === "service") {
        var pct = c.data_mb ? Math.min(100, Math.round(100 * (c.data_used_mb || 0) / c.data_mb)) : null;
        var gb = function (mb) { return mb >= 1024 ? (mb / 1024).toFixed(mb % 1024 ? 1 : 0) + " GB" : Math.round(mb) + " MB"; };
        return '<div class="card"><div class="t">' + esc(c.title) + '</div><div><span class="pill ' + esc(c.status) + '">' + esc(c.status_text) + "</span></div>" +
          (pct != null ? '<div class="bar"><i style="width:' + pct + '%"></i></div><div class="s">' + esc(gb(c.data_used_mb || 0)) + " " + esc(t("used")) + " / " + esc(gb(c.data_mb)) + "</div>" : "") +
          (c.days_left != null ? '<div class="s">' + esc(c.days_left) + " " + esc(t("days")) + " " + esc(t("left")) + "</div>" : "") +
          (c.iccid ? '<div class="s">ICCID ' + esc(c.iccid) + "</div>" : "") + "</div>";
      }
      if (c.type === "ticket") {
        var tu = c.url && safeUrl(c.url);
        return '<div class="card tk"><div class="s">' + esc(t("ticket")) + '</div><div class="num">' + esc(c.number) + '</div><div class="s">' + esc(c.title || "") + "</div>" +
          (tu ? '<a class="buy" href="' + esc(tu) + '" target="_blank" rel="noopener">' + esc(t("viewTicket")) + "</a>" : "") + "</div>";
      }
      return "";
    }).join("") + "</div>";
  };

  Widget.prototype.chips = function () {
    var self = this;
    var old = this.body.querySelector(".qr"); if (old) old.remove();
    var list = this.messages || [];
    var last = list[list.length - 1];
    if (!last || last.role !== "bot" || this.status === "waiting" || this.status === "agent") return;
    var qr = (last.quick_replies || []).slice();
    if (!qr.length) return;
    var box = document.createElement("div");
    box.className = "qr";
    qr.forEach(function (q) {
      var b = document.createElement("button");
      b.textContent = q;
      b.addEventListener("click", function () { box.remove(); self.send(q); });
      box.appendChild(b);
    });
    this.body.appendChild(box);
  };

  Widget.prototype.sys = function (text) {
    var d = document.createElement("div");
    d.className = "sys"; d.textContent = text;
    this.body.appendChild(d); this.scroll();
  };

  Widget.prototype.typing = function (on) {
    var t = this.body && this.body.querySelector(".typing-row");
    if (on && !t) {
      var r = document.createElement("div");
      r.className = "row bot typing-row";
      r.innerHTML = '<div class="mini">' + icon("bot", 15) + '</div><div class="typing" aria-label="' + esc(this.t("typing")) + '"><i></i><i></i><i></i></div>';
      this.body.appendChild(r); this.scroll();
    } else if (!on && t) t.remove();
  };

  Widget.prototype.scroll = function () { var b = this.body; if (b) requestAnimationFrame(function () { b.scrollTop = b.scrollHeight; }); };

  Widget.prototype.badge = function () {
    var b = this.$(".badge");
    if (!b) return;
    b.hidden = !this.unread;
    b.textContent = this.unread > 9 ? "9+" : String(this.unread);
  };

  Widget.prototype.chime = function () {
    if (!this.cfg.appearance.sound || this.inline) return;
    try {
      var C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      var ctx = this._ac || (this._ac = new C()), o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.setValueAtTime(880, ctx.currentTime); o.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
      g.gain.setValueAtTime(0.0001, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.32);
    } catch (e) { /* no sound */ }
  };

  Widget.prototype.submit = function () {
    var v = this.input.value.trim();
    if (!v) return;
    this.input.value = ""; this.input.style.height = "auto"; this.$(".send").disabled = true;
    this.send(v);
  };

  Widget.prototype.send = function (text) {
    var self = this;
    if (this.busy) return;
    var go = function () {
      self.busy = true;
      var tmp = { id: "tmp" + Date.now(), seq: self.seq, role: "visitor", body: text };
      self.render(tmp);
      var old = self.body.querySelector(".qr"); if (old) old.remove();
      self.scroll();
      if (self.status !== "agent" && self.status !== "waiting") self.typing(true);
      return self.req("POST", "/conversations/" + self.conv.id + "/messages", { token: self.conv.token, preview: self.preview, text: text, after: self.seq })
        .then(function (st) {
          self.typing(false);
          var el = self.body.querySelector('[data-id="' + tmp.id + '"]');
          if (el) el.remove();
          self.messages = (self.messages || []).filter(function (x) { return x.id !== tmp.id; });
          self.apply(st, true);
          self.schedule();
        })
        .catch(function () { self.typing(false); self.sys(self.t("error")); })
        .then(function () { self.busy = false; });
    };
    if (this.resuming) this.resuming.then(function () { return self.conv ? null : self.starting || self.start({}); }).then(go);
    else if (!this.conv) (this.starting || this.start({})).then(go); else go();
  };

  Widget.prototype.poll = function () {
    var self = this;
    if (!this.conv) return;
    var q = "?token=" + encodeURIComponent(this.conv.token) + "&after=" + this.seq + (this.preview ? "&preview=" + encodeURIComponent(this.preview) : "");
    return this.req("GET", "/conversations/" + this.conv.id + q).then(function (st) { self.apply(st); }).catch(function (e) {
      if (e && e.status === 404) { self.conv = null; self.messages = []; var v = self.mem.get(); delete v.conversation_id; delete v.token; self.mem.set(v); }
    });
  };

  Widget.prototype.schedule = function () {
    var self = this;
    clearInterval(this.timer);
    if (!this.conv) return;
    var live = this.status === "waiting" || this.status === "agent";
    var every = this.open ? (live ? 3000 : 10000) : (live ? 6000 : 30000);
    this.timer = setInterval(function () { if (!document.hidden) self.poll(); }, every);
  };

  Widget.prototype.menu = function () {
    var self = this, old = this.$(".menu");
    if (old) { old.remove(); return; }
    var m = document.createElement("div");
    m.className = "menu";
    var langs = this.cfg.languages || [];
    var names = { en: "English", es: "Español" };
    var html = "";
    if (this.cfg.features.handoff && this.status !== "agent" && this.status !== "waiting") html += '<button data-m="human">' + esc(this.t("talk")) + "</button>";
    if (langs.length > 1) html += langs.map(function (l) { return '<button data-m="lang:' + l + '"' + (l === self.lang ? ' class="sel"' : "") + ">" + esc(self.t("language")) + ": " + esc(names[l] || l) + "</button>"; }).join("");
    html += '<button data-m="transcript">' + esc(this.t("transcript")) + "</button>";
    html += '<button data-m="new">' + esc(this.t("newChat")) + "</button>";
    html += '<button data-m="end">' + esc(this.t("end")) + "</button>";
    m.innerHTML = html;
    m.addEventListener("click", function (e) {
      var b = e.target.closest("[data-m]"); if (!b) return;
      var act = b.getAttribute("data-m"); m.remove();
      if (act === "human") self.human();
      else if (act.indexOf("lang:") === 0) self.setLanguage(act.slice(5));
      else if (act === "transcript") self.transcript();
      else if (act === "new") self.reset();
      else if (act === "end") self.end();
    });
    this.panel.appendChild(m);
  };

  Widget.prototype.human = function () {
    var self = this;
    if (!this.conv) return;
    this.typing(true);
    this.req("POST", "/conversations/" + this.conv.id + "/human", { token: this.conv.token, preview: this.preview, after: this.seq })
      .then(function (st) { self.typing(false); self.apply(st, true); self.schedule(); })
      .catch(function () { self.typing(false); });
  };

  Widget.prototype.end = function () {
    var self = this;
    if (!this.conv) return;
    this.req("POST", "/conversations/" + this.conv.id + "/close", { token: this.conv.token, preview: this.preview, after: this.seq })
      .then(function (st) { self.apply(st, true); if (self.cfg.features.csat && !st.rating) self.rateSheet(); });
  };

  Widget.prototype.reset = function () {
    var v = this.mem.get(); delete v.conversation_id; delete v.token; this.mem.set(v);
    this.conv = null; this.messages = []; this.seq = 0; this.rendered = {}; this.status = null;
    this.body.innerHTML = "";
    this.start({});
  };

  Widget.prototype.transcript = function () {
    var self = this, tx = this.texts();
    var lines = (this.messages || []).map(function (m) {
      var who = m.role === "visitor" ? self.t("you") : m.role === "agent" ? (m.author || "Agent") : m.role === "bot" ? (self.cfg.name) : "—";
      return "[" + new Date(m.at || Date.now()).toLocaleString() + "] " + who + ": " + m.body;
    });
    var blob = new Blob([(tx.title || this.cfg.name) + "\n\n" + lines.join("\n\n")], { type: "text/plain" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "chat-transcript.txt";
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };

  Widget.prototype.rateSheet = function () {
    var self = this;
    if (this.body.querySelector(".rate-sheet") || !this.cfg.features.csat || !this.conv) return;
    var s = document.createElement("div");
    s.className = "sheet rate-sheet";
    var score = 0;
    s.innerHTML = "<h4>" + esc(this.t("rate")) + '</h4><div class="stars">' + [1, 2, 3, 4, 5].map(function (i) { return '<button data-s="' + i + '" aria-label="' + i + '">' + icon("star", 28, true) + "</button>"; }).join("") +
      '</div><textarea rows="2" placeholder="' + esc(this.t("comment")) + '" hidden></textarea><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" data-r="skip">' + esc(this.t("skip")) + '</button><button class="btn" data-r="send" disabled>' + esc(this.t("submit")) + "</button></div>";
    s.addEventListener("click", function (e) {
      var st = e.target.closest("[data-s]");
      if (st) {
        score = +st.getAttribute("data-s");
        s.querySelectorAll("[data-s]").forEach(function (b) { b.classList.toggle("on", +b.getAttribute("data-s") <= score); });
        s.querySelector("textarea").hidden = false; s.querySelector('[data-r="send"]').disabled = false;
        return;
      }
      var r = e.target.closest("[data-r]"); if (!r) return;
      if (r.getAttribute("data-r") === "skip") { s.remove(); return; }
      self.req("POST", "/conversations/" + self.conv.id + "/rate", { token: self.conv.token, preview: self.preview, rating: score, comment: s.querySelector("textarea").value || null })
        .then(function () { s.innerHTML = "<h4>" + esc(self.t("rateThanks")) + "</h4>"; setTimeout(function () { s.remove(); }, 2500); });
    });
    this.body.appendChild(s); this.scroll();
  };

  Widget.prototype.contactSheet = function () {
    var self = this;
    if (this.body.querySelector(".contact-sheet") || !this.conv) return;
    var s = document.createElement("div");
    s.className = "sheet contact-sheet";
    s.innerHTML = "<h4>" + esc(this.t("leaveTitle")) + '</h4><input type="text" name="name" placeholder="' + esc(this.t("name")) + '"><input type="email" name="email" required placeholder="' + esc(this.t("email")) + '"><textarea rows="3" name="message" placeholder="' + esc(this.t("message")) + '"></textarea><div class="err" hidden></div><button class="btn">' + esc(this.t("leave")) + "</button>";
    s.querySelector(".btn").addEventListener("click", function () {
      var email = s.querySelector('[name="email"]').value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { var er = s.querySelector(".err"); er.hidden = false; er.textContent = self.t("email"); return; }
      self.req("POST", "/conversations/" + self.conv.id + "/contact", { token: self.conv.token, preview: self.preview, email: email, name: s.querySelector('[name="name"]').value || null, message: s.querySelector('[name="message"]').value || null, after: self.seq })
        .then(function (st) { s.innerHTML = "<h4>" + esc(self.t("sent")) + "</h4>"; self.apply(st, true); });
    });
    this.body.appendChild(s); this.scroll();
  };

  Widget.prototype.prechat = function () {
    var self = this, req = this.cfg.features.prechat === "required";
    this.body.innerHTML = "";
    var s = document.createElement("div");
    s.className = "sheet";
    s.innerHTML = "<h4>" + esc(this.t("prechatTitle")) + '</h4><input name="name" placeholder="' + esc(this.t("name")) + '"><input name="email" type="email" placeholder="' + esc(this.t("email")) + '"><div class="err" hidden></div><div style="display:flex;gap:8px;justify-content:flex-end">' +
      (req ? "" : '<button class="btn ghost" data-p="skip">' + esc(this.t("skip")) + "</button>") + '<button class="btn" data-p="go">' + esc(this.t("start")) + "</button></div>";
    s.addEventListener("click", function (e) {
      var b = e.target.closest("[data-p]"); if (!b) return;
      if (b.getAttribute("data-p") === "skip") { s.remove(); self.start({}); return; }
      var name = s.querySelector('[name="name"]').value.trim(), email = s.querySelector('[name="email"]').value.trim();
      if ((req && (!name || !email)) || (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) { var er = s.querySelector(".err"); er.hidden = false; er.textContent = self.t("email"); return; }
      s.remove(); self.start({ name: name || null, email: email || null });
    });
    this.body.appendChild(s);
  };

  Widget.prototype.listen = function (btn) {
    var self = this, R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) return;
    if (this.rec) { this.rec.stop(); return; }
    var rec = new R();
    rec.lang = this.lang === "es" ? "es-ES" : "en-US"; rec.interimResults = true;
    rec.onresult = function (e) { var t = ""; for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; self.input.value = t; self.input.dispatchEvent(new Event("input")); };
    rec.onend = function () { btn.classList.remove("rec"); self.rec = null; };
    btn.classList.add("rec"); this.rec = rec; rec.start();
  };

  Widget.prototype.setLanguage = function (l) {
    if ((this.cfg.languages || []).indexOf(l) < 0) return;
    this.lang = l; this.remember(); this.build(); this.panel.hidden = !this.open; this.renderAll();
  };

  Widget.prototype.identify = function (who) {
    var self = this;
    this.settings.user = who && who.email ? { email: who.email, signature: who.signature, name: who.name } : this.settings.user;
    if (who && who.storeToken) this.settings.storeToken = who.storeToken;
    if (!this.conv) return Promise.resolve();
    return this.req("POST", "/conversations/" + this.conv.id + "/identify", Object.assign({ token: this.conv.token, preview: this.preview, after: this.seq }, this.identity()))
      .then(function (st) { self.apply(st, true); });
  };

  Widget.prototype.update = function (cfg) {
    // The admin's live preview: new look and texts, same chat.
    this.cfg = cfg;
    var langs = cfg.languages || ["en"];
    if (langs.indexOf(this.lang) < 0) this.lang = cfg.default_language || langs[0];
    this.build();
    this.panel.hidden = !this.open;
    this.renderAll();
  };

  Widget.prototype.destroy = function () {
    clearInterval(this.timer); clearTimeout(this.nudgeTimer);
    if (this.root) this.root.remove();
  };

  // ------------------------------------------------------------------ public API

  var main = null, queue = [];
  var api = {
    __loaded: true,
    open: function () { main ? main.show() : queue.push(["show"]); },
    close: function () { main && main.hide(); },
    toggle: function () { main && main.toggle(); },
    identify: function (who) { return main ? main.identify(who) : (queue.push(["identify", who]), Promise.resolve()); },
    setLanguage: function (l) { main && main.setLanguage(l); },
    on: function (ev, fn) { if (main) (main.listeners[ev] = main.listeners[ev] || []).push(fn); else queue.push(["on", ev, fn]); },
    destroy: function () { main && main.destroy(); main = null; },
    /** For the admin: a live preview inside `container`. Returns the widget (update(cfg), destroy()). */
    preview: function (container, o) {
      return new Widget({ key: o.key, preview: o.preview, container: container, config: o.config, settings: { open: o.open !== false } });
    },
  };
  window.KKChat = api;

  var key = SCRIPT && SCRIPT.getAttribute("data-bot");
  // On a KK BSS shop page: where the shop keeps its signed-in customer's session, so the chat
  // knows them, also when they sign in later.
  var account = SCRIPT && SCRIPT.getAttribute("data-account");
  if (account) {
    var session = function () { try { return localStorage.getItem(account); } catch (e) { return null; } };
    var settings = window.KKChatSettings = window.KKChatSettings || {};
    if (session()) settings.storeToken = session();
    window.addEventListener("kk-account", function () {
      var token = session();
      if (token) api.identify({ storeToken: token });
    });
  }
  if (key) {
    var boot = function () {
      main = new Widget({ key: key, settings: window.KKChatSettings || {} });
      queue.forEach(function (q) {
        if (q[0] === "on") (main.listeners[q[1]] = main.listeners[q[1]] || []).push(q[2]);
        else if (q[0] === "show") setTimeout(function () { main.show(); }, 300);
        else if (q[0] === "identify") main.identify(q[1]);
      });
    };
    if (document.body) boot(); else document.addEventListener("DOMContentLoaded", boot);
  }
})();
