// Sent invoices & Payments Received: real send history from the portal database.

(() => {
  const { icon, esc, money, fmtTime, emptyBox, errBanner, warnBanner, api } = window.UI;
  const content = document.getElementById("content");
  const banners = document.getElementById("banners");
  const tabsEl = document.getElementById("section-tabs");
  const titleEl = document.getElementById("page-title");
  const subEl = document.getElementById("page-sub");
  const moreBtn = document.getElementById("send-more-btn");

  const params = new URLSearchParams(location.search);
  const S = {
    tab: params.get("tab") === "payments" ? "payments" : "invoices",
    search: "",
    status: ["all", "delivered", "failed"].includes(params.get("status")) ? params.get("status") : "all",
    range: "7d",
    data: null,
  };

  const RANGES = [["7d", "Last 7 days"], ["today", "Today"], ["month", "This month"], ["all", "All time"]];

  const PILL = {
    read: `<span class="pill ok">${icon("checks")}Read</span>`,
    delivered: `<span class="pill ok">${icon("checks")}Delivered</span>`,
    sent: `<span class="pill neutral">${icon("check")}Sent</span>`,
    failed: `<span class="pill err">${icon("x")}Failed</span>`,
    sending: `<span class="pill warn"><span class="spin" style="width:10px;height:10px"></span>Sending</span>`,
    queued: `<span class="pill neutral">${icon("clock")}Queued</span>`,
  };

  const isPayments = () => S.tab === "payments";
  const docType = () => (isPayments() ? "payment" : "invoice");

  function syncUrl() {
    const qs = new URLSearchParams();
    if (isPayments()) qs.set("tab", "payments");
    if (S.status !== "all") qs.set("status", S.status);
    const str = qs.toString();
    history.replaceState(null, "", str ? `/sent?${str}` : "/sent");
  }

  function drawHeaderAndTabs() {
    if (titleEl) titleEl.textContent = isPayments() ? "Sent payment receipts" : "Sent invoices";
    if (subEl) {
      subEl.textContent = isPayments()
        ? "Every payment receipt sent from this portal, newest first."
        : "Every invoice sent from this portal, newest first.";
    }
    if (moreBtn) moreBtn.href = isPayments() ? "/unsent?tab=payments" : "/unsent";

    const tc = S.data?.typeCounts;
    tabsEl.innerHTML = `
      <button class="section-tab" type="button" role="tab" data-tab="invoices" aria-selected="${S.tab === "invoices"}">
        ${icon("inbox")}Invoices${tc ? `<span class="n">${tc.invoice}</span>` : ""}
      </button>
      <button class="section-tab" type="button" role="tab" data-tab="payments" aria-selected="${S.tab === "payments"}">
        ${icon("file")}Payments Received${tc ? `<span class="n">${tc.payment}</span>` : ""}
      </button>`;
  }

  function when(iso) {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(Date.now() - 864e5);
    const day =
      d.toDateString() === today.toDateString() ? "Today"
      : d.toDateString() === yesterday.toDateString() ? "Yesterday"
      : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    return { day, time: fmtTime(d) };
  }

  function shell() {
    const pay = isPayments();
    content.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="search">${icon("search")}<input id="sq" type="search" placeholder="${pay ? "Search resident, payment # or phone" : "Search resident, invoice or phone"}" autocomplete="off"></div>
          <div class="chips" id="chips"></div>
          <select class="sel" id="range" aria-label="Date range">${RANGES.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>
        </div>
        <div class="tbl-wrap">
          <table class="stack">
            <thead><tr><th>Sent</th><th id="col-doc">${pay ? "Payment #" : "Invoice"}</th><th>Resident</th><th>WhatsApp number</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead>
            <tbody id="rows"><tr><td colspan="7"><span class="sk" style="width:60%"></span></td></tr></tbody>
          </table>
        </div>
        <div class="tfoot"><span id="foot">Loading…</span><span>Delivered = WhatsApp shows two ticks on the resident’s phone</span></div>
      </div>`;
    const sq = document.getElementById("sq");
    sq.value = S.search;
    let t;
    sq.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        S.search = sq.value.trim();
        load();
      }, 250);
    });
    const range = document.getElementById("range");
    range.value = S.range;
    range.addEventListener("change", () => {
      S.range = range.value;
      load();
    });
  }

  function draw() {
    drawHeaderAndTabs();
    const sq = document.getElementById("sq");
    const colDoc = document.getElementById("col-doc");
    if (sq) sq.placeholder = isPayments() ? "Search resident, payment # or phone" : "Search resident, invoice or phone";
    if (colDoc) colDoc.textContent = isPayments() ? "Payment #" : "Invoice";

    const { rows, counts } = S.data;
    document.getElementById("chips").innerHTML = [["all", "All"], ["delivered", "Delivered"], ["failed", "Failed"]]
      .map(([k, t]) => `<button class="chip" type="button" data-sf="${k}" aria-pressed="${S.status === k}">${t}<span class="n">${counts[k]}</span></button>`)
      .join("");

    const noun = isPayments() ? "payment receipt" : "invoice";
    banners.innerHTML = counts.failed
      ? warnBanner(
          `${counts.failed} ${noun}${counts.failed === 1 ? "" : "s"} failed to send`,
          "Check the reason on each row, fix it in Zoho or WhatsApp, then resend.",
          `${S.status === "failed" ? "" : `<button class="btn ghost sm" type="button" data-sf="failed">Show failed</button>`}
           <button class="btn primary sm" type="button" data-act="resendall">Resend failed</button>`
        )
      : "";

    document.getElementById("rows").innerHTML = rows.length
      ? rows
          .map((r) => {
            const w = when(r.sent_at || r.created_at);
            return `<tr>
              <td class="nowrap"><b style="font-weight:500">${esc(w.day)}</b><small>${esc(w.time)}${r.test_mode ? " · test" : ""}</small></td>
              <td class="inv">${esc(r.invoice_number)}${r.doc_type === "payment" ? "<small>Receipt</small>" : ""}</td>
              <td data-m="full">${esc(r.customer_name || "")}</td>
              <td class="phone">${esc(r.phone || "")}</td>
              <td class="num"><b>${r.amount != null ? esc(money(r.amount, r.currency || "LKR")) : ""}</b></td>
              <td>${PILL[r.status] || esc(r.status)}${r.error ? `<small style="color:var(--err);margin-top:4px">${esc(r.error)}</small>` : ""}</td>
              <td class="num"><button class="btn ${r.status === "failed" ? "primary" : "ghost"} sm" type="button" data-resend="${r.id}">${
                r.status === "failed" ? icon("refresh") : ""
              }Resend</button></td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="7">${
          counts.all
            ? emptyBox("search", "No matches", "Try a different search, status or date range.")
            : emptyBox(
                "sent",
                isPayments() ? "No payment receipts sent yet" : "Nothing sent yet",
                isPayments()
                  ? "Payment receipts you send from the Payments Received section will appear here with their delivery status."
                  : "Invoices you send from the Unsent page will be listed here with the time they were sent and their delivery status.",
                `<a class="btn primary" href="${isPayments() ? "/unsent?tab=payments" : "/unsent"}">${icon("inbox")}Go to ${isPayments() ? "payments received" : "unsent invoices"}</a>`
              )
        }</td></tr>`;

    document.getElementById("foot").textContent = `Showing ${rows.length} of ${counts.all}`;
  }

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    const qs = new URLSearchParams({ search: S.search, status: S.status, range: S.range, type: docType() });
    const { ok, data } = await api(`/api/sent?${qs}`);
    if (seq !== loadSeq) return;
    if (!ok) {
      banners.innerHTML = errBanner("Couldn’t load the sent history", "The portal server didn’t respond.", `<button class="btn ghost sm" type="button" data-act="retry">Try again</button>`);
      return;
    }
    S.data = data;
    draw();
  }

  // A sent row -> the shape the send window expects (one row per invoice/payment, newest first)
  const toItem = (r) => ({
    id: r.invoice_id,
    number: r.invoice_number,
    name: r.customer_name,
    phone: r.phone,
    amount: r.amount,
    currency: r.currency,
    docType: r.doc_type || "invoice",
  });

  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (!btn || btn.dataset.tab === S.tab) return;
    S.tab = btn.dataset.tab;
    S.status = "all";
    S.search = "";
    const sq = document.getElementById("sq");
    if (sq) sq.value = "";
    const rowsEl = document.getElementById("rows");
    if (rowsEl) rowsEl.innerHTML = '<tr><td colspan="7"><span class="sk" style="width:60%"></span></td></tr>';
    syncUrl();
    drawHeaderAndTabs();
    load();
  });

  document.addEventListener("click", async (e) => {
    const sf = e.target.closest("[data-sf]");
    if (sf) {
      S.status = sf.dataset.sf;
      syncUrl();
      load();
    }
    if (e.target.closest('[data-act="retry"]')) load();

    const one = e.target.closest("[data-resend]");
    if (one && S.data) {
      const row = S.data.rows.find((r) => String(r.id) === one.dataset.resend);
      if (row) window.Sender.send([toItem(row)], { resend: true, docType: row.doc_type || "invoice", onDone: load });
    }

    if (e.target.closest('[data-act="resendall"]')) {
      const type = docType();
      const res = await api(`/api/sent?${new URLSearchParams({ status: "all", range: "all", type })}`);
      if (!res.ok) return;
      const okIds = new Set(
        res.data.rows.filter((r) => ["sent", "delivered", "read"].includes(r.status) && !r.test_mode).map((r) => r.invoice_id)
      );
      const seen = new Set();
      const list = res.data.rows
        .filter((r) => r.status === "failed" && !okIds.has(r.invoice_id) && !seen.has(r.invoice_id) && seen.add(r.invoice_id))
        .map(toItem);
      if (!list.length) return window.UI.toast(`Every failed ${isPayments() ? "payment receipt" : "invoice"} has since been sent`);
      window.Sender.send(list, { resend: true, docType: type, onDone: load });
    }
  });

  drawHeaderAndTabs();
  shell();
  load();
})();
