"use strict";
(() => {
  // Открыли по http — сразу уходим на https: пароль вводится только на защищённой странице. Сайт и сам перенаправляет,
  // но у своего домена это включается не сразу, а эта строка действует всегда (на Mac при местном просмотре — нет).
  if (location.protocol === "http:" && !["localhost", "127.0.0.1"].includes(location.hostname)) {
    location.replace("https://" + location.host + location.pathname + location.search);
    return;
  }
  const CFG = window.MP_CONFIG, KEY = "mp_session", MSG = "mp_login_message";
  const root = document.getElementById("app");
  let session = null, renewing = null;

  const el = (tag, attrs, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    node.append(...kids);
    return node;
  };
  const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } };
  const keep = (data) => {
    session = { access: data.access_token, refresh: data.refresh_token, until: Date.now() / 1000 + (data.expires_in || 3600) };
    localStorage.setItem(KEY, JSON.stringify(session));
  };
  const fresh = () => session.until - Date.now() / 1000 > 90;

  async function auth(path, body) {
    const r = await fetch(CFG.url + "/auth/v1/" + path, { method: "POST",
      headers: { apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.msg || data.error_description || "ошибка " + r.status), { status: r.status });
    return data;
  }

  async function token() {
    if (!session) throw Object.assign(new Error("нет входа"), { auth: true });
    if (fresh()) return session.access;
    const other = stored();
    if (other && other.until > session.until) session = other;
    if (fresh()) return session.access;
    if (!renewing) {
      renewing = auth("token?grant_type=refresh_token", { refresh_token: session.refresh }).then(keep, (e) => {
        const again = stored();
        if (again && session && again.until > session.until) { session = again; return; }
        throw Object.assign(e, { auth: !!e.status });
      }).finally(() => { renewing = null; });
    }
    await renewing;
    return session.access;
  }

  async function signOut(message) {
    const old = session;
    session = null;
    localStorage.removeItem(KEY);
    if (message) sessionStorage.setItem(MSG, message);
    if (old) {
      try {
        await Promise.race([new Promise((done) => setTimeout(done, 2500)),
          fetch(CFG.url + "/auth/v1/logout?scope=local", { method: "POST", keepalive: true,
            headers: { apikey: CFG.key, Authorization: "Bearer " + old.access } })]);
      } catch (e) { /* связи нет — вход забыт в браузере */ }
    }
    location.reload();
  }

  function showLogin(message) {
    const email = el("input", { type: "email", autocomplete: "username" });
    const pass = el("input", { type: "password", autocomplete: "current-password" });
    const err = el("div", { class: "err" }, message || "");
    const btn = el("button", { type: "submit" }, "Войти");
    const form = el("form", { class: "login" }, el("h1", {}, "Pumbik — вход"),
      el("label", {}, "Почта"), email, el("label", {}, "Пароль"), pass, err, btn);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      btn.disabled = true;
      try {
        keep(await auth("token?grant_type=password", { email: email.value.trim(), password: pass.value }));
      } catch (e) {
        err.textContent = e.status === 400 ? "Почта или пароль не подошли" : e.status === 429 ? "Слишком много попыток — подождите минуту"
          : e.status ? "Войти не получилось: " + e.message : "Нет связи — проверьте интернет";
        btn.disabled = false;
        return;
      }
      boot();
    });
    root.replaceChildren(form);
    email.focus();
  }

  function showStop(text) {
    const again = el("button", {}, "Повторить");
    again.addEventListener("click", () => location.reload());
    const out = el("button", {}, "Выйти");
    out.addEventListener("click", () => signOut());
    root.replaceChildren(el("div", { class: "boot" }, text + " ", again, out));
  }

  function run(pack) {
    return new Promise((done, fail) => {
      const code = document.createElement("script");
      if (pack.dev) {
        document.head.append(el("link", { rel: "stylesheet", href: "dev/app.css" }));
        code.src = "dev/app.js";
      } else {
        const look = document.createElement("style");
        look.textContent = pack.css;
        document.head.append(look);
        code.src = URL.createObjectURL(new Blob([pack.js], { type: "text/javascript" }));
      }
      code.addEventListener("load", () => { if (!pack.dev) URL.revokeObjectURL(code.src); if (window.MP.started) done(); else fail(new Error("stop")); });
      code.addEventListener("error", () => fail(new Error("stop")));
      document.head.append(code);
    });
  }

  async function boot() {
    root.replaceChildren(el("div", { class: "boot" }, "Загрузка…"));
    let pack;
    try {
      if (CFG.dev) pack = { id: null, version: "местная сборка", dev: true };
      else {
        const want = Number(new URLSearchParams(location.search).get("release")) || null;
        const r = await fetch(CFG.url + "/rest/v1/rpc/app", { method: "POST",
          headers: { apikey: CFG.key, Authorization: "Bearer " + await token(), "Content-Type": "application/json",
            "Content-Profile": "cab", "Accept-Profile": "cab" },
          body: JSON.stringify(Object.assign({}, want ? { p_release: want } : {}, CFG.channel ? { p_channel: CFG.channel } : {})) });
        pack = await r.json().catch(() => null);
        if (!r.ok || !pack) throw Object.assign(new Error((pack && pack.message) || "ошибка " + r.status), { status: r.status, code: pack && pack.code });
      }
    } catch (e) {
      if (e.code === "28000") return signOut(e.message);
      if (e.auth || e.status === 401) return signOut("Вход устарел — войдите заново");
      return showStop(e.status ? "Кабинет не открылся: " + e.message + "." : "Нет связи — проверьте интернет.");
    }
    window.MP = { cfg: CFG, token, signOut, release: { id: pack.id, version: pack.version, preview: !!pack.preview, channel: CFG.channel || null }, started: false };
    try { await run(pack); } catch (e) { showStop("Кабинет не запустился."); }
  }

  window.addEventListener("storage", (ev) => {
    if (ev.key !== KEY) return;
    const now = stored();
    if (!now || !session) location.reload();
    else if (now.until > session.until) session = now;
  });

  session = stored();
  const message = sessionStorage.getItem(MSG);
  sessionStorage.removeItem(MSG);
  if (session) boot(); else showLogin(message);
})();
