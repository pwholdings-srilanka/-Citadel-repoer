// Dashboard: unsent summary from Zoho, today's sends, last 7 days, connections, recent activity.

(() => {
  const { icon, esc, money, ago, fmtTime, emptyBox, errBanner, api, busy, toast } = window.UI;
  const content = document.getElementById("content");
  const banners = document.getElementById("banners");

  // Greeting + date
  const now = new Date();
  const h = now.getHours();
  document.getElementById("greeting").textContent = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  document.getElementById("today").textContent = now.toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });

  const sk = (w = "60%", hgt = 12) => `<span class="sk" style="width:${w};height:${hgt}px"></span>`;

  function skeleton() {
    content.innerHTML = `
      <div class="card hero span2" style="background:var(--brand-100)">
        <div style="display:grid;gap:12px">${sk("30%")}${sk("55%", 40)}${sk("70%")}</div></div>
      <div class="card stat" style="display:grid;gap:12px">${sk("40%")}${sk("30%", 30)}${sk("90%", 8)}</div>
      <div class="card span2"><div class="card-b">${sk("100%", 150)}</div></div>
      <div class="card"><div class="card-b" style="display:grid;gap:14px">${sk("70%")}${sk("60%")}${sk("65%")}</div></div>`;
  }

  // ---- Hero (unsent invoices) ----
  function hero(d) {
    const z = d.zoho;
    if (z.state === "not_configured" || z.state === "disconnected") {
      return `<div class="card span2 card-b" style="display:grid;align-content:center">${errBanner(
        "Zoho Books is not connected",
        "Connect Zoho Books to load the invoices that still need to be sent.",
        `<a class="btn primary sm" href="/settings">Connect Zoho Books</a>`
      )}</div>`;
    }
    if (z.state === "expired" || d.unsentError) {
      return `<div class="card span2 card-b" style="display:grid;align-content:center">${errBanner(
        z.state === "expired" ? "Zoho Books sign-in has expired" : "Couldn’t reach Zoho Books",
        z.state === "expired" ? "Reconnect Zoho Books to load unsent invoices." : d.unsentError,
        z.state === "expired"
          ? `<a class="btn primary sm" href="/settings">Reconnect</a>`
          : `<button class="btn ghost sm" data-act="sync">Try again</button>`
      )}</div>`;
    }
    const u = d.unsent;
    if (!u.count) {
      return `<div class="card hero span2">
        <div><small>Unsent invoices</small><div class="big">All caught up</div></div>
        <div class="row"><small>Every open Zoho invoice has been sent on WhatsApp. Last checked ${esc(ago(u.syncedAt))}.</small></div>
        <div class="actions"><button class="btn cream" data-act="sync">${icon("refresh")}Check Zoho again</button></div>
      </div>`;
    }
    return `<div class="card hero span2">
      <div><small>Waiting to be sent</small><div class="big">${u.count} invoice${u.count === 1 ? "" : "s"}</div></div>
      <div class="row">
        <div><small>Total due</small><span class="amt">${esc(money(u.total, u.currency || "LKR"))}</span></div>
        <div><small>Overdue</small><span class="amt">${u.overdue}</span></div>
        <div><small>Missing phone</small><span class="amt">${u.missingPhone}</span></div>
      </div>
      <div class="actions">
        <a class="btn cream" href="/unsent">${icon("wa", "fill")}Review and send</a>
        <button class="btn on-brown" data-act="sync">${icon("refresh")}Sync from Zoho</button>
      </div>
    </div>`;
  }

  // ---- Sent today ----
  function sentToday(d) {
    const t = d.stats.today;
    const total = t.delivered + t.sent + t.failed;
    const pct = (n) => (total ? (n / total) * 100 : 0);
    return `<div class="card stat">
      <div class="l">Sent today</div>
      <div class="v">${t.delivered + t.sent}</div>
      <div class="split">${
        total
          ? `<b style="width:${pct(t.delivered)}%;background:var(--ok)"></b><b style="width:${pct(t.sent)}%;background:#9fd3b4"></b><b style="width:${pct(t.failed)}%;background:var(--err)"></b>`
          : ""
      }</div>
      <div class="legend">
        <span><i style="background:var(--ok)"></i>${t.delivered} delivered</span>
        <span><i style="background:#9fd3b4"></i>${t.sent} sent</span>
        <span><i style="background:var(--err)"></i>${t.failed} failed</span>
      </div>
      ${t.failed ? `<a href="/sent?status=failed" class="btn ghost sm" style="margin-top:14px">Review ${t.failed} failed</a>` : ""}
    </div>`;
  }

  // ---- Last 7 days chart ----
  function chart(d) {
    const days = d.stats.days;
    const max = Math.max(1, ...days.map((x) => x.count));
    const total = days.reduce((s, x) => s + x.count, 0);
    const label = (ymd, i) =>
      i === days.length - 1 ? "Today" : new Date(`${ymd}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short" });
    return `<div class="card span2">
      <div class="card-h"><h2>Invoices sent, last 7 days</h2><span class="muted nowrap" style="font-size:13px">${total} sent</span></div>
      <div class="card-b">
        <div class="bars">${days
          .map(
            (x, i) => `<div class="bar ${i === days.length - 1 ? "today" : ""}">
              <b style="height:${x.count ? Math.max((x.count / max) * 100, 4) : 1}%"><span>${x.count}</span></b>
              <em>${label(x.day, i)}</em></div>`
          )
          .join("")}</div>
      </div>
    </div>`;
  }

  // ---- Connections ----
  function connections(d) {
    const z = d.zoho;
    const w = d.whatsapp;
    const zPill = {
      connected: '<span class="pill ok"><i></i>Connected</span>',
      expired: '<span class="pill err"><i></i>Expired</span>',
    }[z.state] || '<span class="pill err"><i></i>Off</span>';
    const wPill = {
      connected: '<span class="pill ok"><i></i>Connected</span>',
      connecting: '<span class="pill warn"><i></i>Connecting</span>',
    }[w.status] || '<span class="pill err"><i></i>Off</span>';
    const zText = z.state === "connected" ? `${esc(z.orgName || "")}${d.unsent ? ` · synced ${esc(ago(d.unsent.syncedAt))}` : ""}` : "Not connected";
    const wText = w.status === "connected" ? `${esc(w.number || "")}${w.linkedAt ? ` · since ${esc(new Date(w.linkedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}` : ""}` : w.status === "connecting" ? "Reconnecting…" : "Scan a QR code to link";
    return `<div class="card">
      <div class="card-h"><h2>Connections</h2><a href="/settings" class="btn ghost sm">Manage</a></div>
      <div class="card-b">
        <div class="conn"><div class="logo z">${icon("book")}</div><div class="t"><b>Zoho Books</b><small>${zText}</small></div>${zPill}</div>
        <div class="conn"><div class="logo w">${icon("wa", "fill")}</div><div class="t"><b>WhatsApp</b><small>${wText}</small></div>${wPill}</div>
      </div>
    </div>`;
  }

  // ---- Recent activity (from real send history) ----
  function activity(d) {
    const items = [];
    for (const j of d.jobs) {
      const when = new Date(j.created_at);
      const time = when.toDateString() === new Date().toDateString() ? fmtTime(when) : when.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      const test = j.test_mode ? " (test mode)" : "";
      if (j.ok) items.push({ kind: "ok", ic: "checks", html: `<b>${j.ok} invoice${j.ok === 1 ? "" : "s"} sent</b> from the ${esc(fmtTime(when))} batch${test}`, time });
      if (j.failed) items.push({ kind: "err", ic: "x", html: `<b>${j.failed} failed</b> in the ${esc(fmtTime(when))} batch${test}`, time });
    }
    const body = items.length
      ? `<ul class="feed">${items
          .slice(0, 6)
          .map((i) => `<li><span class="dot ${i.kind}">${icon(i.ic)}</span><span>${i.html}</span><time>${esc(i.time)}</time></li>`)
          .join("")}</ul>`
      : emptyBox("clock", "No activity yet", "Sent invoices and failures will be listed here.");
    return `<div class="card span3">
      <div class="card-h"><h2>Recent activity</h2><a href="/sent" class="btn ghost sm">View sent</a></div>
      ${body}
    </div>`;
  }

  function render(d) {
    banners.innerHTML =
      d.whatsapp.status !== "connected"
        ? errBanner(
            d.whatsapp.status === "connecting" ? "WhatsApp is reconnecting" : "WhatsApp is not connected",
            d.whatsapp.status === "connecting" ? "Invoices can be sent once the connection is back." : "Invoices can’t be sent until the office WhatsApp is linked.",
            `<a class="btn primary sm" href="/settings">${d.whatsapp.status === "connecting" ? "View status" : "Connect WhatsApp"}</a>`
          )
        : "";
    content.innerHTML = hero(d) + sentToday(d) + chart(d) + connections(d) + activity(d);
    const nav = document.querySelector("app-navbar");
    if (d.unsent) nav?.setAttribute("unsent", d.unsent.count || "");
  }

  async function load(refresh = false) {
    const { ok, data } = await api(`/api/dashboard${refresh ? "?refresh=1" : ""}`);
    if (!ok) {
      content.innerHTML = `<div class="span3">${errBanner("Couldn’t load the dashboard", "The portal server didn’t respond. Try again in a moment.")}</div>`;
      return;
    }
    render(data);
    return data;
  }

  content.addEventListener("click", async (e) => {
    const b = e.target.closest('[data-act="sync"]');
    if (!b) return;
    const d = await busy(b, "Syncing…", () => load(true));
    if (d?.unsent) toast(`Synced with Zoho Books: ${d.unsent.count} unsent invoice${d.unsent.count === 1 ? "" : "s"}`);
  });

  skeleton();
  load();
})();
