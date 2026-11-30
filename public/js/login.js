// Login page: 6-digit passcode boxes, verified with POST /login (JSON).

(() => {
  const { icon } = window.UI;
  const form = document.getElementById("login-form");
  const box = document.getElementById("otp");
  const inputs = [...box.querySelectorAll("input")];
  const msg = document.getElementById("msg");
  const btn = document.getElementById("login-btn");
  const BTN_LABEL = `${icon("lock")}Unlock portal`;
  let busy = false;

  btn.innerHTML = BTN_LABEL;

  const code = () => inputs.map((i) => i.value).join("");
  const focusAt = (i) => inputs[Math.max(0, Math.min(i, inputs.length - 1))].focus();

  function clearError() {
    box.classList.remove("bad");
    msg.textContent = "";
  }

  function showError(text) {
    msg.textContent = text;
    // restart the shake animation
    box.classList.remove("bad");
    void box.offsetWidth;
    box.classList.add("bad");
    inputs.forEach((i) => (i.value = ""));
    focusAt(0);
  }

  // Put digits into the boxes starting at `start`; submit when all six are filled.
  function fillFrom(start, digits) {
    let i = start;
    for (const d of digits) {
      if (i >= inputs.length) break;
      inputs[i++].value = d;
    }
    focusAt(i);
    if (code().length === 6) submit();
  }

  async function submit() {
    if (busy) return;
    const value = code();
    if (!/^\d{6}$/.test(value)) {
      msg.textContent = "Enter all 6 digits.";
      focusAt(inputs.findIndex((i) => !i.value));
      return;
    }

    busy = true;
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>Checking…';

    try {
      const res = await fetch("/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ passcode: value }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.ok) {
        location.href = "/";
        return;
      }

      if (data.error === "locked") {
        showError(`Too many wrong attempts. Try again in ${data.minutes} minute${data.minutes === 1 ? "" : "s"}.`);
      } else if (data.error === "invalid") {
        const left = data.attemptsLeft;
        showError(`Incorrect passcode. ${left} attempt${left === 1 ? "" : "s"} left before a 15-minute lockout.`);
      } else {
        showError("Something went wrong. Please try again.");
      }
    } catch {
      showError("Can't reach the portal server. Check the connection and try again.");
    }

    busy = false;
    btn.disabled = false;
    btn.innerHTML = BTN_LABEL;
  }

  inputs.forEach((el, i) => {
    el.addEventListener("input", () => {
      clearError();
      const digits = el.value.replace(/\D/g, "");
      el.value = "";
      if (digits) fillFrom(i, digits.split(""));
    });

    el.addEventListener("keydown", (e) => {
      if (e.key === "Backspace") {
        e.preventDefault();
        clearError();
        if (el.value) el.value = "";
        else if (i > 0) {
          inputs[i - 1].value = "";
          focusAt(i - 1);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        focusAt(i - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        focusAt(i + 1);
      }
    });

    el.addEventListener("paste", (e) => {
      const digits = (e.clipboardData.getData("text") || "").replace(/\D/g, "");
      if (!digits) return;
      e.preventDefault();
      clearError();
      if (digits.length >= 6) {
        inputs.forEach((x) => (x.value = ""));
        fillFrom(0, digits.slice(0, 6).split(""));
      } else {
        fillFrom(i, digits.split(""));
      }
    });

    el.addEventListener("focus", () => el.select());
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });

  focusAt(0);
})();
