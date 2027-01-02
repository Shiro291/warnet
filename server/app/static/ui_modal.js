/* Custom themed modal dialogs (replaces native browser alert/confirm/prompt) + double-submit lock helpers.
   Zero dependencies, matches Premium Gaming dark glass UI/UX tokens, works on desktop, mobile, and TV remote. */
"use strict";

(function () {
  if (window.__pgUiModalLoaded) return;
  window.__pgUiModalLoaded = true;

  function injectStyle() {
    if (document.getElementById("pg-uimodal-style")) return;
    const s = document.createElement("style");
    s.id = "pg-uimodal-style";
    s.textContent = `
      .pg-um-back{position:fixed;inset:0;z-index:99990;background:rgba(4,6,12,.76);backdrop-filter:blur(7px);display:flex;align-items:center;justify-content:center;padding:16px;animation:pgUmFade .14s ease}
      .pg-um-card{width:100%;max-width:440px;background:linear-gradient(180deg,#141926 0%,#0f131d 100%);border:1px solid #2d364d;border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.68),0 0 0 1px rgba(14,165,233,.08);color:#f1f4f9;font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif;overflow:hidden;animation:pgUmPop .16s ease}
      .pg-um-head{display:flex;align-items:center;gap:10px;padding:16px 18px 10px}
      .pg-um-icon{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-weight:700;font-size:15px}
      .pg-um-icon.info{background:rgba(14,165,233,.15);color:#38bdf8;border:1px solid rgba(14,165,233,.3)}
      .pg-um-icon.ok{background:rgba(34,197,94,.14);color:#4ade80;border:1px solid rgba(34,197,94,.3)}
      .pg-um-icon.warn{background:rgba(245,158,11,.14);color:#fbbf24;border:1px solid rgba(245,158,11,.3)}
      .pg-um-icon.danger{background:rgba(239,68,68,.15);color:#f87171;border:1px solid rgba(239,68,68,.35)}
      .pg-um-title{font:700 15.5px/1.3 "Plus Jakarta Sans",system-ui,sans-serif;color:#f1f4f9;margin:0;flex:1}
      .pg-um-x{background:transparent;border:1px solid transparent;color:#8e99b0;width:32px;height:32px;min-height:32px;border-radius:8px;padding:0;font-size:18px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}
      .pg-um-x:hover{background:#1e2536;color:#f1f4f9;border-color:#2d364d}
      .pg-um-body{padding:2px 18px 16px;font-size:13.5px;line-height:1.55;color:#c7d0e0;white-space:pre-line}
      .pg-um-field{margin-top:12px}
      .pg-um-field label{display:block;font-size:12px;font-weight:600;color:#9aa5ba;margin:0 0 5px}
      .pg-um-field input,.pg-um-field select,.pg-um-field textarea{width:100%;min-height:40px;padding:9px 12px;background:#080a0f;border:1px solid #333d57;border-radius:9px;color:#f1f4f9;font:400 13.5px/1.4 "Plus Jakarta Sans",system-ui,sans-serif;box-sizing:border-box}
      .pg-um-field textarea{min-height:76px;resize:vertical}
      .pg-um-field input:focus,.pg-um-field select:focus,.pg-um-field textarea:focus{outline:none;border-color:#0ea5e9;box-shadow:0 0 0 3px rgba(14,165,233,.2)}
      .pg-um-prev{margin-top:10px;padding:9px 12px;border-radius:9px;background:rgba(14,165,233,.09);border:1px solid rgba(14,165,233,.24);font-size:12.5px;color:#bae6fd;line-height:1.45}
      .pg-um-prev.err{background:rgba(239,68,68,.1);border-color:rgba(239,68,68,.3);color:#fecaca}
      .pg-um-err{margin-top:8px;font-size:12px;color:#f87171;font-weight:500}
      .pg-um-foot{display:flex;gap:8px;justify-content:flex-end;padding:12px 18px 16px;border-top:1px solid #202738;background:rgba(8,10,15,.45)}
      .pg-um-btn{min-height:38px;padding:8px 16px;border-radius:9px;font:600 13px/1 "Plus Jakarta Sans",system-ui,sans-serif;cursor:pointer;border:1px solid #333d57;background:#171c2a;color:#e5e9f2;transition:background .14s ease,border-color .14s ease,opacity .14s ease}
      .pg-um-btn:hover{background:#22293d;border-color:#455170}
      .pg-um-btn.primary{background:#0ea5e9;border-color:#0ea5e9;color:#04121d}
      .pg-um-btn.primary:hover{background:#38bdf8;border-color:#38bdf8}
      .pg-um-btn.danger{background:#ef4444;border-color:#ef4444;color:#fff}
      .pg-um-btn.danger:hover{background:#f87171;border-color:#f87171}
      .pg-um-btn[disabled]{opacity:.65;cursor:wait}
      .pg-busy-back{position:fixed;inset:0;z-index:99995;background:rgba(4,6,12,.58);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;animation:pgUmFade .12s ease}
      .pg-busy-card{display:flex;align-items:center;gap:14px;padding:16px 22px;background:linear-gradient(180deg,#151b2a 0%,#0f131f 100%);border:1px solid rgba(14,165,233,.45);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.65);color:#f1f4f9;font:600 14px/1.35 "Plus Jakarta Sans",system-ui,sans-serif;max-width:340px}
      .pg-busy-spin{width:22px;height:22px;border-radius:50%;border:2.5px solid rgba(56,189,248,.22);border-top-color:#38bdf8;flex-shrink:0;animation:pgSpin .7s linear infinite}
      .pg-busy-sub{display:block;font:400 12px/1.35 "Plus Jakarta Sans",system-ui,sans-serif;color:#9aa5ba;margin-top:2px}
      .pg-btn-spin{display:inline-block;width:12px;height:12px;margin-right:6px;vertical-align:-2px;border-radius:50%;border:2px solid currentColor;border-top-color:transparent;animation:pgSpin .7s linear infinite}
      @keyframes pgSpin{to{transform:rotate(360deg)}}
      @keyframes pgUmFade{from{opacity:0}to{opacity:1}}
      @keyframes pgUmPop{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
      @media(max-width:480px){.pg-um-foot{flex-direction:column-reverse}.pg-um-btn{width:100%;min-height:42px}}
    `;
    document.head.appendChild(s);
  }

  function escHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function iconChar(tone) {
    if (tone === "ok") return "OK";
    if (tone === "warn") return "!";
    if (tone === "danger") return "!";
    return "i";
  }

  function openDialog(cfg) {
    injectStyle();
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const tone = cfg.tone || (cfg.danger ? "danger" : "info");
      const back = document.createElement("div");
      back.className = "pg-um-back";
      back.setAttribute("role", "dialog");
      back.setAttribute("aria-modal", "true");

      const fields = Array.isArray(cfg.fields) ? cfg.fields : [];
      const fieldsHtml = fields.map((f, idx) => {
        const fid = `pg-um-f-${idx}`;
        const label = f.label ? `<label for="${fid}">${escHtml(f.label)}</label>` : "";
        let ctrl = "";
        if (f.type === "select") {
          const opts = (f.options || []).map(o => `<option value="${escHtml(o.value)}" ${String(o.value) === String(f.value ?? "") ? "selected" : ""}>${escHtml(o.label)}</option>`).join("");
          ctrl = `<select id="${fid}" data-name="${escHtml(f.name)}">${opts}</select>`;
        } else if (f.type === "textarea") {
          ctrl = `<textarea id="${fid}" data-name="${escHtml(f.name)}" placeholder="${escHtml(f.placeholder || "")}">${escHtml(f.value ?? "")}</textarea>`;
        } else {
          const attrs = [
            `type="${escHtml(f.type || "text")}"`,
            `id="${fid}"`,
            `data-name="${escHtml(f.name)}"`,
            `value="${escHtml(f.value ?? "")}"`,
            f.placeholder ? `placeholder="${escHtml(f.placeholder)}"` : "",
            f.min !== undefined ? `min="${escHtml(f.min)}"` : "",
            f.max !== undefined ? `max="${escHtml(f.max)}"` : "",
            f.step !== undefined ? `step="${escHtml(f.step)}"` : "",
            f.inputmode ? `inputmode="${escHtml(f.inputmode)}"` : "",
            f.autocomplete ? `autocomplete="${escHtml(f.autocomplete)}"` : "",
          ].filter(Boolean).join(" ");
          ctrl = `<input ${attrs}>`;
        }
        return `<div class="pg-um-field">${label}${ctrl}</div>`;
      }).join("");

      const cancelBtnHtml = cfg.showCancel
        ? `<button type="button" class="pg-um-btn" data-um-act="cancel">${escHtml(cfg.cancelText || "Batal")}</button>`
        : "";
      const okCls = cfg.danger ? "danger" : "primary";
      back.innerHTML = `
        <div class="pg-um-card">
          <div class="pg-um-head">
            <div class="pg-um-icon ${tone}">${iconChar(tone)}</div>
            <h3 class="pg-um-title">${escHtml(cfg.title || "Premium Gaming")}</h3>
            <button type="button" class="pg-um-x" data-um-act="cancel" aria-label="Tutup">&times;</button>
          </div>
          <div class="pg-um-body">
            ${cfg.message ? `<div>${escHtml(cfg.message)}</div>` : ""}
            ${fieldsHtml}
            <div class="pg-um-prev" hidden></div>
            <div class="pg-um-err" hidden></div>
          </div>
          <div class="pg-um-foot">
            ${cancelBtnHtml}
            <button type="button" class="pg-um-btn ${okCls}" data-um-act="ok">${escHtml(cfg.okText || "OK")}</button>
          </div>
        </div>`;

      document.body.appendChild(back);
      const prevBox = back.querySelector(".pg-um-prev");
      const errBox = back.querySelector(".pg-um-err");
      const okBtn = back.querySelector('[data-um-act="ok"]');
      const cancelBtns = back.querySelectorAll('[data-um-act="cancel"]');
      const inputs = Array.from(back.querySelectorAll("[data-name]"));

      const readValues = () => {
        const out = {};
        inputs.forEach(el => { out[el.dataset.name] = el.value; });
        return out;
      };

      const updatePreview = () => {
        if (!cfg.previewFn) return;
        const res = cfg.previewFn(readValues());
        if (!res) { prevBox.hidden = true; return; }
        prevBox.hidden = false;
        if (typeof res === "string") {
          prevBox.className = "pg-um-prev";
          prevBox.textContent = res;
        } else {
          prevBox.className = res.error ? "pg-um-prev err" : "pg-um-prev";
          prevBox.textContent = res.text || "";
        }
      };
      inputs.forEach(el => {
        el.addEventListener("input", () => { errBox.hidden = true; updatePreview(); });
        el.addEventListener("change", () => { errBox.hidden = true; updatePreview(); });
      });
      updatePreview();

      let closed = false;
      const close = (val) => {
        if (closed) return;
        closed = true;
        document.removeEventListener("keydown", onKey, true);
        back.remove();
        if (prevFocus && typeof prevFocus.focus === "function") {
          try { prevFocus.focus(); } catch (e) {}
        }
        resolve(val);
      };

      const submit = () => {
        const vals = readValues();
        if (cfg.validateFn) {
          const msg = cfg.validateFn(vals);
          if (msg) {
            errBox.hidden = false;
            errBox.textContent = msg;
            return;
          }
        }
        close(cfg.onSubmit ? cfg.onSubmit(vals) : vals);
      };

      okBtn.onclick = submit;
      cancelBtns.forEach(b => { b.onclick = () => close(cfg.cancelValue); });
      back.addEventListener("mousedown", (e) => {
        if (e.target === back && cfg.allowBackdropClose !== false) close(cfg.cancelValue);
      });

      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          close(cfg.cancelValue);
        } else if (e.key === "Tab") {
          const focusables = Array.from(back.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter(el => el.offsetParent !== null);
          if (!focusables.length) return;
          const first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        } else if (e.key === "Enter" && (!e.target || e.target.tagName !== "TEXTAREA")) {
          e.preventDefault(); e.stopPropagation();
          submit();
        }
      };
      document.addEventListener("keydown", onKey, true);

      setTimeout(() => {
        if (inputs.length) {
          inputs[0].focus();
          if (typeof inputs[0].select === "function" && inputs[0].tagName === "INPUT") inputs[0].select();
        } else {
          okBtn.focus();
        }
      }, 20);
    });
  }

  window.uiAlert = function (message, opts) {
    opts = opts || {};
    return openDialog({
      title: opts.title || "Informasi",
      message: String(message == null ? "" : message),
      tone: opts.tone || "info",
      okText: opts.okText || "Mengerti",
      showCancel: false,
      cancelValue: undefined,
      onSubmit: () => undefined,
    });
  };

  window.uiConfirm = function (message, opts) {
    opts = opts || {};
    return openDialog({
      title: opts.title || (opts.danger ? "Konfirmasi Hapus / Akhiri" : "Konfirmasi"),
      message: String(message == null ? "" : message),
      tone: opts.tone || (opts.danger ? "danger" : "warn"),
      danger: !!opts.danger,
      okText: opts.okText || (opts.danger ? "Ya, Lanjutkan" : "Ya"),
      cancelText: opts.cancelText || "Batal",
      showCancel: true,
      cancelValue: false,
      onSubmit: () => true,
    });
  };

  window.uiPrompt = function (message, defaultValue, opts) {
    opts = opts || {};
    const fieldType = opts.inputType || opts.type || "text";
    return openDialog({
      title: opts.title || "Input Data",
      message: String(message == null ? "" : message),
      tone: opts.tone || "info",
      okText: opts.okText || "Simpan",
      cancelText: opts.cancelText || "Batal",
      showCancel: true,
      cancelValue: null,
      fields: [{
        name: "value",
        label: opts.label || "",
        type: fieldType,
        value: defaultValue == null ? "" : String(defaultValue),
        placeholder: opts.placeholder || "",
        min: opts.min, max: opts.max, step: opts.step,
        inputmode: opts.inputmode,
        autocomplete: opts.autocomplete || "off",
      }],
      previewFn: opts.previewFn ? (v) => opts.previewFn(v.value) : null,
      validateFn: (v) => {
        const val = String(v.value == null ? "" : v.value);
        if (opts.required && !val.trim()) return opts.requiredMessage || "Kolom ini wajib diisi.";
        if (opts.minLength && val.length < opts.minLength) return `Minimal ${opts.minLength} karakter.`;
        if (opts.validate) return opts.validate(val);
        return "";
      },
      onSubmit: (v) => v.value,
    });
  };

  window.uiFormModal = function (opts) {
    opts = opts || {};
    return openDialog({
      title: opts.title || "Formulir",
      message: opts.message || "",
      tone: opts.tone || "info",
      danger: !!opts.danger,
      okText: opts.okText || "Simpan",
      cancelText: opts.cancelText || "Batal",
      showCancel: true,
      cancelValue: null,
      fields: opts.fields || [],
      previewFn: opts.previewFn || null,
      validateFn: opts.validateFn || null,
      onSubmit: (v) => v,
    });
  };

  window.uiGenReqId = function () {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "req-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  };

  let activeBusyCount = 0;
  window.uiWithBusyOverlay = async function (label, fn, subText) {
    injectStyle();
    activeBusyCount++;
    let ov = document.getElementById("pg-busy-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "pg-busy-overlay";
      ov.className = "pg-busy-back";
      ov.setAttribute("role", "status");
      ov.setAttribute("aria-live", "polite");
      ov.innerHTML = `<div class="pg-busy-card"><div class="pg-busy-spin" aria-hidden="true"></div><div><span id="pg-busy-txt"></span><span class="pg-busy-sub" id="pg-busy-sub"></span></div></div>`;
      document.body.appendChild(ov);
    }
    const setText = (main, sub) => {
      const m = document.getElementById("pg-busy-txt");
      const s = document.getElementById("pg-busy-sub");
      if (m && main != null) m.textContent = String(main);
      if (s && sub !== undefined) s.textContent = String(sub || "");
    };
    setText(label || "Memproses...", subText !== undefined ? subText : "Mohon tunggu, jangan klik dua kali.");
    try {
      return await fn(setText);
    } finally {
      activeBusyCount = Math.max(0, activeBusyCount - 1);
      if (activeBusyCount === 0) {
        const cur = document.getElementById("pg-busy-overlay");
        if (cur) cur.remove();
      }
    }
  };

  window.uiWithLock = async function (btn, fn, busyLabel) {
    if (!btn) return fn();
    if (btn.dataset.pgBusy === "1" || btn.disabled) return;
    btn.dataset.pgBusy = "1";
    const origDisabled = btn.disabled;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    if (busyLabel) {
      btn.innerHTML = `<span class="pg-btn-spin" aria-hidden="true"></span>${escHtml(busyLabel)}`;
    }
    try {
      return await fn();
    } finally {
      btn.dataset.pgBusy = "";
      if (btn.isConnected) {
        btn.disabled = origDisabled;
        if (busyLabel) btn.innerHTML = origHtml;
      }
    }
  };
})();
