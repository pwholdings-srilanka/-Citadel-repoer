// Sending UI shared by the Unsent and Sent pages: confirm window + live progress window.
// Exposed as window.Sender.

(() => {
  const { icon, esc, money, toast, api } = window.UI;

  let scrim = null;
  let modal = null;
  let locked = false; // true while a batch is running: no Esc / backdrop close

  function ensureModal() {
    if (scrim) return;
    scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.setAttribute("role", "dialog");
    scrim.setAttribute("aria-modal", "true");
    scrim.innerHTML = '<div class="modal"></div>';
    modal = scrim.firstElementChild;
    document.body.appendChild(scrim);
    scrim.addEventListener("click", (e) => {
      if (e.target === scrim && !locked) close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && scrim.classList.contains("open") && !locked) close();
    });
  }

  function open(html, narrow = false) {
    ensureModal();
    modal.className = `modal${narrow ? " narrow" : ""}`;
    modal.innerHTML = html;
    scrim.classList.add("open");
    setTimeout(() => (modal.querySelector("[data-focus]") || modal.querySelector("button"))?.focus(), 30);
  }

  let onClose = null;
  function close() {
    scrim?.classList.remove("open");
    locked = false;
    const fn = onClose;
    onClose = null;
    fn?.();
  }

  const testBanner = (cfg) =>
    cfg.testMode
      ? `<div class="testmode">${icon("alert")}<div><b>Test mode is on.</b> Every message goes to your test number ${esc(cfg.testPhone || "(not set)")}, not to residents. Test sends don’t mark invoices as sent.</div></div>`
      : "";

  // ---- Confirm ----
  // list: [{ id, number, name, phone, amount, currency }]
  function confirm(list, cfg, { resend = false } = {}) {
    return new Promise(async (resolve) => {
      const total = list.reduce((s, i) => s + (i.amount || 0), 0);
      const currency = list[0]?.currency || "LKR";
      const n = list.length;
      onClose = () => resolve(false);

      open(`
        <div class="modal-h">
          <div><h2 style="font-size:20px">${resend ? "Resend" : "Send"} ${n} invoice${n === 1 ? "" : "s"} on WhatsApp?</h2>
          <p>Each resident gets the invoice PDF and the message below. Total ${esc(money(total, currency))}.</p></div>
          <button class="icon-btn" data-x aria-label="Close">${icon("x")}</button>
        </div>
        <div class="modal-b">
          ${testBanner(cfg)}
          ${cfg.testMode && !cfg.testPhone ? `<div class="banner err">${icon("alert")}<div><b>No test number set</b><p>Add TEST_PHONE to the .env file and restart the portal before sending.</p></div></div>` : ""}
          <div class="send-grid even">
            <div class="msg-edit">
              <div class="prev-h"><label class="label" for="send-tpl">Message template</label>
                <button class="btn ghost sm" type="button" data-reset hidden>${icon("refresh")}Undo changes</button></div>
              <textarea class="tpl" id="send-tpl" spellcheck="true" disabled placeholder="Loading…"></textarea>
              <div class="tpl-meta"><span id="send-tpl-err" class="over"></span><span id="send-tpl-count"></span></div>
              <div class="vars" id="send-vars"></div>
              <label class="save-def"><input type="checkbox" id="send-save" disabled> Also save as the default message</label>
              <p class="muted" style="font-size:13px;margin:4px 0 0">Otherwise changes are used for this send only.</p>
            </div>
            <div>
              <p class="label tall">Preview for ${esc(list[0].name)}</p>
              <div class="wa-prev"><div class="bubble">
                <div class="doc"><span class="pdf">PDF</span><div><b style="font-size:13px">${esc(list[0].number)}.pdf</b><small>Invoice from Zoho Books</small></div></div>
                <p class="text" id="send-prev"><span class="sk" style="width:80%"></span></p>
                <div class="meta">${esc(new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))}</div>
              </div></div>
            </div>
          </div>
          <p class="label" style="margin-top:18px">Recipients (${n})</p>
          <div class="rlist send-rlist">${list
            .map(
              (i) => `<div class="r"><div><b style="font-weight:500">${esc(i.name)}</b><br><small>${esc(i.number)} · ${esc(i.phone)}</small></div>
              <span style="display:flex;align-items:center;gap:10px"><a class="btn ghost sm" href="/api/invoices/${esc(i.id)}/pdf" target="_blank" rel="noopener" title="Preview the invoice PDF">${icon("eye")}View invoice</a><span class="num">${esc(money(i.amount, i.currency))}</span></span></div>`
            )
            .join("")}</div>
        </div>
        <div class="modal-f">
          <span class="note">${icon("clock")} Sent one at a time, ${cfg.delayMin}–${cfg.delayMax} seconds apart, to keep your WhatsApp number safe.</span>
          <button class="btn ghost" data-x>Cancel</button>
          <button class="btn wa" data-go data-focus ${cfg.testMode && !cfg.testPhone ? "disabled" : ""}>${icon("wa", "fill")}${resend ? "Resend" : "Send"} ${n} invoice${n === 1 ? "" : "s"}</button>
        </div>`);

      const goBtn = modal.querySelector("[data-go]");
      const resetBtn = modal.querySelector("[data-reset]");
      const saveBox = modal.querySelector("#send-save");
      const ta = modal.querySelector("#send-tpl");
      const errEl = modal.querySelector("#send-tpl-err");
      const countEl = modal.querySelector("#send-tpl-count");
      const prevEl = modal.querySelector("#send-prev");
      let original = null; // saved template text
      let maxLength = 1000;
      let valid = true;

      modal.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", close));
      goBtn.addEventListener("click", () => {
        if (!valid) return;
        const text = original != null && ta.value !== original ? ta.value : null;
        onClose = null;
        resolve({ text, saveDefault: Boolean(text) && saveBox.checked });
      });

      // Exact message text for the first recipient, rendered by the server.
      // `text` previews edited (unsaved) text.
      let seq = 0;
      async function loadPreview(text) {
        const my = ++seq;
        const { ok, data } = await api("/api/send/preview", { method: "POST", body: { invoiceId: list[0].id, text } });
        if (my !== seq || !modal.contains(prevEl)) return null; // a newer request won, or the window changed
        if (ok) prevEl.textContent = data.text;
        return { ok, data };
      }

      function setValid(ok, msg = "") {
        valid = ok;
        errEl.textContent = msg;
        if (!(cfg.testMode && !cfg.testPhone)) goBtn.disabled = !ok;
      }

      let timer = null;
      ta.addEventListener("input", () => {
        countEl.textContent = `${ta.value.length} / ${maxLength}`;
        resetBtn.hidden = ta.value === original;
        if (!ta.value.trim()) return setValid(false, "The message can’t be empty.");
        if (ta.value.length > maxLength) return setValid(false, `Too long (${ta.value.length} of ${maxLength} characters).`);
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const r = await loadPreview(ta.value);
          if (r) setValid(r.ok, r.ok ? "" : r.data.error || "Couldn’t check the message");
        }, 300);
      });

      resetBtn.addEventListener("click", () => {
        ta.value = original;
        ta.dispatchEvent(new Event("input"));
        ta.focus();
      });

      modal.querySelector("#send-vars").addEventListener("click", (e) => {
        const v = e.target.closest("[data-var]");
        if (!v) return;
        const ins = `{${v.dataset.var}}`;
        const { selectionStart: a, selectionEnd: b } = ta;
        ta.setRangeText(ins, a, b, "end");
        ta.focus();
        ta.dispatchEvent(new Event("input"));
      });

      const first = await loadPreview(null);
      if (!first) return;
      if (!first.ok) {
        prevEl.textContent = "Couldn’t load the preview. Sync from Zoho and try again.";
        return;
      }
      original = first.data.template;
      maxLength = first.data.maxLength || maxLength;
      modal.querySelector("#send-vars").innerHTML = Object.entries(first.data.variables || {})
        .map(([k, desc]) => `<button class="var" type="button" data-var="${esc(k)}" title="${esc(desc)}">{${esc(k)}}</button>`)
        .join("");
      ta.value = original;
      ta.placeholder = "";
      ta.disabled = saveBox.disabled = false;
      countEl.textContent = `${ta.value.length} / ${maxLength}`;
    });
  }

  // ---- Progress ----
  const STATUS = {
    queued: `<span class="muted">${icon("clock")}Queued</span>`,
    sending: `<span style="color:var(--brand)"><span class="spin"></span>Sending…</span>`,
    sent: `<span style="color:var(--ok)">${icon("check")}Sent</span>`,
    delivered: `<span style="color:var(--ok)">${icon("checks")}Delivered</span>`,
    read: `<span style="color:var(--ok)">${icon("checks")}Read</span>`,
    failed: `<span style="color:var(--err)">${icon("x")}Failed</span>`,
  };

  function drawProgress(s, cfg) {
    const fin = !s.running;
    locked = !fin;
    const current = Math.min(s.done + 1, s.total);
    let title;
    if (!fin) title = s.stopping ? "Stopping after the current invoice…" : `Sending ${current} of ${s.total}…`;
    else if (!s.total) title = "Stopped before sending";
    else if (s.failed && s.ok) title = `${s.ok} sent, ${s.failed} failed`;
    else if (s.failed) title = `${s.failed} failed`;
    else title = `All ${s.ok} invoice${s.ok === 1 ? "" : "s"} sent`;

    const failedIds = s.items.filter((i) => i.status === "failed").map((i) => i.invoiceId);
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal-h"><div><h2 style="font-size:20px">${esc(title)}</h2>
        <p>${fin ? (s.stopped ? "Stopped. Invoices that weren’t attempted are still in the Unsent list." : "Delivery ticks keep updating on the Sent invoices page.") : "Keep this window open until sending finishes."}</p></div></div>
      <div class="modal-b">
        ${s.testMode ? testBanner({ testMode: true, testPhone: cfg?.testPhone }) : ""}
        <div class="progress"><b style="width:${s.total ? (s.done / s.total) * 100 : 100}%"></b></div>
        <div class="rlist">${s.items
          .map(
            (i) => `<div class="r ${i.status === "failed" ? "err" : ""}">
              <div><b style="font-weight:500">${esc(i.name || "")}</b><br><small>${esc(i.number)} · ${esc(i.phone || "")}${
                i.error ? ` · <span style="color:var(--err)">${esc(i.error)}</span>` : ""
              }</small></div>
              <div class="st">${STATUS[i.status] || esc(i.status)}</div>
            </div>`
          )
          .join("")}</div>
      </div>
      <div class="modal-f">${
        fin
          ? `${failedIds.length ? `<button class="btn ghost" data-retry>${icon("refresh")}Retry ${failedIds.length} failed</button>` : ""}
             <a class="btn ghost" href="/sent">View sent invoices</a>
             <button class="btn primary" data-done data-focus>Done</button>`
          : `<span class="note">${s.ok} sent so far</span>
             <button class="btn ghost" data-stop ${s.stopping ? "disabled" : ""}>Stop after current</button>`
      }</div>`;

    modal.querySelector("[data-done]")?.addEventListener("click", close);
    modal.querySelector("[data-stop]")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      await api(`/api/send/${s.id}/stop`, { method: "POST" });
    });
    modal.querySelector("[data-retry]")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      const res = await api("/api/send", { method: "POST", body: { invoiceIds: failedIds, resend: true, text: cfg?.text || null } });
      if (!res.ok) {
        toast(res.data.error || "Couldn’t retry");
        e.target.disabled = false;
        return;
      }
      follow(res.data.jobId, cfg, onClose);
    });
  }

  // Watch a running (or finished) batch live. `after` runs when the window is closed.
  function follow(jobId, cfg, after) {
    ensureModal();
    onClose = after || null;
    open(`<div class="modal-b" style="padding:30px;text-align:center"><span class="spin"></span> Starting…</div>`);
    locked = true;
    const es = new EventSource(`/api/send/${jobId}/events`);
    es.onmessage = (e) => {
      const s = JSON.parse(e.data);
      drawProgress(s, cfg);
      if (!s.running) {
        es.close();
        toast(s.failed ? `${s.ok} sent, ${s.failed} failed` : `${s.ok} invoice${s.ok === 1 ? "" : "s"} sent`);
      }
    };
    es.onerror = async () => {
      // Server restarted or connection lost: show the last saved state
      es.close();
      const { ok, data } = await api(`/api/send/${jobId}`);
      if (ok) drawProgress({ ...data, running: false }, cfg);
      else close();
    };
  }

  // Full flow: config -> confirm -> start -> progress. Returns when the window closes.
  async function send(list, { resend = false, onDone } = {}) {
    const { ok, data: cfg } = await api("/api/send/config");
    if (!ok) return toast("Couldn’t reach the portal server");
    if (cfg.activeJob) {
      toast("A batch is already sending. Showing its progress.");
      return follow(cfg.activeJob, cfg, onDone);
    }
    const choice = await confirm(list, cfg, { resend });
    if (!choice) return;
    const btn = modal.querySelector("[data-go]");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>Starting…';
    }
    if (choice.saveDefault) {
      const saved = await api("/api/template", { method: "PUT", body: { text: choice.text } });
      if (!saved.ok) toast(saved.data.error || "Couldn’t save the default message. Sending with your edit anyway.");
    }
    cfg.text = choice.text; // reused if failed ones are retried
    const res = await api("/api/send", { method: "POST", body: { invoiceIds: list.map((i) => i.id), resend, text: choice.text } });
    if (!res.ok) {
      close();
      toast(res.data.error || "Couldn’t start sending");
      return;
    }
    follow(res.data.jobId, cfg, onDone);
  }

  // If a batch is running (e.g. the page was reloaded), reopen its progress window
  async function resumeIfRunning(onDone) {
    const { ok, data: cfg } = await api("/api/send/config");
    if (ok && cfg.activeJob) follow(cfg.activeJob, cfg, onDone);
    return ok ? cfg : null;
  }

  window.Sender = { send, resumeIfRunning };
})();
