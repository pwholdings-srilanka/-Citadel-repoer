// Sending UI shared by the Unsent and Sent pages: confirm window + live progress window.
// Exposed as window.Sender.

(() => {
  const { icon, esc, money, toast, api, busy } = window.UI;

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
      onClose = () => resolve(null);

      open(`
        <div class="modal-h">
          <div><h2 style="font-size:20px">${resend ? "Resend" : "Send"} ${n} invoice${n === 1 ? "" : "s"} on WhatsApp?</h2>
          <p>Each resident gets the invoice PDF and the message below. Total ${esc(money(total, currency))}.</p></div>
          <button class="icon-btn" data-x aria-label="Close">${icon("x")}</button>
        </div>
        <div class="modal-b">
          ${testBanner(cfg)}
          ${cfg.testMode && !cfg.testPhone ? `<div class="banner err">${icon("alert")}<div><b>No test number set</b><p>Add TEST_PHONE to the .env file and restart the portal before sending.</p></div></div>` : ""}
          <div class="send-grid">
            <div>
              <p class="label">Recipients</p>
              <div class="rlist">${list
                .map(
                  (i) => `<div class="r"><div><b style="font-weight:500">${esc(i.name)}</b><br><small>${esc(i.number)} · ${esc(i.phone)}</small></div>
                  <span class="num">${esc(money(i.amount, i.currency))}</span></div>`
                )
                .join("")}</div>
            </div>
            <div>
              <div class="send-prev-h">
                <p class="label">Message preview for ${esc(list[0].name)}</p>
                <button class="btn ghost sm" type="button" id="send-edit-btn" disabled>Edit template</button>
              </div>
              <div class="send-tpl-box" id="send-tpl-box" hidden>
                <textarea class="tpl send-tpl" id="send-tpl" spellcheck="true" aria-label="Message template"></textarea>
                <div class="tpl-meta"><span id="send-tpl-status"></span><span id="send-tpl-count"></span></div>
                <div class="vars" id="send-tpl-vars"></div>
                <div class="send-tpl-acts">
                  <button class="btn primary sm" type="button" id="send-tpl-save" disabled>Save as default</button>
                  <button class="btn ghost sm" type="button" id="send-tpl-reset">Use default</button>
                  <button class="btn ghost sm" type="button" id="send-tpl-revert" disabled>Revert</button>
                </div>
              </div>
              <div class="wa-prev"><div class="bubble">
                <div class="doc"><span class="pdf">PDF</span><div><b style="font-size:13px">${esc(list[0].number)}.pdf</b><small>Invoice from Zoho Books</small></div></div>
                <p class="text" id="send-prev"><span class="sk" style="width:80%"></span></p>
                <div class="meta">${esc(new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))}</div>
              </div></div>
            </div>
          </div>
        </div>
        <div class="modal-f">
          <span class="note">${icon("clock")} Sent one at a time, ${cfg.delayMin}–${cfg.delayMax} seconds apart, to keep your WhatsApp number safe.</span>
          <button class="btn ghost" data-x>Cancel</button>
          <button class="btn wa" data-go data-focus ${cfg.testMode && !cfg.testPhone ? "disabled" : ""}>${icon("wa", "fill")}${resend ? "Resend" : "Send"} ${n} invoice${n === 1 ? "" : "s"}</button>
        </div>`);

      const goBtn = modal.querySelector("[data-go]");
      const editBtn = modal.querySelector("#send-edit-btn");
      const tplBox = modal.querySelector("#send-tpl-box");
      const ta = modal.querySelector("#send-tpl");
      const varsBox = modal.querySelector("#send-tpl-vars");
      const statusEl = modal.querySelector("#send-tpl-status");
      const countEl = modal.querySelector("#send-tpl-count");
      const saveBtn = modal.querySelector("#send-tpl-save");
      const resetBtn = modal.querySelector("#send-tpl-reset");
      const revertBtn = modal.querySelector("#send-tpl-revert");
      const prevEl = modal.querySelector("#send-prev");

      let tplMeta = null; // { saved, defaultText, variables, maxLength, values, testPrefix }

      function renderLivePreview() {
        if (!tplMeta || !prevEl) return;
        const text = ta.value;
        const { variables, maxLength, values, testPrefix, saved } = tplMeta;
        const unknown = [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((v) => !(v in variables)))];
        const tooLong = text.length > maxLength;
        const empty = !text.trim();
        const dirty = text !== saved;

        let problem = "";
        if (empty) problem = "The message can’t be empty.";
        else if (tooLong) problem = `The message is too long (${text.length} of ${maxLength}).`;
        else if (unknown.length) problem = `Unknown field${unknown.length > 1 ? "s" : ""}: ${unknown.map((v) => `{${v}}`).join(", ")}`;

        statusEl.textContent = problem || (dirty ? "Edited for this send" : "Using saved template");
        statusEl.className = problem ? "over" : "";
        countEl.textContent = `${text.length} / ${maxLength}`;
        countEl.className = tooLong ? "over" : "";
        saveBtn.disabled = !dirty || Boolean(problem);
        revertBtn.disabled = !dirty;
        goBtn.disabled = Boolean(problem) || Boolean(cfg.testMode && !cfg.testPhone);

        prevEl.textContent = "";
        if (testPrefix) prevEl.append(testPrefix);
        let last = 0;
        for (const m of text.matchAll(/\{(\w+)\}/g)) {
          prevEl.append(text.slice(last, m.index));
          const key = m[1];
          if (values && key in values && values[key] !== "") {
            prevEl.append(values[key]);
          } else {
            const span = document.createElement("span");
            span.className = "ph";
            span.textContent = `{${key}}`;
            prevEl.append(span);
          }
          last = m.index + m[0].length;
        }
        prevEl.append(text.slice(last));
      }

      modal.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", close));
      goBtn.addEventListener("click", () => {
        onClose = null;
        resolve({ confirmed: true, templateText: tplMeta ? ta.value : undefined });
      });

      editBtn.addEventListener("click", () => {
        const opening = tplBox.hidden;
        tplBox.hidden = !opening;
        editBtn.textContent = opening ? "Hide editor" : "Edit template";
        if (opening) ta.focus();
      });

      ta.addEventListener("input", renderLivePreview);

      varsBox.addEventListener("click", (e) => {
        const v = e.target.closest("[data-var]");
        if (!v) return;
        ta.focus();
        ta.setRangeText(`{${v.dataset.var}}`, ta.selectionStart, ta.selectionEnd, "end");
        renderLivePreview();
      });

      resetBtn.addEventListener("click", () => {
        if (!tplMeta) return;
        ta.value = tplMeta.defaultText;
        ta.focus();
        renderLivePreview();
      });

      revertBtn.addEventListener("click", () => {
        if (!tplMeta) return;
        ta.value = tplMeta.saved;
        ta.focus();
        renderLivePreview();
      });

      saveBtn.addEventListener("click", async () => {
        if (!tplMeta) return;
        const text = ta.value;
        const { ok, data } = await busy(saveBtn, "Saving…", () => api("/api/template", { method: "PUT", body: { text } }));
        if (!ok) {
          toast(data.error || "Couldn’t save the template");
          return renderLivePreview();
        }
        tplMeta.saved = data.text;
        renderLivePreview();
        toast("Template saved as default");
      });

      // Exact message text + placeholder values for the first recipient
      const { ok, data } = await api("/api/send/preview", { method: "POST", body: { invoiceId: list[0].id } });
      if (ok) {
        tplMeta = {
          saved: data.templateText,
          defaultText: data.defaultText,
          variables: data.variables,
          maxLength: data.maxLength,
          values: data.values,
          testPrefix: data.testPrefix || "",
        };
      } else {
        const tplRes = await api("/api/template").catch(() => ({ ok: false }));
        if (tplRes.ok) {
          const r = list[0];
          const fullName = r.name || "";
          tplMeta = {
            saved: tplRes.data.text,
            defaultText: tplRes.data.defaultText,
            variables: tplRes.data.variables,
            maxLength: tplRes.data.maxLength,
            values: {
              first_name: fullName.split(/\s+/)[0] || "",
              resident_name: fullName,
              invoice_no: r.number || "",
              amount: r.amount != null ? `${r.currency || ""} ${Number(r.amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim() : "",
            },
            testPrefix: cfg.testMode ? `🧪 TEST — meant for ${fullName} (${r.phone || "no number"})\n\n` : "",
          };
        }
      }

      if (!tplMeta) {
        if (prevEl.isConnected) prevEl.textContent = "Couldn’t load the preview. Sync from Zoho and try again.";
        return;
      }

      ta.maxLength = tplMeta.maxLength + 200;
      ta.value = tplMeta.saved;
      varsBox.innerHTML = Object.entries(tplMeta.variables)
        .map(([k, desc]) => `<button class="var" type="button" data-var="${esc(k)}" title="${esc(desc)}">{${esc(k)}}</button>`)
        .join("");
      editBtn.disabled = false;
      renderLivePreview();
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

  function drawProgress(s, cfg, templateText) {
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
      const res = await api("/api/send", { method: "POST", body: { invoiceIds: failedIds, resend: true, templateText } });
      if (!res.ok) {
        toast(res.data.error || "Couldn’t retry");
        e.target.disabled = false;
        return;
      }
      follow(res.data.jobId, cfg, onClose, templateText);
    });
  }

  // Watch a running (or finished) batch live. `after` runs when the window is closed.
  function follow(jobId, cfg, after, templateText) {
    ensureModal();
    onClose = after || null;
    open(`<div class="modal-b" style="padding:30px;text-align:center"><span class="spin"></span> Starting…</div>`);
    locked = true;
    const es = new EventSource(`/api/send/${jobId}/events`);
    es.onmessage = (e) => {
      const s = JSON.parse(e.data);
      drawProgress(s, cfg, templateText);
      if (!s.running) {
        es.close();
        toast(s.failed ? `${s.ok} sent, ${s.failed} failed` : `${s.ok} invoice${s.ok === 1 ? "" : "s"} sent`);
      }
    };
    es.onerror = async () => {
      // Server restarted or connection lost: show the last saved state
      es.close();
      const { ok, data } = await api(`/api/send/${jobId}`);
      if (ok) drawProgress({ ...data, running: false }, cfg, templateText);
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
    if (!choice?.confirmed) return;
    const btn = modal.querySelector("[data-go]");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>Starting…';
    }
    const res = await api("/api/send", {
      method: "POST",
      body: { invoiceIds: list.map((i) => i.id), resend, templateText: choice.templateText },
    });
    if (!res.ok) {
      close();
      toast(res.data.error || "Couldn’t start sending");
      return;
    }
    follow(res.data.jobId, cfg, onDone, choice.templateText);
  }

  // If a batch is running (e.g. the page was reloaded), reopen its progress window
  async function resumeIfRunning(onDone) {
    const { ok, data: cfg } = await api("/api/send/config");
    if (ok && cfg.activeJob) follow(cfg.activeJob, cfg, onDone);
    return ok ? cfg : null;
  }

  window.Sender = { send, resumeIfRunning };
})();
