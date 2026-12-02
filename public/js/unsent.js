// Unsent invoices: live from Zoho Books, with search, filters, selection and sending.

(() => {
  const { icon, esc, money, fmtDay, ago, emptyBox, errBanner, warnBanner, api, busy, toast } = window.UI;
  const content = document.getElementById("content");
  const banners = document.getElementById("banners");
  const synced = document.getElementById("synced");
  const syncBtn = document.getElementById("sync-btn");
  const selbar = document.getElementById("selbar");

  const S = {
    data: null, // { syncedAt, currency, invoices }
    waStatus: "disconnected",
    sendCfg: null, // { testMode, testPhone, ... }
    q: "",
    f: new URLSearchParams(location.search).get("filter") || "all",
    sel: new Set(),
  };
  syncBtn.innerHTML = `${icon("refresh")}Sync from Zoho`;

  const FILTERS = [
    ["all", "All"],
    ["ready", "Ready to send"],
    ["over", "Overdue"],
    ["paid", "Paid"],
    ["miss", "Missing phone"],
  ];
  const sendable = (i) => Boolean(i.phone);
  const bulkRows = (rows) => {
    if (S.f === "miss") return rows;
    const ready = rows.filter(sendable);
    return ready.length ? ready : rows;
  };

  function counts() {
    const list = S.data.invoices;
    return {
      all: list.length,
      ready: list.filter(sendable).length,
      over: list.filter((i) => i.overdue).length,
      paid: list.filter((i) => i.paid).length,
      miss: list.filter((i) => !i.phone).length,
    };
  }

  function visible() {
    const q = S.q.trim().toLowerCase();
    return S.data.invoices.filter((i) => {
      if (S.f === "ready" && !sendable(i)) return false;
      if (S.f === "over" && !i.overdue) return false;
      if (S.f === "paid" && !i.paid) return false;
      if (S.f === "miss" && i.phone) return false;
      if (!q) return true;
      return [i.number, i.name, i.phone].join(" ").toLowerCase().includes(q);
    });
  }

  // ---- Skeleton / page shell ----
  function skeletonRows(n = 7) {
    const w = [60, 80, 50, 70, 55, 65, 40];
    return Array.from({ length: n }, () => `<tr>${w.map((x) => `<td><span class="sk" style="width:${x}%"></span></td>`).join("")}</tr>`).join("");
  }

  function shell() {
    content.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="search">${icon("search")}<input id="q" type="search" placeholder="Search resident, invoice or phone" autocomplete="off"></div>
          <button class="chip m-only" id="selall-chip" type="button" aria-pressed="false">Select all ready</button>
          <div class="chips" id="chips"></div>
        </div>
        <div class="tbl-wrap">
          <table class="stack has-cb">
            <thead><tr>
              <th class="cb"><input type="checkbox" id="all" aria-label="Select all sendable invoices"></th>
              <th>Invoice</th><th>Resident</th><th>WhatsApp number</th><th class="num">Amount due</th><th>Due date</th><th></th>
            </tr></thead>
            <tbody id="rows">${skeletonRows()}</tbody>
          </table>
        </div>
        <div class="tfoot"><span id="foot">Loading invoices from Zoho Books…</span><span>You can add or edit WhatsApp numbers in the send window</span></div>
      </div>`;
    const q = document.getElementById("q");
    q.value = S.q;
    q.addEventListener("input", () => {
      S.q = q.value;
      drawRows();
    });
  }

  function phoneCell(i) {
    if (!i.phone) {
      const why = i.phoneProblem === "invalid" ? "Invalid number in Zoho" : "No mobile number in Zoho";
      return `<span class="pill warn" title="${why}">${icon("alert")}No phone</span>`;
    }
    const landline = i.phoneProblem === "landline"
      ? ` <span class="pill warn" title="This looks like a landline, which may not have WhatsApp">Landline?</span>`
      : "";
    return `<span class="phone">${esc(i.phone)}</span>${landline}`;
  }

  function drawRows() {
    const rows = visible();
    const c = counts();

    document.getElementById("chips").innerHTML = FILTERS.map(
      ([k, t]) => `<button class="chip" type="button" data-f="${k}" aria-pressed="${S.f === k}">${t}<span class="n">${c[k]}</span></button>`
    ).join("");

    const selectable = bulkRows(rows);
    const allOn = selectable.length > 0 && selectable.every((i) => S.sel.has(i.id));
    const all = document.getElementById("all");
    all.checked = allOn;
    all.disabled = !selectable.length;
    const chip = document.getElementById("selall-chip");
    chip.setAttribute("aria-pressed", String(allOn));
    chip.textContent = allOn ? "Clear selection" : "Select all ready";

    document.getElementById("rows").innerHTML = rows.length
      ? rows
          .map((i) => {
            const on = S.sel.has(i.id);
            const tag = i.paid ? `<small>Paid</small>` : i.partiallyPaid ? `<small>Part paid</small>` : i.status === "draft" ? `<small>Draft</small>` : "";
            return `<tr class="${on ? "sel" : ""} ${i.phone ? "" : "nophone"}">
              <td class="cb"><input type="checkbox" data-id="${esc(i.id)}" aria-label="Select ${esc(i.number)}" ${on ? "checked" : ""}></td>
              <td class="inv">${esc(i.number)}${tag}</td>
              <td data-m="full"><b style="font-weight:500">${esc(i.name)}</b></td>
              <td>${phoneCell(i)}</td>
              <td class="num"><b>${esc(money(i.amount, i.currency))}</b></td>
              <td class="nowrap ${i.overdue ? "overdue" : ""}">${esc(fmtDay(i.dueDate))}${i.overdue ? " · overdue" : ""}</td>
              <td data-m="hide"><a class="icon-btn" href="/api/invoices/${esc(i.id)}/pdf" target="_blank" rel="noopener" title="Preview PDF" aria-label="Preview PDF of ${esc(i.number)}">${icon("eye")}</a></td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="7">${emptyBox("search", "No matches", "Try a different name, invoice number or phone number.")}</td></tr>`;

    document.getElementById("foot").textContent = `Showing ${rows.length} of ${S.data.invoices.length}`;
    drawSelbar();
  }

  function drawSelbar() {
    const chosen = S.data ? S.data.invoices.filter((i) => S.sel.has(i.id)) : [];
    const n = chosen.length;
    const total = chosen.reduce((s, i) => s + i.amount, 0);
    selbar.classList.toggle("show", n > 0);
    document.body.classList.toggle("has-sel", n > 0);
    if (!n) return;
    const waOff = S.waStatus !== "connected";
    const test = S.sendCfg?.testMode;
    selbar.innerHTML = `
      <div><b>${n} selected${test ? " · test" : ""}</b><small class="nowrap">${esc(money(total, S.data.currency || "LKR"))}</small></div>
      <button class="btn ghost sm clr" type="button" data-act="clear">Clear</button>
      <button class="btn wa" type="button" data-act="send" ${waOff ? 'disabled title="Connect WhatsApp first"' : ""}>${icon("wa", "fill")}Send ${n} on WhatsApp</button>`;
  }

  function drawBanners() {
    const c = counts();
    let html = "";
    if (S.sendCfg?.testMode) {
      html += `<div class="testmode">${icon("alert")}<div><b>Test mode is on.</b> ${
        S.sendCfg.testPhone
          ? `Sent messages go to your test number ${esc(S.sendCfg.testPhone)}, not to residents.`
          : "Add your number as TEST_PHONE in the .env file and restart the portal to send test messages."
      } Switch SEND_MODE to live in .env when you’re ready.</div></div>`;
    }
    if (S.waStatus !== "connected") {
      html += errBanner(
        "WhatsApp is not connected",
        "You can select invoices, but sending is paused until WhatsApp is linked.",
        `<a class="btn primary sm" href="/settings">Connect WhatsApp</a>`
      );
    }
    if (c.miss) {
      html += warnBanner(
        `${c.miss} invoice${c.miss === 1 ? "" : "s"} can’t be sent: no phone number`,
        "Add a mobile number to these customers in Zoho Books, then sync again.",
        S.f === "miss" ? "" : `<button class="btn ghost sm" type="button" data-f="miss">Show them</button>`
      );
    }
    banners.innerHTML = html;
  }

  function drawAll() {
    synced.textContent = `Synced ${ago(S.data.syncedAt)}`;
    syncBtn.disabled = false;
    if (!S.data.invoices.length) {
      banners.innerHTML = "";
      content.innerHTML = `<div class="card">${emptyBox(
        "check",
        "Every invoice has been sent",
        "There are no open invoices in Zoho Books waiting for WhatsApp. New invoices appear here after the next sync.",
        `<button class="btn ghost" type="button" data-act="sync">${icon("refresh")}Sync from Zoho</button>`
      )}</div>`;
      drawSelbar();
      return;
    }
    if (!document.getElementById("rows")) shell();
    drawBanners();
    drawRows();
  }

  function drawError(data) {
    synced.textContent = "";
    syncBtn.disabled = data?.code === "not_connected";
    banners.innerHTML = "";
    if (data?.code === "not_connected") {
      content.innerHTML = `<div class="card">${emptyBox(
        "book",
        "Connect Zoho Books first",
        "The portal reads unpaid invoices and resident phone numbers from Zoho Books.",
        `<a class="btn primary" href="/settings">${icon("plug")}Go to settings</a>`
      )}</div>`;
      return;
    }
    const expired = data?.code === "expired";
    content.innerHTML =
      errBanner(
        expired ? "Zoho Books sign-in has expired" : "Couldn’t load invoices from Zoho Books",
        expired ? "Reconnect Zoho Books in Settings, then try again." : data?.error || "The portal server didn’t respond.",
        `<button class="btn ghost sm" type="button" data-act="sync">Try again</button>${
          expired ? `<a class="btn primary sm" href="/settings">Reconnect Zoho</a>` : ""
        }`
      ) + `<div class="card">${emptyBox("inbox", "No invoices to show", "The list will appear once Zoho Books responds.")}</div>`;
  }

  async function load(refresh = false) {
    const { ok, data } = await api(`/api/invoices/unsent${refresh ? "?refresh=1" : ""}`);
    if (!ok) {
      S.data = null;
      drawError(data);
      return null;
    }
    S.data = data;
    // Drop selections for invoices that are gone (paid / sent elsewhere)
    const ids = new Set(data.invoices.map((i) => i.id));
    for (const id of S.sel) if (!ids.has(id)) S.sel.delete(id);
    drawAll();
    document.querySelector("app-navbar")?.setAttribute("unsent", data.invoices.length || "");
    return data;
  }

  async function sync(button) {
    const data = await busy(button, "Syncing…", () => load(true));
    if (data) toast(`Synced with Zoho Books: ${data.invoices.length} unsent invoice${data.invoices.length === 1 ? "" : "s"}`);
  }

  // ---- Events ----
  syncBtn.addEventListener("click", () => sync(syncBtn));

  document.addEventListener("click", (e) => {
    const f = e.target.closest("[data-f]");
    if (f && S.data) {
      S.f = f.dataset.f;
      history.replaceState(null, "", S.f === "all" ? "/unsent" : `/unsent?filter=${S.f}`);
      drawBanners();
      drawRows();
      return;
    }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "sync") sync(a);
    if (a.dataset.act === "clear") {
      S.sel.clear();
      drawRows();
    }
    if (a.dataset.act === "send" && S.data) {
      const list = S.data.invoices.filter((i) => S.sel.has(i.id));
      if (!list.length) return;
      window.Sender.send(list, { onDone: afterSend });
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!S.data) return;
    if (t.id === "all") {
      bulkRows(visible()).forEach((i) => (t.checked ? S.sel.add(i.id) : S.sel.delete(i.id)));
      drawRows();
    } else if (t.dataset.id) {
      t.checked ? S.sel.add(t.dataset.id) : S.sel.delete(t.dataset.id);
      drawRows();
    }
  });

  content.addEventListener("click", (e) => {
    if (e.target.id !== "selall-chip" || !S.data) return;
    const ready = bulkRows(visible());
    const allOn = ready.every((i) => S.sel.has(i.id));
    ready.forEach((i) => (allOn ? S.sel.delete(i.id) : S.sel.add(i.id)));
    drawRows();
  });

  // After a batch: sent invoices drop out of the list (the server excludes them)
  function afterSend() {
    S.sel.clear();
    load();
  }

  // ---- Deep link from Zoho Books: /unsent?invoice=<invoice id or number> ----
  // Opens the send window for that invoice straight away.
  const linked = new URLSearchParams(location.search).get("invoice");
  async function openLinked(initial) {
    history.replaceState(null, "", "/unsent");
    const find = (d) => d?.invoices.find((i) => i.id === linked || i.number === linked);
    let inv = find(initial);
    if (!inv) {
      const res = await api(`/api/invoices/${encodeURIComponent(linked)}`);
      if (res.ok) inv = res.data;
    }
    if (!inv) return toast(`Invoice ${linked} was not found in Zoho Books.`);
    if (S.data?.invoices.some((i) => i.id === inv.id)) {
      S.q = inv.number;
      const q = document.getElementById("q");
      if (q) q.value = S.q;
      S.f = "all";
      S.sel = new Set([inv.id]);
      drawRows();
    }
    if (S.waStatus !== "connected") return toast("WhatsApp is not connected. Connect it in Settings first.");
    window.Sender.send([inv], { resend: Boolean(inv.alreadySent), onDone: afterSend });
  }

  // ---- Start ----
  shell();
  const startCfg = window.Sender.resumeIfRunning(afterSend).then((cfg) => {
    S.sendCfg = cfg;
    if (S.data) {
      drawBanners();
      drawSelbar();
    }
  });
  const startWa = api("/api/whatsapp/status")
    .then(({ data }) => {
      S.waStatus = data.status;
      if (S.data) {
        drawBanners();
        drawSelbar();
      }
    })
    .catch(() => {});
  const startLoad = load();
  if (linked) Promise.all([startCfg, startWa, startLoad]).then(([, , data]) => data && openLinked(data));
})();
