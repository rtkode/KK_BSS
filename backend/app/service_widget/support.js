(function () {
  "use strict";
  var q = new URLSearchParams(location.search);
  var API = location.pathname.replace(/\/page\/?$/, "");
  var lang = (q.get("lang") || navigator.language || "en").slice(0, 2) === "es" ? "es" : "en";
  var T = {
    en: { title: "Contact support", ticket: "Your support request", about: "What is it about?", detail: "Tell us what happened", detailHint: "What were you doing, what did you see, since when?", email: "Email", name: "Your name", phone: "Phone (optional)", order: "Order number (optional)", where: "Country you're in now (optional)", subject: "In a few words", send: "Send", sending: "Sending…", made: "We've got your request", madeText: "We've emailed you a copy. Keep this link to follow it:", open: "Open my ticket", status: "Status", received: "Received", in_progress: "We're on it", waiting_you: "Waiting for your answer", solved: "Solved", closed: "Closed", you: "You", write: "Add a message", reply: "Send message", rate: "How did we do?", rateText: "Rate the help you got.", comment: "Anything to add? (optional)", rateSend: "Send rating", thanks: "Thanks for your rating!", solution: "How we solved it", notFound: "We couldn't find this ticket. Check the link in your email.", reopened: "Ticket reopened", solvedEv: "Marked as solved", closedEv: "Closed", ratedEv: "You rated it", required: "Please fill in your email and what happened." },
    es: { title: "Contactar con soporte", ticket: "Tu solicitud de soporte", about: "¿De qué se trata?", detail: "Cuéntanos qué pasó", detailHint: "¿Qué hacías, qué viste y desde cuándo?", email: "Correo", name: "Tu nombre", phone: "Teléfono (opcional)", order: "Número de pedido (opcional)", where: "País en el que estás (opcional)", subject: "En pocas palabras", send: "Enviar", sending: "Enviando…", made: "Hemos recibido tu solicitud", madeText: "Te hemos enviado una copia por correo. Guarda este enlace para seguirla:", open: "Abrir mi ticket", status: "Estado", received: "Recibido", in_progress: "Estamos en ello", waiting_you: "Esperando tu respuesta", solved: "Resuelto", closed: "Cerrado", you: "Tú", write: "Añadir un mensaje", reply: "Enviar mensaje", rate: "¿Qué tal lo hicimos?", rateText: "Valora la ayuda que recibiste.", comment: "¿Algo más? (opcional)", rateSend: "Enviar valoración", thanks: "¡Gracias por tu valoración!", solution: "Cómo lo resolvimos", notFound: "No encontramos este ticket. Revisa el enlace de tu correo.", reopened: "Ticket reabierto", solvedEv: "Marcado como resuelto", closedEv: "Cerrado", ratedEv: "Lo valoraste", required: "Escribe tu correo y qué pasó." }
  }[lang];
  var app = document.getElementById("app");
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function brand(d) {
    document.documentElement.style.setProperty("--p", d.primary_color || "#4f46e5");
    document.documentElement.style.setProperty("--on", d.text_on_primary || "#fff");
    document.getElementById("acc").textContent = d.account || "";
    document.title = (d.account ? d.account + " · " : "") + "Support";
  }
  function call(method, path, body) {
    return fetch(API + path, { method: method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw j; return j; }); });
  }
  function errText(e) { var d = e && e.detail; return Array.isArray(d) ? (d[0] && (d[0].msg || d[0])) : (d || "Error"); }
  function when(s) { try { return new Date(s).toLocaleString(lang); } catch (e) { return s; } }

  // ---------------------------------------------------------------- the form
  function showForm(key) {
    document.getElementById("title").textContent = T.title;
    call("GET", "/form/" + encodeURIComponent(key)).then(function (d) {
      brand(d);
      var picked = null, sub = null;
      app.innerHTML = '<div class="card"><label style="margin-top:0">' + esc(T.about) + '</label><div class="cats" id="cats"></div><div id="subs" style="margin-top:10px"></div>' +
        '<label for="d">' + esc(T.detail) + '</label><textarea id="d" placeholder="' + esc(T.detailHint) + '"></textarea>' +
        '<div class="row"><div><label for="e">' + esc(T.email) + '</label><input id="e" type="email" autocomplete="email"></div><div><label for="n">' + esc(T.name) + '</label><input id="n" autocomplete="name"></div></div>' +
        '<div class="row"><div><label for="o">' + esc(T.order) + '</label><input id="o"></div><div><label for="ph">' + esc(T.phone) + '</label><input id="ph" type="tel" autocomplete="tel"></div></div>' +
        '<button class="go" id="go">' + esc(T.send) + '</button><div class="err" id="err"></div></div>';
      var cats = document.getElementById("cats");
      d.categories.forEach(function (c) {
        var b = document.createElement("button");
        b.className = "cat"; b.type = "button";
        b.innerHTML = "<b>" + esc(c.name) + "</b><span>" + esc(c.description || "") + "</span>";
        b.onclick = function () {
          picked = c; sub = null;
          Array.prototype.forEach.call(cats.children, function (x) { x.classList.remove("on"); });
          b.classList.add("on");
          var subs = document.getElementById("subs");
          subs.innerHTML = "";
          if (c.subcategories.length) {
            var w = document.createElement("div"); w.className = "chips";
            c.subcategories.forEach(function (s) {
              var x = document.createElement("button"); x.type = "button"; x.className = "chip"; x.textContent = s;
              x.onclick = function () { sub = s; Array.prototype.forEach.call(w.children, function (y) { y.classList.remove("on"); }); x.classList.add("on"); };
              w.appendChild(x);
            });
            subs.appendChild(w);
          }
        };
        cats.appendChild(b);
      });
      document.getElementById("go").onclick = function () {
        var go = this, err = document.getElementById("err");
        var body = { email: document.getElementById("e").value.trim(), name: document.getElementById("n").value.trim() || null,
          phone: document.getElementById("ph").value.trim() || null, order_number: document.getElementById("o").value.trim() || null,
          description: document.getElementById("d").value.trim(), category_id: picked ? picked.id : null, subcategory: sub,
          subject: sub ? (picked.name + ": " + sub) : (picked ? picked.name : null), device: navigator.platform || null };
        if (!body.email || body.description.length < 5) { err.textContent = T.required; return; }
        go.disabled = true; go.textContent = T.sending; err.textContent = "";
        call("POST", "/form/" + encodeURIComponent(key) + "/tickets", body).then(function (r) {
          var link = location.pathname + "?t=" + encodeURIComponent(r.number) + "&k=" + encodeURIComponent(r.key) + "&lang=" + lang;
          app.innerHTML = '<div class="card done"><div class="muted">' + esc(T.made) + '</div><div class="num">' + esc(r.number) + '</div><p class="muted">' + esc(T.madeText) + '</p><a class="go" style="display:block;text-decoration:none;color:var(--on);background:var(--p);border-radius:12px;padding:12px;font-weight:650" href="' + esc(link) + '">' + esc(T.open) + "</a></div>";
        }).catch(function (e) { go.disabled = false; go.textContent = T.send; err.textContent = errText(e); });
      };
    }).catch(function () { app.innerHTML = '<div class="card">' + esc(T.notFound) + "</div>"; });
  }

  // ---------------------------------------------------------------- one ticket
  var num = q.get("t"), k = q.get("k") || "";
  function showTicket(d) {
    brand(d);
    document.getElementById("title").textContent = d.subject;
    var h = '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><div><div class="muted">' + esc(T.ticket) + '</div><b style="font-size:18px">' + esc(d.number) + "</b>" + (d.category ? ' <span class="muted">· ' + esc(d.category) + "</span>" : "") +
      '</div><span class="badge s-' + esc(d.status) + '">' + esc(T[d.status] || d.status) + "</span></div>";
    if (d.resolution) h += '<div style="margin-top:14px;padding:12px;border-radius:12px;background:#f0fdf4"><div class="muted">' + esc(T.solution) + "</div>" + esc(d.resolution) + "</div>";
    h += "</div>";
    if (d.can_rate) {
      h += '<div class="card" style="text-align:center"><b>' + esc(T.rate) + '</b><div class="muted">' + esc(T.rateText) + '</div><div class="stars" id="stars"></div><textarea id="rc" style="min-height:70px" placeholder="' + esc(T.comment) + '"></textarea><button class="go" id="rate" disabled>' + esc(T.rateSend) + "</button></div>";
    } else if (d.rating) {
      h += '<div class="card" style="text-align:center">' + "★★★★★".slice(0, d.rating) + '<span style="color:#cbd5e1">' + "★★★★★".slice(d.rating) + '</span><div class="muted">' + esc(T.thanks) + "</div></div>";
    }
    h += '<div class="card">';
    d.events.forEach(function (e) {
      if (e.kind === "created" || e.kind === "customer") h += '<div class="msg me"><div class="who">' + esc(T.you) + " · " + esc(when(e.at)) + "</div>" + esc(e.body) + "</div>";
      else if (e.kind === "reply") h += '<div class="msg them"><div class="who">' + esc(e.author || "") + " · " + esc(when(e.at)) + "</div>" + esc(e.body) + "</div>";
      else if (e.kind === "status") h += '<div class="sys">' + esc(e.data.to === "resolved" ? T.solvedEv : e.data.to === "closed" ? T.closedEv : T.reopened) + " · " + esc(when(e.at)) + "</div>";
      else if (e.kind === "rating") h += '<div class="sys">' + esc(T.ratedEv) + " " + "★".repeat(e.data.rating || 0) + "</div>";
    });
    if (d.can_write) h += '<label for="m">' + esc(T.write) + '</label><textarea id="m" style="min-height:90px"></textarea><button class="go" id="send">' + esc(T.reply) + '</button><div class="err" id="err"></div>';
    h += "</div>";
    app.innerHTML = h;
    if (d.can_rate) {
      var stars = document.getElementById("stars"), val = 0;
      for (var i = 1; i <= 5; i++) (function (n) {
        var b = document.createElement("button"); b.type = "button"; b.textContent = "★"; b.setAttribute("aria-label", n + "/5");
        b.onclick = function () { val = n; Array.prototype.forEach.call(stars.children, function (x, j) { x.classList.toggle("on", j < n); }); document.getElementById("rate").disabled = false; };
        stars.appendChild(b);
      })(i);
      document.getElementById("rate").onclick = function () {
        call("POST", "/tickets/" + encodeURIComponent(num) + "/rate?k=" + encodeURIComponent(k), { rating: val, comment: document.getElementById("rc").value.trim() || null }).then(showTicket);
      };
    }
    var send = document.getElementById("send");
    if (send) send.onclick = function () {
      var m = document.getElementById("m").value.trim();
      if (!m) return;
      send.disabled = true;
      call("POST", "/tickets/" + encodeURIComponent(num) + "/messages?k=" + encodeURIComponent(k), { body: m }).then(showTicket)
        .catch(function (e) { send.disabled = false; document.getElementById("err").textContent = errText(e); });
    };
  }
  if (num) {
    call("GET", "/tickets/" + encodeURIComponent(num) + "?k=" + encodeURIComponent(k)).then(showTicket)
      .catch(function () { document.getElementById("title").textContent = T.ticket; app.innerHTML = '<div class="card">' + esc(T.notFound) + "</div>"; });
  } else if (q.get("bot")) {
    showForm(q.get("bot"));
  } else {
    document.getElementById("title").textContent = T.title;
    app.innerHTML = '<div class="card">' + esc(T.notFound) + "</div>";
  }
})();
