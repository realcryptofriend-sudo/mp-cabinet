"use strict";
(() => {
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

  const WAIT_AUTH = 20000, WAIT_APP = 60000;
  const NO_VPN = "Так бывает, когда на устройстве не включён VPN: сайт открывается, а ответы базы не доходят.";
  async function ask(url, opt, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
      const data = await r.json().catch((e) => { if (ctl.signal.aborted) throw e; return null; });
      return { r, data };
    } catch (e) {
      if (ctl.signal.aborted) throw Object.assign(new Error("база не ответила"), { slow: true });
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function auth(path, body) {
    const got = await ask(CFG.url + "/auth/v1/" + path, { method: "POST",
      headers: { apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify(body) }, WAIT_AUTH);
    const r = got.r, data = got.data || {};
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
    const form = el("form", { class: "login" }, el("img", { class: "logo", src: "logo.svg", alt: "Pumbik", width: "254", height: "58" }),
      el("label", {}, "Почта"), email, el("label", {}, "Пароль"), pass, err, btn);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      btn.disabled = true;
      try {
        keep(await auth("token?grant_type=password", { email: email.value.trim(), password: pass.value }));
      } catch (e) {
        err.textContent = e.status === 400 ? "Почта или пароль не подошли" : e.status === 429 ? "Слишком много попыток — подождите минуту"
          : e.status ? "Войти не получилось: " + e.message
          : e.slow ? "База не ответила за 20 секунд. " + NO_VPN + " Включите VPN и нажмите «Войти» ещё раз."
          : "Нет связи — проверьте интернет";
        btn.disabled = false;
        return;
      }
      boot();
    });
    root.replaceChildren(form);
    email.focus();
  }

  const LINK_WHY = {
    unknown: "Ссылка не подошла. Проверьте, что она скопирована целиком; если так — попросите у владельца кабинета новую.",
    expired: "Срок этой ссылки вышел. Попросите у владельца кабинета новую.",
    used: "По этой ссылке пароль уже показан столько раз, сколько можно. Если вы его не сохранили — попросите у владельца кабинета новый.",
    changed: "Пароль этого входа уже сменён — ссылка больше не нужна. Войдите со своим паролем.",
    closed: "Этот вход закрыт. Обратитесь к владельцу кабинета." };
  const times = (n) => n + (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? " раза" : " раз");
  const dropSecret = () => { try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; } };

  async function linkAsk(fn, secret) {
    const r = await fetch(CFG.url + "/rest/v1/rpc/" + fn, { method: "POST",
      headers: { apikey: CFG.key, Authorization: "Bearer " + CFG.key, "Content-Type": "application/json" }, body: JSON.stringify({ p_token: secret }) });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) throw new Error("ошибка " + r.status);
    return data;
  }

  function linkCard(...kids) {
    return el("div", { class: "login link" }, el("img", { class: "logo", src: "logo.svg", alt: "Pumbik", width: "254", height: "58" }), ...kids.filter(Boolean));
  }

  function linkStop(text) {
    const go = el("button", { type: "button" }, session ? "В кабинет" : "Ко входу в кабинет");
    go.addEventListener("click", () => { dropSecret(); if (session) boot(); else showLogin(); });
    dropSecret();
    root.replaceChildren(linkCard(el("h1", {}, "Пароль для входа в Pumbik"), el("div", { class: "hint bad" }, text), go));
  }

  function linkShown(got) {
    const row = (title, value) => {
      const copy = el("button", { type: "button", class: "copy" }, "скопировать");
      copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(value); copy.textContent = "скопировано ✓"; } catch (e) { copy.textContent = "выделите и скопируйте"; } });
      return [el("label", {}, title), el("div", { class: "val" }, el("span", {}, value), copy)];
    };
    const err = el("div", { class: "err" });
    const go = el("button", { type: "button" }, session ? "В кабинет" : "Войти с этим паролем");
    go.addEventListener("click", async () => {
      if (session) { boot(); return; }
      go.disabled = true;
      err.textContent = "";
      try { keep(await auth("token?grant_type=password", { email: got.login, password: got.password })); }
      catch (e) {
        err.textContent = e.status === 400 ? "Этот пароль не подошёл — попросите у владельца кабинета новый" : e.status === 429 ? "Слишком много попыток — подождите минуту"
          : e.status ? "Войти не получилось: " + e.message : "Нет связи — проверьте интернет";
        go.disabled = false;
        return;
      }
      boot();
    });
    root.replaceChildren(linkCard(el("h1", {}, "Ваш вход в Pumbik"), ...row("Учётное имя", got.login), ...row("Пароль", got.password),
      el("div", { class: "note" }, "Сохраните пароль сейчас — в хранителе паролей или там, где его видите только вы. " +
        (got.left > 0 ? "Эта ссылка покажет его ещё " + times(got.left) + "." : "Больше эта ссылка пароль не покажет.")),
      got.must_change ? el("div", { class: "hint" }, "При первом входе кабинет попросит придумать свой пароль — после этого выданный перестанет действовать.") : null,
      session ? el("div", { class: "hint" }, "В этом браузере кабинет уже открыт под другим входом. Чтобы войти под этим — сначала выйдите из кабинета: меню под именем → «Выйти».") : null,
      err, go));
  }

  async function showPassLink(secret) {
    root.replaceChildren(el("div", { class: "boot" }, "Загрузка…"));
    let peek;
    try { peek = await linkAsk("mp_password_link_peek", secret); }
    catch (e) { root.replaceChildren(linkCard(el("h1", {}, "Пароль для входа в Pumbik"), el("div", { class: "hint bad" }, "Нет связи — проверьте интернет и обновите страницу."))); return; }
    if (!peek.ok) { linkStop(LINK_WHY[peek.why] || LINK_WHY.unknown); return; }
    const err = el("div", { class: "err" });
    const btn = el("button", { type: "button" }, "Показать пароль");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      err.textContent = "";
      let got;
      try { got = await linkAsk("mp_password_link_open", secret); }
      catch (e) { err.textContent = "Нет связи — проверьте интернет и нажмите ещё раз."; btn.disabled = false; return; }
      if (!got.ok) { linkStop(LINK_WHY[got.why] || LINK_WHY.unknown); return; }
      dropSecret();
      linkShown(got);
    });
    root.replaceChildren(linkCard(el("h1", {}, "Пароль для входа в Pumbik"),
      el("div", { class: "hint" }, peek.name + ", по этой ссылке — ваши учётное имя и пароль для входа в кабинет."),
      el("div", { class: "hint" }, "Ссылка покажет пароль ещё " + times(peek.left) + ". Приготовьтесь сохранить его: в хранителе паролей или там, где его видите только вы."),
      err, btn));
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
    const wait = el("div", { class: "boot" }, "Загрузка…");
    root.replaceChildren(wait);
    const slow = setTimeout(() => { wait.textContent = "Загрузка… страницы читаются дольше обычного, подождите."; }, 9000);
    let pack;
    try {
      if (CFG.dev) pack = { id: null, version: "местная сборка", dev: true };
      else {
        const want = Number(new URLSearchParams(location.search).get("release")) || null;
        const got = await ask(CFG.url + "/rest/v1/rpc/app", { method: "POST",
          headers: { apikey: CFG.key, Authorization: "Bearer " + await token(), "Content-Type": "application/json",
            "Content-Profile": "cab", "Accept-Profile": "cab" },
          body: JSON.stringify(Object.assign({}, want ? { p_release: want } : {}, CFG.channel ? { p_channel: CFG.channel } : {})) }, WAIT_APP);
        const r = got.r;
        pack = got.data;
        if (!r.ok || !pack) throw Object.assign(new Error((pack && pack.message) || "ошибка " + r.status), { status: r.status, code: pack && pack.code });
      }
    } catch (e) {
      clearTimeout(slow);
      if (e.code === "28000") return signOut(e.message);
      if (e.auth || e.status === 401) return signOut("Вход устарел — войдите заново");
      return showStop(e.status ? "Кабинет не открылся: " + e.message + "."
        : e.slow ? "Вход принят, но страницы не загрузились: ответ базы не дошёл до этого устройства. " + NO_VPN + " Включите VPN и нажмите «Повторить»."
        : "Нет связи — проверьте интернет.");
    }
    clearTimeout(slow);
    window.MP = { cfg: CFG, token, signOut, release: { id: pack.id, version: pack.version, preview: !!pack.preview, channel: CFG.channel || null }, started: false };
    try { await run(pack); } catch (e) { showStop("Кабинет не запустился."); }
  }

  window.addEventListener("storage", (ev) => {
    if (ev.key !== KEY) return;
    const now = stored();
    if (!now || !session) location.reload();
    else if (now.until > session.until) session = now;
  });

  const turn = () => {
    try {
      const so = window.screen && window.screen.orientation;
      if (!so || !so.lock || !window.matchMedia("(pointer: coarse)").matches) return;
      if (localStorage.getItem("mp_turn") === "1") { if (so.unlock) so.unlock(); } else so.lock("portrait").catch(() => {});
    } catch (e) { /* устройство не умеет — остаётся как есть */ }
  };
  turn();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) turn(); });

  session = stored();
  const message = sessionStorage.getItem(MSG);
  sessionStorage.removeItem(MSG);
  const secret = () => { const m = /^#pw=([A-Za-z0-9_-]{30,100})$/.exec(location.hash || ""); return m ? m[1] : null; };
  window.addEventListener("hashchange", () => { if (secret()) location.reload(); });     // ссылку вставили в уже открытую вкладку
  if (secret()) showPassLink(secret());
  else if (session) boot(); else showLogin(message);
})();
