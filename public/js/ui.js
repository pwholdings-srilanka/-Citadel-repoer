// Shared UI helpers for every page: icon sprite, safe HTML escaping, formatting, toast.
// Exposed as window.UI. Load first (with defer) on every page.

(() => {
  // ---- Icon sprite (18px line icons, Lucide style + WhatsApp / Zoho Books marks) ----
  const SPRITE = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
 <symbol id="i-home" viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z"/></symbol>
 <symbol id="i-inbox" viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></symbol>
 <symbol id="i-sent" viewBox="0 0 24 24"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></symbol>
 <symbol id="i-plug" viewBox="0 0 24 24"><path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0ZM12 18v4"/></symbol>
 <symbol id="i-out" viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></symbol>
 <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></symbol>
 <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5"/></symbol>
 <symbol id="i-alert" viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0ZM12 9v4M12 17h.01"/></symbol>
 <symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></symbol>
 <symbol id="i-checks" viewBox="0 0 24 24"><path d="M18 7 7.5 17.5 3 13M22 7l-9 9.5-1-1"/></symbol>
 <symbol id="i-x" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></symbol>
 <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></symbol>
 <symbol id="i-edit" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></symbol>
 <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></symbol>
 <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></symbol>
 <symbol id="i-lock" viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></symbol>
 <symbol id="i-file" viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/></symbol>
 <symbol id="i-book" viewBox="0 0 60 62"><g stroke-width="4"><path d="M8 5h32c16 0 16 23 0 23H8Z"/><path d="M8 32h32c16 0 16 23 0 23H8Z"/><circle cx="23" cy="16.5" r="4"/><circle cx="38" cy="43.5" r="4"/></g></symbol>
 <symbol id="i-wa" viewBox="0 0 24 24"><path d="M20.5 3.4A11.8 11.8 0 0 0 12 0C5.5 0 .1 5.3.1 11.9c0 2.1.6 4.1 1.6 5.9L0 24l6.3-1.7a11.9 11.9 0 0 0 5.7 1.5c6.6 0 11.9-5.3 11.9-11.9 0-3.2-1.2-6.2-3.4-8.5ZM12 21.8a9.9 9.9 0 0 1-5-1.4l-.4-.2-3.7 1 1-3.6-.2-.4a9.9 9.9 0 0 1-1.5-5.3C2.2 6.5 6.6 2.1 12 2.1a9.8 9.8 0 0 1 9.9 9.9c0 5.4-4.4 9.8-9.9 9.8Zm5.4-7.4c-.3-.1-1.8-.9-2-1-.3-.1-.5-.1-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1-.3-.1-1.3-.5-2.4-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.6l.4-.5c.2-.2.2-.3.3-.5.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.1.2 2.1 3.2 5.1 4.5.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.1-.3-.2-.6-.3Z"/></symbol>
</svg>`;
  document.body.insertAdjacentHTML("afterbegin", SPRITE);

  const icon = (name, cls = "") => `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  // Escape any text from Zoho / WhatsApp before putting it into HTML.
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const lkr = (n) => "LKR " + Number(n || 0).toLocaleString("en-US");
  // "LKR 24,500.00" (2 decimals only when needed: "LKR 24,500")
  const money = (n, currency = "LKR") => {
    const v = Number(n || 0);
    const decimals = Number.isInteger(v) ? 0 : 2;
    return `${currency} ${v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: 2 })}`;
  };
  // "10 Dec 2026" from "2026-12-10"
  const fmtDay = (ymd) => (ymd ? new Date(`${ymd}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
  const fmtDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const fmtTime = (d) => new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  function toast(text) {
    let el = document.getElementById("toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast";
      el.className = "toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  const emptyBox = (iconName, title, text, actionHtml = "") =>
    `<div class="empty"><div class="art">${icon(iconName)}</div><h2>${esc(title)}</h2><p>${esc(text)}</p>${actionHtml}</div>`;

  // Confirmation dialog. Resolves true (confirmed) or false (cancelled / Esc / backdrop).
  function confirmDialog({ title, text, confirmLabel = "Confirm", danger = false }) {
    return new Promise((resolve) => {
      const scrim = document.createElement("div");
      scrim.className = "scrim open";
      scrim.setAttribute("role", "dialog");
      scrim.setAttribute("aria-modal", "true");
      scrim.innerHTML = `
        <div class="modal narrow">
          <div class="modal-h"><div><h2 style="font-size:20px">${esc(title)}</h2><p>${esc(text)}</p></div></div>
          <div class="modal-f">
            <button class="btn ghost" data-r="0">Cancel</button>
            <button class="btn ${danger ? "danger-solid" : "primary"}" data-r="1">${esc(confirmLabel)}</button>
          </div>
        </div>`;
      const previous = document.activeElement;
      const close = (result) => {
        document.removeEventListener("keydown", onKey);
        scrim.remove();
        previous?.focus?.();
        resolve(result);
      };
      const onKey = (e) => e.key === "Escape" && close(false);
      scrim.addEventListener("click", (e) => {
        if (e.target === scrim) return close(false);
        const b = e.target.closest("[data-r]");
        if (b) close(b.dataset.r === "1");
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(scrim);
      scrim.querySelector('[data-r="0"]').focus();
    });
  }

  // Put a spinner + verb on a button while `work` runs; restores it afterwards.
  async function busy(button, label, work) {
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spin"></span>${esc(label)}`;
    try {
      return await work();
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  // Fetch JSON from the portal API. Redirects to login if the session ended.
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, {
      method,
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      location.href = "/login";
      throw new Error("Session ended");
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  // "26 Nov 2026, 10:12 AM"
  const fmtDateTime = (d) => (d ? `${fmtDate(d)}, ${fmtTime(d)}` : "");

  // "4 min ago", "2 hours ago", or a date for anything older than a day
  function ago(d) {
    if (!d) return "";
    const mins = Math.round((Date.now() - new Date(d)) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
    return fmtDateTime(d);
  }

  const errBanner = (title, text, actionsHtml = "") =>
    `<div class="banner err">${icon("alert")}<div><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ""}</div>${actionsHtml ? `<div class="acts">${actionsHtml}</div>` : ""}</div>`;
  const warnBanner = (title, text, actionsHtml = "") =>
    `<div class="banner warn">${icon("alert")}<div><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ""}</div>${actionsHtml ? `<div class="acts">${actionsHtml}</div>` : ""}</div>`;

  window.UI = { money, fmtDay, errBanner, warnBanner, icon, esc, lkr, fmtDate, fmtTime, fmtDateTime, ago, toast, emptyBox, confirmDialog, busy, api };
})();
