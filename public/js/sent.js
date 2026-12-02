// Sent invoices: real send history from the portal database.

(() => {
  const { icon, esc, money, fmtTime, emptyBox, errBanner, warnBanner, api } = window.UI;
  const content = document.getElementById("content");
  const banners = document.getElementById("banners");

  const params = new URLSearchParams(location.search);
  const S = {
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
    content.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="search">${icon("search")}<input id="sq" type="search" placeholder="Search resident, invoice or phone" autocomplete="off"></div>
          <div class="chips" id="chips"></div>
          <select class="sel" id="range" aria-label="Date range">${RANGES.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>
        </div>
        <div class="tbl-wrap">
          <table class="stack">
            <thead><tr><th>Sent</th><th>Invoice</th><th>Resident</th><th>WhatsApp number</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead>
            <tbody id="rows"><tr><td colspan="7"><span class="sk" style="width:60%"></span></td></tr></tbody>
          </table>
        </div>
        <div class="tfoot"><span id="foot">Loading…</span><span>Delivered = WhatsApp shows two ticks on the resident’s phone</span></div>
      </div>`;
    const sq = document.getElementById("sq");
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
    const { rows, counts } = S.data;
    document.getElementById("chips").innerHTML = [["all", "All"], ["delivered", "Delivered"], ["failed", "Failed"]]
      .map(([k, t]) => `<button class="chip" type="button" data-sf="${k}" aria-pressed="${S.status === k}">${t}<span class="n">${counts[k]}</span></button>`)
      .join("");

    banners.innerHTML = counts.failed
      ? warnBanner(
          `${counts.failed} invoice${counts.failed === 1 ? "" : "s"} failed to send`,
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
                "Nothing sent yet",
                "Invoices you send from the Unsent page will be listed here with the time they were sent and their delivery status.",
                `<a class="btn primary" href="/unsent">${icon("inbox")}Go to unsent invoices</a>`
              )
        }</td></tr>`;

    document.getElementById("foot").textContent = `Showing ${rows.length} of ${counts.all}`;
  }

  async function load() {
    const qs = new URLSearchParams({ search: S.search, status: S.status, range: S.range });
    const { ok, data } = await api(`/api/sent?${qs}`);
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

  document.addEventListener("click", async (e) => {
    const sf = e.target.closest("[data-sf]");
    if (sf) {
      S.status = sf.dataset.sf;
      history.replaceState(null, "", S.status === "all" ? "/sent" : `/sent?status=${S.status}`);
      load();
    }
    if (e.target.closest('[data-act="retry"]')) load();

    const one = e.target.closest("[data-resend]");
    if (one && S.data) {
      const row = S.data.rows.find((r) => String(r.id) === one.dataset.resend);
      if (row) window.Sender.send([toItem(row)], { resend: true, docType: row.doc_type || "invoice", onDone: load });
    }

    if (e.target.closest('[data-act="resendall"]')) {
      // Failed items (all dates), skipping any that were later sent successfully
      const res = await api(`/api/sent?${new URLSearchParams({ status: "all", range: "all" })}`);
      if (!res.ok) return;
      const okKeys = new Set(
        res.data.rows
          .filter((r) => ["sent", "delivered", "read"].includes(r.status) && !r.test_mode)
          .map((r) => `${r.doc_type || "invoice"}:${r.invoice_id}`)
      );
      const seen = new Set();
      const allFailed = res.data.rows
        .filter((r) => {
          const k = `${r.doc_type || "invoice"}:${r.invoice_id}`;
          return r.status === "failed" && !okKeys.has(k) && !seen.has(k) && seen.add(k);
        })
        .map(toItem);
      if (!allFailed.length) return window.UI.toast("Every failed item has since been sent");
      const firstType = allFailed[0].docType;
      const sameType = allFailed.filter((i) => i.docType === firstType);
      window.Sender.send(sameType, { resend: true, docType: firstType, onDone: load });
    }
  });

  shell();
  load();
  window.Sender.resumeIfRunning(load);
})();
