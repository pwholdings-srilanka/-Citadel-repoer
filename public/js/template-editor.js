// Settings: WhatsApp message template editor with insert buttons and a live preview.
// The preview uses the latest real unpaid invoice from Zoho Books (no sample data).

(() => {
  const { icon, esc, toast, busy, api, fmtDateTime } = window.UI;
  const card = document.getElementById("template-card");

  let saved = ""; // text as stored on the server
  let variables = {};
  let defaultText = "";
  let maxLength = 1000;
  let example = null; // { invoiceNumber, values } or null
  let exampleReason = "";

  card.innerHTML = `
    <div class="svc-h" style="margin-bottom:14px">
      <div style="flex:1"><h2>Message template</h2><span class="muted">Sent with every invoice PDF. Click a field to insert it.</span></div>
    </div>
    <div style="display:grid;gap:10px"><span class="sk" style="height:150px"></span><span class="sk" style="width:50%"></span></div>`;

  function unknownVars(text) {
    return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((v) => !(v in variables)))];
  }

  // Build the preview safely: plain text nodes, with {fields} either filled in or highlighted
  function renderPreview(text, target) {
    target.textContent = "";
    let last = 0;
    for (const m of text.matchAll(/\{(\w+)\}/g)) {
      target.append(text.slice(last, m.index));
      const key = m[1];
      if (example && key in example.values && example.values[key]) {
        target.append(example.values[key]);
      } else {
        const span = document.createElement("span");
        span.className = "ph";
        span.textContent = `{${key}}`;
        target.append(span);
      }
      last = m.index + m[0].length;
    }
    target.append(text.slice(last));
  }

  function draw(updatedAt) {
    card.innerHTML = `
      <div class="svc-h" style="margin-bottom:14px">
        <div style="flex:1"><h2>Message template</h2><span class="muted">Sent with every invoice PDF. Click a field to insert it.</span></div>
      </div>
      <div class="send-grid">
        <div>
          <label class="label" for="tpl">Message</label>
          <textarea class="tpl" id="tpl" maxlength="${maxLength + 200}" spellcheck="true"></textarea>
          <div class="tpl-meta"><span id="tpl-status"></span><span id="tpl-count"></span></div>
          <div class="vars">
            ${Object.entries(variables)
              .map(([k, desc]) => `<button class="var" type="button" data-var="${esc(k)}" title="${esc(desc)}">{${esc(k)}}</button>`)
              .join("")}
          </div>
          <div class="svc-acts">
            <button class="btn primary" id="tpl-save" type="button">Save template</button>
            <button class="btn ghost" id="tpl-reset" type="button">Use default text</button>
          </div>
          <p class="muted" style="font-size:13px;margin:12px 0 0" id="tpl-updated"></p>
        </div>
        <div>
          <p class="label">Preview</p>
          <div class="wa-prev">
            <div class="bubble">
              <div class="doc"><span class="pdf">PDF</span><div><b style="font-size:13px" id="prev-file">${
                example ? `${esc(example.invoiceNumber)}.pdf` : "Invoice.pdf"
              }</b><small>Invoice from Zoho Books</small></div></div>
              <p class="text" id="prev-text"></p>
              <div class="meta" id="prev-time"></div>
            </div>
          </div>
          <p class="prev-note">${
            example
              ? `Filled in with your latest unpaid invoice, ${esc(example.invoiceNumber)}.`
              : `${esc(exampleReason || "Connect Zoho Books to preview with a real invoice.")} Fields are shown as {placeholders}.`
          }</p>
        </div>
      </div>`;

    const ta = card.querySelector("#tpl");
    ta.value = saved;
    card.querySelector("#prev-time").textContent = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    setUpdated(updatedAt);
    ta.addEventListener("input", refresh);
    refresh();
  }

  function setUpdated(updatedAt) {
    card.querySelector("#tpl-updated").textContent = updatedAt
      ? `Last saved ${fmtDateTime(updatedAt)}.`
      : "Using the default message. Edit and save to change it.";
  }

  function refresh() {
    const ta = card.querySelector("#tpl");
    const text = ta.value;
    const unknown = unknownVars(text);
    const tooLong = text.length > maxLength;
    const empty = !text.trim();
    const dirty = text !== saved;

    renderPreview(text, card.querySelector("#prev-text"));

    const count = card.querySelector("#tpl-count");
    count.textContent = `${text.length} / ${maxLength}`;
    count.className = tooLong ? "over" : "";

    const statusEl = card.querySelector("#tpl-status");
    let problem = "";
    if (empty) problem = "The message can’t be empty.";
    else if (tooLong) problem = "The message is too long.";
    else if (unknown.length) problem = `Unknown field${unknown.length > 1 ? "s" : ""}: ${unknown.map((v) => `{${v}}`).join(", ")}`;
    statusEl.textContent = problem || (dirty ? "Unsaved changes" : "Saved");
    statusEl.className = problem ? "over" : "";

    card.querySelector("#tpl-save").disabled = !dirty || Boolean(problem);
  }

  card.addEventListener("click", async (e) => {
    const ta = card.querySelector("#tpl");
    if (!ta) return;

    const v = e.target.closest("[data-var]");
    if (v) {
      ta.focus();
      ta.setRangeText(`{${v.dataset.var}}`, ta.selectionStart, ta.selectionEnd, "end");
      refresh();
      return;
    }

    if (e.target.closest("#tpl-reset")) {
      ta.value = defaultText;
      ta.focus();
      refresh();
      return;
    }

    const saveBtn = e.target.closest("#tpl-save");
    if (saveBtn) {
      const text = ta.value;
      const { ok, data } = await busy(saveBtn, "Saving…", () => api("/api/template", { method: "PUT", body: { text } }));
      if (!ok) {
        toast(data.error || "Couldn’t save the template");
        return refresh();
      }
      saved = data.text;
      setUpdated(data.updatedAt);
      refresh();
      toast("Template saved");
    }
  });

  // Warn before leaving with unsaved edits
  window.addEventListener("beforeunload", (e) => {
    const ta = card.querySelector("#tpl");
    if (ta && ta.value !== saved) e.preventDefault();
  });

  (async () => {
    const [tpl, ex] = await Promise.all([
      api("/api/template"),
      api("/api/template/example").catch(() => ({ data: {} })),
    ]);
    if (!tpl.ok) {
      card.innerHTML = `<div class="banner err">${icon("alert")}<div><b>Couldn’t load the message template</b></div></div>`;
      return;
    }
    saved = tpl.data.text;
    variables = tpl.data.variables;
    defaultText = tpl.data.defaultText;
    maxLength = tpl.data.maxLength;
    example = ex.data?.example || null;
    exampleReason = ex.data?.reason || "";
    draw(tpl.data.updatedAt);
  })();
})();
