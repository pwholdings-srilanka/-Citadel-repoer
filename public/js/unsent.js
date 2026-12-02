// Unsent invoices & Payments Received: live from Zoho Books, with search, filters, selection and sending.

(() => {
  const { icon, esc, money, fmtDay, ago, emptyBox, errBanner, warnBanner, api, busy, toast } = window.UI;
  const content = document.getElementById("content");
  const banners = document.getElementById("banners");
  const synced = document.getElementById("synced");
  const syncBtn = document.getElementById("sync-btn");
  const selbar = document.getElementById("selbar");
  const tabsEl = document.getElementById("section-tabs");
  const titleEl = document.getElementById("page-title");
  const subEl = document.getElementById("page-sub");

  const params = new URLSearchParams(location.search);
  const linkedInv = params.get("invoice");
  const linkedPay = params.get("payment");
  const initialTab = linkedPay || params.get("tab") === "payments" ? "payments" : "invoices";

  const S = {
    tab: initialTab, // "invoices" | "payments"
    cache: { invoices: null, payments: null }, // { syncedAt, currency, items }
    errors: { invoices: null, payments: null },
    waStatus: "disconnected",
    sendCfg: null, // { testMode, testPhone, ... }
    q: "",
    f: params.get("filter") || "all",
    sel: new Set(),
  };
  syncBtn.innerHTML = `${icon("refresh")}Sync from Zoho`;

  const INV_FILTERS = [
    ["all", "All"],
    ["ready", "Ready to send"],
    ["over", "Overdue"],
    ["paid", "Paid"],
    ["miss", "Missing phone"],
  ];
  const PAY_FILTERS = [
    ["all", "All"],
    ["ready", "Ready to send"],
    ["miss", "Missing phone"],
  ];

  const isPayments = () => S.tab === "payments";
  const currentData = () => S.cache[S.tab];
  const currentItems = () => currentData()?.items || [];
  const sendable = (i) => Boolean(i.phone);
  const bulkRows = (rows) => {
    if (S.f === "miss") return rows;
    const ready = rows.filter(sendable);
    return ready.length ? ready : rows;
  };

  function filtersForTab() {
    return isPayments() ? PAY_FILTERS : INV_FILTERS;
  }

  function counts() {
    const list = currentItems();
    if (isPayments()) {
      return {
        all: list.length,
        ready: list.filter(sendable).length,
        miss: list.filter((i) => !i.phone).length,
      };
    }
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
    return currentItems().filter((i) => {
      if (S.f === "ready" && !sendable(i)) return false;
      if (S.f === "miss" && i.phone) return false;
      if (!isPayments()) {
        if (S.f === "over" && !i.overdue) return false;
        if (S.f === "paid" && !i.paid) return false;
      }
      if (!q) return true;
      const fields = isPayments()
        ? [i.number, i.name, i.phone, i.reference, i.invoiceNumbers, i.mode]
        : [i.number, i.name, i.phone];
      return fields.join(" ").toLowerCase().includes(q);
    });
  }

  function drawHeaderAndTabs() {
    if (titleEl) titleEl.textContent = isPayments() ? "Payments Received" : "Unsent invoices";
    if (subEl) {
      subEl.textContent = isPayments()
        ? "Payment receipts from Zoho Books that haven’t been sent on WhatsApp yet."
        : "Invoices from Zoho Books that haven’t been sent on WhatsApp yet.";
    }
    const invN = S.cache.invoices?.items.length;
    const payN = S.cache.payments?.items.length;
    tabsEl.innerHTML = `
      <button class="section-tab" type="button" role="tab" data-tab="invoices" aria-selected="${S.tab === "invoices"}">
        ${icon("inbox")}Invoices${invN != null ? `<span class="n">${invN}</span>` : ""}
      </button>
      <button class="section-tab" type="button" role="tab" data-tab="payments" aria-selected="${S.tab === "payments"}">
        ${icon("file")}Payments Received${payN != null ? `<span class="n">${payN}</span>` : ""}
      </button>`;
  }

  // ---- Skeleton / page shell ----
  function skeletonRows(cols = 7, n = 7) {
    const w = cols === 8 ? [60, 75, 55, 65, 50, 55, 55, 40] : [60, 80, 50, 70, 55, 65, 40];
    return Array.from({ length: n }, () => `<tr>${w.map((x) => `<td><span class="sk" style="width:${x}%"></span></td>`).join("")}</tr>`).join("");
  }

  function shell() {
    const pay = isPayments();
    const headCols = pay
      ? `<th>Payment #</th><th>Resident</th><th>WhatsApp number</th><th>Mode</th><th class="num">Amount</th><th>Date</th><th></th>`
      : `<th>Invoice</th><th>Resident</th><th>WhatsApp number</th><th class="num">Amount due</th><th>Due date</th><th></th>`;
    const ph = pay ? "Search resident, payment #, invoice # or reference" : "Search resident, invoice or phone";
    const cols = pay ? 8 : 7;

    content.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="search">${icon("search")}<input id="q" type="search" placeholder="${ph}" autocomplete="off"></div>
          <button class="chip m-only" id="selall-chip" type="button" aria-pressed="false">Select all ready</button>
          <div class="chips" id="chips"></div>
        </div>
        <div class="tbl-wrap">
          <table class="stack has-cb" data-cols="${cols}">
            <thead><tr>
              <th class="cb"><input type="checkbox" id="all" aria-label="Select all sendable items"></th>
              ${headCols}
            </tr></thead>
            <tbody id="rows">${skeletonRows(cols)}</tbody>
          </table>
        </div>
        <div class="tfoot"><span id="foot">Loading from Zoho Books…</span><span>You can add or edit WhatsApp numbers in the send window</span></div>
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

  function rowHtml(i) {
    const on = S.sel.has(i.id);
    if (isPayments()) {
      const meta = [i.invoiceNumbers, i.reference].filter(Boolean).join(" · ");
      return `<tr class="${on ? "sel" : ""} ${i.phone ? "" : "nophone"}">
        <td class="cb"><input type="checkbox" data-id="${esc(i.id)}" aria-label="Select payment ${esc(i.number)}" ${on ? "checked" : ""}></td>
        <td class="inv">${esc(i.number)}${meta ? `<small>${esc(meta)}</small>` : ""}</td>
        <td data-m="full"><b style="font-weight:500">${esc(i.name)}</b></td>
        <td>${phoneCell(i)}</td>
        <td>${esc(i.mode || "—")}</td>
        <td class="num"><b>${esc(money(i.amount, i.currency))}</b></td>
        <td class="nowrap">${esc(fmtDay(i.date))}</td>
        <td data-m="hide"><a class="icon-btn" href="/api/payments/${esc(i.id)}/pdf" target="_blank" rel="noopener" title="Preview Receipt PDF" aria-label="Preview PDF of payment ${esc(i.number)}">${icon("eye")}</a></td>
      </tr>`;
    }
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
  }

  function drawRows() {
    const data = currentData();
    if (!data) return;
    const rows = visible();
    const c = counts();
    const cols = isPayments() ? 8 : 7;

    document.getElementById("chips").innerHTML = filtersForTab().map(
      ([k, t]) => `<button class="chip" type="button" data-f="${k}" aria-pressed="${S.f === k}">${t}<span class="n">${c[k] ?? 0}</span></button>`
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
      ? rows.map(rowHtml).join("")
      : `<tr><td colspan="${cols}">${emptyBox("search", "No matches", "Try a different name, number, reference or phone number.")}</td></tr>`;

    document.getElementById("foot").textContent = `Showing ${rows.length} of ${data.items.length}`;
    drawSelbar();
  }

  function drawSelbar() {
    const data = currentData();
    const chosen = data ? data.items.filter((i) => S.sel.has(i.id)) : [];
    const n = chosen.length;
    const total = chosen.reduce((s, i) => s + i.amount, 0);
    selbar.classList.toggle("show", n > 0);
    document.body.classList.toggle("has-sel", n > 0);
    if (!n) return;
    const waOff = S.waStatus !== "connected";
    const test = S.sendCfg?.testMode;
    selbar.innerHTML = `
      <div><b>${n} selected${test ? " · test" : ""}</b><small class="nowrap">${esc(money(total, data.currency || "LKR"))}</small></div>
      <button class="btn ghost sm clr" type="button" data-act="clear">Clear</button>
      <button class="btn wa" type="button" data-act="send" ${waOff ? 'disabled title="Connect WhatsApp first"' : ""}>${icon("wa", "fill")}Send ${n} on WhatsApp</button>`;
  }

  function drawBanners() {
    const data = currentData();
    if (!data) {
      banners.innerHTML = "";
      return;
    }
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
        "You can select items, but sending is paused until WhatsApp is linked.",
        `<a class="btn primary sm" href="/settings">Connect WhatsApp</a>`
      );
    }
    if (c.miss) {
      const noun = isPayments() ? "payment" : "invoice";
      html += warnBanner(
        `${c.miss} ${noun}${c.miss === 1 ? "" : "s"} ha${c.miss === 1 ? "s" : "ve"} no phone number in Zoho`,
        "You can add a mobile number in Zoho Books or type a WhatsApp number when sending.",
        S.f === "miss" ? "" : `<button class="btn ghost sm" type="button" data-f="miss">Show them</button>`
      );
    }
    banners.innerHTML = html;
  }

  function drawAll() {
    drawHeaderAndTabs();
    const data = currentData();
    if (!data) {
      const err = S.errors[S.tab];
      if (err) drawError(err);
      else {
        synced.textContent = "";
        banners.innerHTML = "";
        shell();
        drawSelbar();
      }
      return;
    }

    synced.textContent = `Synced ${ago(data.syncedAt)}`;
    syncBtn.disabled = false;
    if (!data.items.length) {
      banners.innerHTML = "";
      const emptyTitle = isPayments() ? "Every payment receipt has been sent" : "Every invoice has been sent";
      const emptySub = isPayments()
        ? "There are no received payments in Zoho Books waiting for WhatsApp. New payments appear here after the next sync."
        : "There are no invoices in Zoho Books waiting for WhatsApp. New invoices appear here after the next sync.";
      content.innerHTML = `<div class="card">${emptyBox(
        "check",
        emptyTitle,
        emptySub,
        `<button class="btn ghost" type="button" data-act="sync">${icon("refresh")}Sync from Zoho</button>`
      )}</div>`;
      drawSelbar();
      return;
    }
    const wantCols = isPayments() ? "8" : "7";
    const tbl = content.querySelector("table[data-cols]");
    if (!tbl || tbl.dataset.cols !== wantCols) shell();
    drawBanners();
    drawRows();
  }

  function drawError(data) {
    drawHeaderAndTabs();
    synced.textContent = "";
    syncBtn.disabled = data?.code === "not_connected";
    banners.innerHTML = "";
    drawSelbar();
    if (data?.code === "not_connected") {
      content.innerHTML = `<div class="card">${emptyBox(
        "book",
        "Connect Zoho Books first",
        "The portal reads invoices, payments received, and resident phone numbers from Zoho Books.",
        `<a class="btn primary" href="/settings">${icon("plug")}Go to settings</a>`
      )}</div>`;
      return;
    }
    if (data?.code === "permission") {
      content.innerHTML =
        errBanner(
          "Zoho Books permission update needed",
          data.error || "Reconnect Zoho Books in Settings to grant access to Payments Received.",
          `<a class="btn primary sm" href="/settings">${icon("plug")}Reconnect Zoho in Settings</a>`
        ) + `<div class="card">${emptyBox("lock", "Permission needed", "Disconnect and Reconnect Zoho Books in Settings once so the portal can read Payments Received.")}</div>`;
      return;
    }
    const expired = data?.code === "expired";
    const what = isPayments() ? "payments" : "invoices";
    content.innerHTML =
      errBanner(
        expired ? "Zoho Books sign-in has expired" : `Couldn’t load ${what} from Zoho Books`,
        expired ? "Reconnect Zoho Books in Settings, then try again." : data?.error || "The portal server didn’t respond.",
        `<button class="btn ghost sm" type="button" data-act="sync">Try again</button>${
          expired ? `<a class="btn primary sm" href="/settings">Reconnect Zoho</a>` : ""
        }`
      ) + `<div class="card">${emptyBox("inbox", `No ${what} to show`, "The list will appear once Zoho Books responds.")}</div>`;
  }

  async function load(refresh = false, tab = S.tab) {
    const endpoint = tab === "payments" ? "/api/payments/unsent" : "/api/invoices/unsent";
    const { ok, data } = await api(`${endpoint}${refresh ? "?refresh=1" : ""}`);
    if (!ok) {
      S.cache[tab] = null;
      S.errors[tab] = data;
      if (S.tab === tab) drawError(data);
      return null;
    }
    const items = tab === "payments" ? data.payments : data.invoices;
    const normalized = { syncedAt: data.syncedAt, currency: data.currency, items };
    S.cache[tab] = normalized;
    S.errors[tab] = null;
    // Drop selections for items that are gone
    if (S.tab === tab) {
      const ids = new Set(items.map((i) => i.id));
      for (const id of S.sel) if (!ids.has(id)) S.sel.delete(id);
      drawAll();
    } else {
      drawHeaderAndTabs();
    }
    if (tab === "invoices") {
      document.querySelector("app-navbar")?.setAttribute("unsent", items.length || "");
    }
    return normalized;
  }

  async function sync(button) {
    const data = await busy(button, "Syncing…", () => load(true, S.tab));
    if (data) {
      const noun = isPayments() ? "unsent payment" : "unsent invoice";
      toast(`Synced with Zoho Books: ${data.items.length} ${noun}${data.items.length === 1 ? "" : "s"}`);
    }
  }

  function switchTab(nextTab) {
    if (nextTab === S.tab) return;
    S.tab = nextTab;
    S.q = "";
    S.f = "all";
    S.sel.clear();
    history.replaceState(null, "", S.tab === "payments" ? "/unsent?tab=payments" : "/unsent");
    drawAll();
    if (!currentData()) load(false, S.tab);
  }

  // ---- Events ----
  syncBtn.addEventListener("click", () => sync(syncBtn));

  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (btn) switchTab(btn.dataset.tab);
  });

  document.addEventListener("click", (e) => {
    const f = e.target.closest("[data-f]");
    if (f && currentData()) {
      S.f = f.dataset.f;
      const base = S.tab === "payments" ? "tab=payments" : "";
      const flt = S.f === "all" ? "" : `filter=${S.f}`;
      const qs = [base, flt].filter(Boolean).join("&");
      history.replaceState(null, "", qs ? `/unsent?${qs}` : "/unsent");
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
    if (a.dataset.act === "send" && currentData()) {
      const list = currentItems().filter((i) => S.sel.has(i.id));
      if (!list.length) return;
      window.Sender.send(list, { docType: isPayments() ? "payment" : "invoice", onDone: afterSend });
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!currentData()) return;
    if (t.id === "all") {
      bulkRows(visible()).forEach((i) => (t.checked ? S.sel.add(i.id) : S.sel.delete(i.id)));
      drawRows();
    } else if (t.dataset.id) {
      t.checked ? S.sel.add(t.dataset.id) : S.sel.delete(t.dataset.id);
      drawRows();
    }
  });

  content.addEventListener("click", (e) => {
    if (e.target.id !== "selall-chip" || !currentData()) return;
    const ready = bulkRows(visible());
    const allOn = ready.every((i) => S.sel.has(i.id));
    ready.forEach((i) => (allOn ? S.sel.delete(i.id) : S.sel.add(i.id)));
    drawRows();
  });

  // After a batch: sent items drop out of the list (the server excludes them)
  function afterSend() {
    S.sel.clear();
    load(false, S.tab);
  }

  // ---- Deep links from Zoho Books: /unsent?invoice=<id|number> or /unsent?payment=<id|number> ----
  async function openLinked(initial, key, tab) {
    const isPay = tab === "payments";
    history.replaceState(null, "", isPay ? "/unsent?tab=payments" : "/unsent");
    const find = (d) => d?.items.find((i) => i.id === key || i.number === key);
    let item = find(initial);
    if (!item) {
      const res = await api(`${isPay ? "/api/payments/" : "/api/invoices/"}${encodeURIComponent(key)}`);
      if (res.ok) item = res.data;
    }
    if (!item) return toast(`${isPay ? "Payment" : "Invoice"} ${key} was not found in Zoho Books.`);
    if (currentItems().some((i) => i.id === item.id)) {
      S.q = item.number;
      const q = document.getElementById("q");
      if (q) q.value = S.q;
      S.f = "all";
      S.sel = new Set([item.id]);
      drawRows();
    }
    if (S.waStatus !== "connected") return toast("WhatsApp is not connected. Connect it in Settings first.");
    window.Sender.send([item], {
      docType: isPay ? "payment" : "invoice",
      resend: Boolean(item.alreadySent),
      onDone: afterSend,
    });
  }

  // ---- Start ----
  drawHeaderAndTabs();
  shell();
  const startCfg = window.Sender.resumeIfRunning(afterSend).then((cfg) => {
    S.sendCfg = cfg;
    if (currentData()) {
      drawBanners();
      drawSelbar();
    }
  });
  const startWa = api("/api/whatsapp/status")
    .then(({ data }) => {
      S.waStatus = data.status;
      if (currentData()) {
        drawBanners();
        drawSelbar();
      }
    })
    .catch(() => {});
  const startLoad = load(false, S.tab);
  if (linkedPay) Promise.all([startCfg, startWa, startLoad]).then(([, , data]) => data && openLinked(data, linkedPay, "payments"));
  else if (linkedInv) Promise.all([startCfg, startWa, startLoad]).then(([, , data]) => data && openLinked(data, linkedInv, "invoices"));
})();
