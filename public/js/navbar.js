// <app-navbar active="dashboard" wa-status="connected|connecting|disconnected" unsent="12">
// Reusable navbar. Renders into light DOM so it uses app.css. Needs ui.js loaded first.
// Polls /api/whatsapp/status every 10 s and updates wa-status itself.

(() => {
  const { icon, esc } = window.UI;

  const LINKS = [
    ["dashboard", "/", "Dashboard", "home"],
    ["unsent", "/unsent", "Unsent invoices", "inbox"],
    ["sent", "/sent", "Sent invoices", "sent"],
    ["settings", "/settings", "Settings", "plug"],
  ];

  const BADGES = {
    connected: '<span class="pill ok live"><i></i>WhatsApp connected</span>',
    connecting: '<span class="pill warn"><span class="spin" style="width:10px;height:10px"></span>Connecting</span>',
    disconnected: '<span class="pill err"><i></i>WhatsApp offline</span>',
  };

  const POLL_MS = 10000;

  class AppNavbar extends HTMLElement {
    static get observedAttributes() {
      return ["active", "wa-status", "unsent"];
    }

    connectedCallback() {
      this.render();
      this.pollStatus();
      // Unsent badge from the server cache (pages that load invoices update it too)
      if (!this.hasAttribute("unsent")) {
        fetch("/api/invoices/unsent-count", { headers: { Accept: "application/json" } })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => d && d.count && !this.hasAttribute("unsent") && this.setAttribute("unsent", d.count))
          .catch(() => {});
      }
      this._timer = setInterval(() => this.pollStatus(), POLL_MS);
    }

    disconnectedCallback() {
      clearInterval(this._timer);
    }

    attributeChangedCallback() {
      if (this.isConnected) this.render();
    }

    async pollStatus() {
      try {
        const res = await fetch("/api/whatsapp/status", { headers: { Accept: "application/json" } });
        if (res.status === 401) return (location.href = "/login"); // session expired
        if (!res.ok) return;
        const { status } = await res.json();
        if (BADGES[status] && status !== this.getAttribute("wa-status")) this.setAttribute("wa-status", status);
      } catch {
        // network blip: keep last known status
      }
    }

    render() {
      const active = this.getAttribute("active");
      const wa = this.getAttribute("wa-status") || "disconnected";
      const unsent = this.getAttribute("unsent");
      const wasOpen = this.querySelector(".nav-links.open") !== null;

      this.innerHTML = `
        <nav class="nav">
          <a class="nav-brand" href="/">
            <img src="/img/citadel-icon.png" alt="Citadel Residences">
            <span>WhatsApp<br>Invoice Portal</span>
          </a>
          <div class="nav-links${wasOpen ? " open" : ""}">
            ${LINKS.map(
              ([key, href, label, ic]) => `
              <a href="${href}"${active === key ? ' aria-current="page"' : ""}>
                ${icon(ic)}${label}${key === "unsent" && unsent ? `<span class="count">${esc(unsent)}</span>` : ""}
              </a>`
            ).join("")}
          </div>
          <div class="nav-right">
            <a class="nav-status" href="/settings" title="WhatsApp connection">${BADGES[wa] || BADGES.disconnected}</a>
            <form method="POST" action="/logout">
              <button class="btn ghost sm" type="submit">${icon("out")}<span class="logout-txt">Log out</span></button>
            </form>
            <button class="icon-btn menu-btn" type="button" aria-label="Menu" aria-expanded="${wasOpen}">${icon("menu")}</button>
          </div>
        </nav>`;

      const btn = this.querySelector(".menu-btn");
      btn.addEventListener("click", () => {
        const open = this.querySelector(".nav-links").classList.toggle("open");
        btn.setAttribute("aria-expanded", String(open));
      });
    }
  }

  if (!customElements.get("app-navbar")) customElements.define("app-navbar", AppNavbar);
})();
