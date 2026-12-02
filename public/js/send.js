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
  function confirm(list, cfg, { resend = false, docType = "invoice" } = {}) {
    const isPayment = docType === "payment";
    const noun = isPayment ? "payment receipt" : "invoice";
    const pdfHref = (id) => (isPayment ? `/api/payments/${esc(id)}/pdf` : `/api/invoices/${esc(id)}/pdf`);
    const fileLabel = isPayment ? `Receipt-${list[0].number}.pdf` : `${list[0].number}.pdf`;
    return new Promise(async (resolve) => {
      const total = list.reduce((s, i) => s + (i.amount || 0), 0);
      const currency = list[0]?.currency || "LKR";
      const n = list.length;
      onClose = () => resolve(false);

      open(`
        <div class="modal-h">
          <div><h2 style="font-size:20px">${resend ? "Resend" : "Send"} ${n} ${noun}${n === 1 ? "" : "s"} on WhatsApp?</h2>
          <p>Each resident gets the ${noun} PDF and the message below. Total ${esc(money(total, currency))}.</p></div>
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
                <div class="doc"><span class="pdf">PDF</span><div><b style="font-size:13px">${esc(fileLabel)}</b><small>${isPayment ? "Payment receipt" : "Invoice"} from Zoho Books</small></div></div>
                <p class="text" id="send-prev"><span class="sk" style="width:80%"></span></p>
                <div class="meta">${esc(new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))}</div>
              </div></div>
            </div>
          </div>
          <div class="prev-h" style="margin-top:18px">
            <p class="label" style="margin:0">Recipients (${n})</p>
            <span id="send-rcpt-err" class="over" style="font-size:13px"></span>
          </div>
          <div class="rlist send-rlist">${list
            .map(
              (i) => `<div class="r send-rcpt" data-rcpt="${esc(i.id)}">
                <div class="rcpt-main">
                  <div class="rcpt-head">
                    <b style="font-weight:500">${esc(i.name)}</b>
                    <small>${esc(isPayment ? `Receipt #${i.number}` : i.number)}${!isPayment && i.paid ? " · Paid" : ""}${isPayment && i.mode ? ` · ${esc(i.mode)}` : ""}</small>
                  </div>
                  <div class="rcpt-phone">
                    <input type="tel" class="phone-in" data-phone-in="${esc(i.id)}" value="${esc(i.phone || "")}" placeholder="Enter WhatsApp number (e.g. 0771234567)" autocomplete="off" aria-label="WhatsApp number for ${esc(i.name)}">
                    <button class="btn ghost sm" type="button" data-phone-check="${esc(i.id)}">Check</button>
                    <button class="btn ghost sm" type="button" data-phone-reset="${esc(i.id)}" hidden>Reset</button>
                  </div>
                  <div class="wa-chk" data-phone-status="${esc(i.id)}"></div>
                </div>
                <span class="rcpt-actions">
                  <a class="btn ghost sm" href="${pdfHref(i.id)}" target="_blank" rel="noopener" title="Preview the ${noun} PDF">${icon("eye")}View ${isPayment ? "receipt" : "invoice"}</a>
                  <span class="num">${esc(money(i.amount, i.currency))}</span>
                </span>
              </div>`
            )
            .join("")}</div>
        </div>
        <div class="modal-f">
          <span class="note">${icon("clock")} Sent one at a time, ${cfg.delayMin}–${cfg.delayMax} seconds apart, to keep your WhatsApp number safe.</span>
          <button class="btn ghost" data-x>Cancel</button>
          <button class="btn wa" data-go data-focus ${cfg.testMode && !cfg.testPhone ? "disabled" : ""}>${icon("wa", "fill")}${resend ? "Resend" : "Send"} ${n} ${isPayment ? "receipt" : "invoice"}${n === 1 ? "" : "s"}</button>
        </div>`);

      const goBtn = modal.querySelector("[data-go]");
      const resetBtn = modal.querySelector("[data-reset]");
      const saveBox = modal.querySelector("#send-save");
      const ta = modal.querySelector("#send-tpl");
      const errEl = modal.querySelector("#send-tpl-err");
      const rcptErrEl = modal.querySelector("#send-rcpt-err");
      const countEl = modal.querySelector("#send-tpl-count");
      const prevEl = modal.querySelector("#send-prev");
      let original = null; // saved template text
      let maxLength = 1000;
      let valid = true;

      const phoneState = new Map(
        list.map((i) => [
          i.id,
          {
            original: i.phone || "",
            value: i.phone || "",
            normalized: i.phone || "",
            status: i.phone ? "checking" : "missing",
            reason: "",
            seq: 0,
            timer: null,
          },
        ])
      );

      function renderPhone(id) {
        const st = phoneState.get(id);
        const row = modal.querySelector(`[data-rcpt="${CSS.escape(id)}"]`);
        const badge = modal.querySelector(`[data-phone-status="${CSS.escape(id)}"]`);
        const resetPhoneBtn = modal.querySelector(`[data-phone-reset="${CSS.escape(id)}"]`);
        if (!st || !badge) return;

        if (resetPhoneBtn) resetPhoneBtn.hidden = st.value.trim() === st.original;
        const bad = ["missing", "invalid", "not_wa"].includes(st.status);
        row?.classList.toggle("err", bad);

        if (st.status === "missing") {
          badge.className = "wa-chk warn";
          badge.innerHTML = `${icon("alert")}No number — add a WhatsApp number`;
        } else if (st.status === "checking") {
          badge.className = "wa-chk checking";
          badge.innerHTML = `<span class="spin" style="width:12px;height:12px"></span>Checking WhatsApp…`;
        } else if (st.status === "ok") {
          const diff = st.normalized && st.normalized !== st.value.trim();
          badge.className = "wa-chk ok";
          badge.innerHTML = `${icon("check")}On WhatsApp${diff ? ` (${esc(st.normalized)})` : ""}`;
        } else if (st.status === "invalid") {
          badge.className = "wa-chk bad";
          badge.innerHTML = `${icon("x")}${esc(st.reason || "Invalid phone number")}`;
        } else if (st.status === "not_wa") {
          badge.className = "wa-chk bad";
          badge.innerHTML = `${icon("x")}Not on WhatsApp — enter another number`;
        } else {
          badge.className = "wa-chk warn";
          badge.innerHTML = `${icon("alert")}${esc(st.reason || "Could not verify with WhatsApp")}`;
        }
      }

      function syncGoBtn() {
        const states = [...phoneState.values()];
        const missing = states.filter((s) => s.status === "missing").length;
        const bad = states.filter((s) => s.status === "invalid" || s.status === "not_wa").length;
        const checking = states.filter((s) => s.status === "checking").length;

        if (bad) rcptErrEl.textContent = `${bad} number${bad === 1 ? " is" : "s are"} invalid or not on WhatsApp.`;
        else if (missing) rcptErrEl.textContent = `${missing} recipient${missing === 1 ? "" : "s"} need${missing === 1 ? "s" : ""} a WhatsApp number.`;
        else if (checking) rcptErrEl.textContent = "Checking WhatsApp numbers…";
        else rcptErrEl.textContent = "";

        const phoneBlocked = missing > 0 || bad > 0 || checking > 0;
        goBtn.disabled = !valid || (cfg.testMode && !cfg.testPhone) || phoneBlocked;
      }

      async function checkPhones(ids) {
        const toCheck = [];
        for (const id of ids) {
          const st = phoneState.get(id);
          if (!st) continue;
          clearTimeout(st.timer);
          const raw = st.value.trim();
          if (!raw) {
            st.seq += 1;
            st.normalized = "";
            st.status = "missing";
            st.reason = "";
            renderPhone(id);
            continue;
          }
          const mySeq = ++st.seq;
          st.status = "checking";
          st.reason = "";
          renderPhone(id);
          toCheck.push({ id, raw, mySeq });
        }
        syncGoBtn();
        if (!toCheck.length) return;

        for (let i = 0; i < toCheck.length; i += 10) {
          const chunk = toCheck.slice(i, i + 10);
          const res = await api("/api/whatsapp/check", {
            method: "POST",
            body: { phones: chunk.map((x) => x.raw) },
          });
          if (!modal.contains(goBtn)) return;

          chunk.forEach((item, idx) => {
            const st = phoneState.get(item.id);
            if (!st || st.seq !== item.mySeq) return;
            if (!res.ok) {
              st.status = "unverified";
              st.reason = res.data?.error || "Could not verify with WhatsApp";
            } else {
              const r = res.data.results?.[idx];
              if (!r || !r.valid) {
                st.normalized = "";
                st.status = "invalid";
                st.reason = r?.reason || "Invalid phone number";
              } else if (r.onWhatsApp === true) {
                st.normalized = r.phone;
                st.status = "ok";
                st.reason = "";
              } else if (r.onWhatsApp === false) {
                st.normalized = r.phone;
                st.status = "not_wa";
                st.reason = r.reason || "Not registered on WhatsApp";
              } else {
                st.normalized = r.phone;
                st.status = "unverified";
                st.reason = r.reason || "Could not verify with WhatsApp";
              }
            }
            renderPhone(item.id);
          });
          syncGoBtn();
          if (cfg.testMode && chunk.some((x) => x.id === list[0].id)) {
            loadPreview(original != null ? ta.value : null);
          }
        }
      }

      for (const i of list) renderPhone(i.id);
      syncGoBtn();
      checkPhones(list.filter((i) => i.phone).map((i) => i.id));

      modal.querySelector(".send-rlist").addEventListener("input", (e) => {
        const inp = e.target.closest("[data-phone-in]");
        if (!inp) return;
        const id = inp.dataset.phoneIn;
        const st = phoneState.get(id);
        if (!st) return;
        st.value = inp.value;
        st.normalized = "";
        clearTimeout(st.timer);
        if (!inp.value.trim()) {
          st.seq += 1;
          st.status = "missing";
          st.reason = "";
          renderPhone(id);
          syncGoBtn();
          return;
        }
        st.status = "checking";
        renderPhone(id);
        syncGoBtn();
        st.timer = setTimeout(() => checkPhones([id]), 650);
      });

      modal.querySelector(".send-rlist").addEventListener("focusout", (e) => {
        const inp = e.target.closest("[data-phone-in]");
        if (!inp) return;
        const id = inp.dataset.phoneIn;
        const st = phoneState.get(id);
        if (st?.timer) checkPhones([id]);
      });

      modal.querySelector(".send-rlist").addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const inp = e.target.closest("[data-phone-in]");
        if (!inp) return;
        e.preventDefault();
        checkPhones([inp.dataset.phoneIn]);
      });

      modal.querySelector(".send-rlist").addEventListener("click", (e) => {
        const chk = e.target.closest("[data-phone-check]");
        if (chk) {
          checkPhones([chk.dataset.phoneCheck]);
          return;
        }
        const rst = e.target.closest("[data-phone-reset]");
        if (rst) {
          const id = rst.dataset.phoneReset;
          const st = phoneState.get(id);
          const inp = modal.querySelector(`[data-phone-in="${CSS.escape(id)}"]`);
          if (!st || !inp) return;
          inp.value = st.original;
          st.value = st.original;
          st.normalized = st.original;
          checkPhones([id]);
        }
      });

      modal.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", close));
      goBtn.addEventListener("click", () => {
        if (!valid || goBtn.disabled) return;
        const text = original != null && ta.value !== original ? ta.value : null;
        const phoneOverrides = {};
        for (const i of list) {
          const st = phoneState.get(i.id);
          const chosen = st?.normalized || st?.value?.trim() || "";
          if (chosen && chosen !== st.original) phoneOverrides[i.id] = chosen;
        }
        onClose = null;
        resolve({ text, saveDefault: Boolean(text) && saveBox.checked, phoneOverrides });
      });

      // Exact message text for the first recipient, rendered by the server.
      // `text` previews edited (unsaved) text.
      let seq = 0;
      async function loadPreview(text) {
        const my = ++seq;
        const firstSt = phoneState.get(list[0].id);
        const phone = firstSt?.normalized || firstSt?.value?.trim() || null;
        const { ok, data } = await api("/api/send/preview", { method: "POST", body: { invoiceId: list[0].id, text, phone, docType } });
        if (my !== seq || !modal.contains(prevEl)) return null; // a newer request won, or the window changed
        if (ok) prevEl.textContent = data.text;
        return { ok, data };
      }

      function setValid(ok, msg = "") {
        valid = ok;
        errEl.textContent = msg;
        syncGoBtn();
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
    const type = s.docType || cfg?.docType || "invoice";
    const noun = type === "payment" ? "receipt" : "invoice";
    const current = Math.min(s.done + 1, s.total);
    let title;
    if (!fin) title = s.stopping ? `Stopping after the current ${noun}…` : `Sending ${current} of ${s.total}…`;
    else if (!s.total) title = "Stopped before sending";
    else if (s.failed && s.ok) title = `${s.ok} sent, ${s.failed} failed`;
    else if (s.failed) title = `${s.failed} failed`;
    else title = `All ${s.ok} ${noun}${s.ok === 1 ? "" : "s"} sent`;

    const failedIds = s.items.filter((i) => i.status === "failed").map((i) => i.invoiceId);
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal-h"><div><h2 style="font-size:20px">${esc(title)}</h2>
        <p>${fin ? (s.stopped ? `Stopped. ${type === "payment" ? "Payments" : "Invoices"} that weren’t attempted are still in the list.` : "Delivery ticks keep updating on the Sent invoices page.") : "Keep this window open until sending finishes."}</p></div></div>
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
             <a class="btn ghost" href="${type === "payment" ? "/sent?tab=payments" : "/sent"}">View sent ${type === "payment" ? "receipts" : "invoices"}</a>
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
      const res = await api("/api/send", {
        method: "POST",
        body: { invoiceIds: failedIds, resend: true, text: cfg?.text || null, phoneOverrides: cfg?.phoneOverrides || null, docType: type },
      });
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
        const noun = (s.docType || cfg?.docType) === "payment" ? "receipt" : "invoice";
        toast(s.failed ? `${s.ok} sent, ${s.failed} failed` : `${s.ok} ${noun}${s.ok === 1 ? "" : "s"} sent`);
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
  async function send(list, { resend = false, docType = "invoice", onDone } = {}) {
    const type = docType === "payment" ? "payment" : "invoice";
    const { ok, data: cfg } = await api("/api/send/config");
    if (!ok) return toast("Couldn’t reach the portal server");
    if (cfg.activeJob) {
      toast("A batch is already sending. Showing its progress.");
      return follow(cfg.activeJob, cfg, onDone);
    }
    const choice = await confirm(list, cfg, { resend, docType: type });
    if (!choice) return;
    const btn = modal.querySelector("[data-go]");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>Starting…';
    }
    if (choice.saveDefault) {
      const tplUrl = type === "payment" ? "/api/template/payment" : "/api/template";
      const saved = await api(tplUrl, { method: "PUT", body: { text: choice.text } });
      if (!saved.ok) toast(saved.data.error || "Couldn’t save the default message. Sending with your edit anyway.");
    }
    cfg.docType = type;
    cfg.text = choice.text; // reused if failed ones are retried
    cfg.phoneOverrides = choice.phoneOverrides;
    const res = await api("/api/send", {
      method: "POST",
      body: { invoiceIds: list.map((i) => i.id), resend, text: choice.text, phoneOverrides: choice.phoneOverrides, docType: type },
    });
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
