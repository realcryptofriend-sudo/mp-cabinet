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

  const NET = "mp_net", HOLD = 10 * 60000, HOLDS = [10, 20, 30, 60], HEDGE = 3000, PROBE_MS = 5000, PROBE_SIZE = 48000;
  const HEDGE_SLOW = 7000, HEDGE_MEMO = 60000, HEDGE_MAX = 2;
  let hedgeBad = [], hedgeNow = 0;                 // когда повтор не помог; сколько повторов сейчас в полёте
  const hedgeWait = () => { const t = Date.now(); hedgeBad = hedgeBad.filter((x) => t - x < HEDGE_MEMO); return hedgeBad.length >= 2 ? HEDGE_SLOW : HEDGE; };
  const net = (() => { try { return JSON.parse(localStorage.getItem(NET)) || {}; } catch (e) { return {}; } })();
  let netV = 0;                                    // счётчик смен пути: по нему видно, менял ли путь кто-то ещё, пока шёл запрос
  const netSave = () => { netV++; try { localStorage.setItem(NET, JSON.stringify(net)); } catch (e) { /* не запомнится — выберем заново */ } };
  const base = () => (CFG.relay && net.via === "relay" ? CFG.relay : CFG.url);
  const other = (b) => (!CFG.relay ? null : b === CFG.relay ? CFG.url : CFG.relay);
  const today = () => new Date().toDateString();
  function toRelay() {
    if (net.day !== today()) { net.day = today(); net.lvl = 0; }
    const n = net.lvl || 0;
    net.via = "relay"; net.until = Date.now() + HOLDS[Math.min(n, HOLDS.length - 1)] * 60000; net.lvl = n + 1;
    netSave();
  }
  function toDirect(until) { net.via = "direct"; net.until = until; netSave(); }
  const netUndo = (mark, mine, was) => { if (netV !== mark + mine) return; const o = JSON.parse(was); Object.keys(net).forEach((k) => { delete net[k]; }); Object.assign(net, o); netSave(); };
  async function probe(b, size, limit) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), limit || PROBE_MS), t0 = Date.now();
    try {
      const r = await fetch(b + "/rest/v1/rpc/mp_ping", { method: "POST", signal: ctl.signal, cache: "no-store",
        headers: { apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify({ p_size: size || PROBE_SIZE }) });
      const text = await r.text();
      return { ok: r.ok && text.length >= (size || PROBE_SIZE), ms: Date.now() - t0 };
    } catch (e) { return { ok: false, ms: Date.now() - t0 }; } finally { clearTimeout(timer); }
  }
  let choosing = null;
  function choose() {
    if (!CFG.relay) return Promise.resolve();
    if (choosing) return choosing;
    choosing = new Promise((done) => {
      let d = null, r = null, over = false;
      const end = (via) => { if (over) return; over = true; if (via === "relay") toRelay(); else if (via === "direct") toDirect(Date.now() + HOLD); else toDirect(0); done(); };
      const judge = (late) => {
        if (d === true) return end("direct");
        if (r === true && (d === false || late)) return end("relay");
        if (d === false && r === false) return end("none");           // не отвечают оба: связи нет — спросим снова при следующем запросе
      };
      probe(CFG.url).then((x) => { d = x.ok; judge(false); });
      probe(CFG.relay).then((x) => { r = x.ok; judge(false); });
      setTimeout(() => judge(true), 2500);
    }).finally(() => { choosing = null; });
    return choosing;
  }
  function recheck() {
    if (choosing) return choosing;
    choosing = (async () => {
      const a = await probe(CFG.url);
      const b = a.ok && a.ms < 2500 ? await new Promise((go) => setTimeout(go, 1500)).then(() => probe(CFG.url)) : { ok: false, ms: 0 };
      if (a.ok && b.ok && b.ms < 2500) toDirect(Date.now() + HOLD); else toRelay();
    })().finally(() => { choosing = null; });
    return choosing;
  }
  function way() {
    if (!CFG.relay) return Promise.resolve();
    if (!net.via) return choose();
    if (!(net.until > Date.now())) { if (net.via === "relay") recheck(); else choose(); }
    return Promise.resolve();
  }
  function failed(b) {
    if (!CFG.relay) return false;
    if (b === CFG.url && net.via !== "relay") { toRelay(); return true; }
    if (b === CFG.relay && net.via === "relay") { toDirect(0); return true; }
    return false;
  }

  const WAIT_AUTH = 20000, WAIT_APP = 60000;
  const NO_VPN = "Так бывает, когда на устройстве не включён VPN: сайт открывается, а ответы базы не доходят.";
  async function ask(path, opt, ms, safe, first) {
    await way();
    const go = async (b, limit) => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), limit);
      try {
        const r = await fetch(b + path, Object.assign({}, opt, { signal: ctl.signal }));
        const data = await r.json().catch((e) => { if (ctl.signal.aborted) throw e; return null; });
        return { r, data };
      } catch (e) {
        if (ctl.signal.aborted) throw Object.assign(new Error("база не ответила"), { slow: true });
        throw e;
      } finally { clearTimeout(timer); }
    };
    const b = base(), alt = safe ? other(b) : null, mark = netV, was = JSON.stringify(net);
    let mine = 0;
    try { return await go(b, alt && first ? Math.min(ms, first) : ms); }
    catch (e) {
      if (failed(b)) mine++;
      if (!alt) throw e;
      try { return await go(alt, ms); } catch (e2) { if (failed(alt)) mine++; netUndo(mark, mine, was); throw e2; }
    }
  }
  async function send(path, opt, o) {
    o = o || {};
    await way();
    const one = (b, ctl) => fetch(b + path, Object.assign({}, opt, { signal: ctl.signal })).then(async (r) => ({ r, text: await r.text() }));
    const oops = (slow) => Object.assign(new Error(slow ? "база не ответила" : "нет связи"), { slow, net: true });
    const b = base(), alt = o.safe ? other(b) : null;
    if (!alt) {
      const ctl = new AbortController(), timer = o.ms ? setTimeout(() => ctl.abort(), o.ms) : null;
      try { return await one(b, ctl); }
      catch (e) { failed(b); throw oops(ctl.signal.aborted); }
      finally { clearTimeout(timer); }
    }
    const mark = netV, was = JSON.stringify(net);
    return new Promise((resolve, reject) => {
      const c1 = new AbortController(), c2 = new AbortController();
      let over = false, bad1 = false, bad2 = false, on2 = false, mine = 0, tHedge = null, tAll = null, t2 = 0;
      const stop = () => { over = true; clearTimeout(tHedge); clearTimeout(tAll); };
      const lost = (slow) => { stop(); c1.abort(); c2.abort(); netUndo(mark, mine, was); reject(oops(slow)); };       // не ответили оба
      const start2 = (forced) => {
        if (on2 || over) return;
        if (forced !== true && hedgeNow >= HEDGE_MAX) return;      // повторов в полёте уже достаточно — этот запрос ждёт свой первый путь
        on2 = true; t2 = Date.now(); hedgeNow++;
        one(alt, c2).then((v) => { hedgeNow--; if (over) return;
            if (!bad1 && Date.now() - t2 > HEDGE) hedgeBad.push(Date.now());      // и второй путь отвечал долго: медленная база, а не путь
            stop(); c1.abort(); if (!bad1 && failed(b)) mine++; resolve(v); },      // второй путь ответил раньше первого
          () => { hedgeNow--; if (over) return; bad2 = true; if (bad1) lost(false); });
      };
      one(b, c1).then((v) => { if (over) return; if (on2) hedgeBad.push(Date.now());      // первый путь ответил сам, хотя повтор уже ушёл: повтор не помог
          stop(); c2.abort(); resolve(v); },
        () => { if (over) return; bad1 = true; if (failed(b)) mine++; if (bad2) lost(false); else start2(true); });
      tHedge = setTimeout(start2, hedgeWait());
      if (o.ms) tAll = setTimeout(() => { if (over) return; if (!bad1 && failed(b)) mine++; lost(true); }, o.ms);
    });
  }

  async function auth(path, body) {
    const got = await ask("/auth/v1/" + path, { method: "POST",
      headers: { apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify(body) }, WAIT_AUTH, true, 7000);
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
          fetch(base() + "/auth/v1/logout?scope=local", { method: "POST", keepalive: true,
            headers: { apikey: CFG.key, Authorization: "Bearer " + old.access } })]);
      } catch (e) { /* связи нет — вход забыт в браузере */ }
    }
    location.reload();
  }

  function showLogin(message, login) {
    const email = el("input", { type: "email", autocomplete: "username" });
    const pass = el("input", { type: "password", autocomplete: "current-password" });
    const err = el("div", { class: "err" }, message || "");
    const btn = el("button", { type: "submit" }, "Войти");
    if (login) email.value = login;
    const form = el("form", { class: "login" }, ...[el("img", { class: "logo", src: "logo.svg", alt: "Pumbik", width: "254", height: "58" }),
      el("label", {}, "Почта"), email, el("label", {}, "Пароль"), pass,
      login ? el("div", { class: "hint" }, "Вставьте пароль, который только что скопировали. Когда браузер предложит сохранить пароль — согласитесь: дальше он подставит его сам.") : null,
      err, btn].filter(Boolean));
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
    if (CFG.channel !== "stable") form.append(el("a", { class: "netlink", href: "#net" }, "Проверка связи"));
    root.replaceChildren(form);
    (login ? pass : email).focus();
  }

  function showNet() {
    const where = el("select", {}, ...["Wi-Fi склада", "мобильная сеть", "Wi-Fi дома или офиса", "другое"].map((x) => el("option", { value: x }, x)));
    const btn = el("button", { type: "button" }, "Проверить");
    const out = el("div", { class: "netout" });
    const back = el("a", { class: "netlink", href: "#" }, "← ко входу");
    back.addEventListener("click", (ev) => { ev.preventDefault(); try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; } location.reload(); });
    const card = el("div", { class: "login link" }, el("img", { class: "logo", src: "logo.svg", alt: "Pumbik", width: "254", height: "58" }),
      el("h1", {}, "Проверка связи"),
      el("p", { class: "hint" }, "Показывает, доходят ли ответы базы до этого устройства. Занимает около минуты. VPN на время проверки выключите."),
      el("label", {}, "Где вы сейчас"), where, btn, out, back);
    const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
    const series = async (b, size, n, say) => {
      const ok = [];
      for (let i = 0; i < n; i++) { say(i + 1, n); const x = await probe(b, size, 6000); if (x.ok) ok.push(x.ms); }
      return [ok.length, n, med(ok)];
    };
    const line = (name, x) => name + ": " + x[0] + " из " + x[1] + (x[2] !== null ? ", обычно " + (x[2] < 1000 ? x[2] + " мс" : (x[2] / 1000).toFixed(1) + " с") : "");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const N = 8, rows = [], say = (what) => (i, n) => { out.replaceChildren(el("p", { class: "hint" }, what + " — " + i + " из " + n + "…")); };
      const res = { v: 1, where: where.value, at: new Date().toISOString(), conn: (navigator.connection && navigator.connection.effectiveType) || null, direct: null, relay: null };
      res.direct = { small: await series(CFG.url, 300, N, say("Напрямую, короткий ответ")), big: await series(CFG.url, PROBE_SIZE, N, say("Напрямую, длинный ответ")) };
      if (CFG.relay) res.relay = { small: await series(CFG.relay, 300, N, say("Через посредника, короткий ответ")), big: await series(CFG.relay, PROBE_SIZE, N, say("Через посредника, длинный ответ")) };
      const good = (x) => !!x && x.big[0] >= x.big[1] - 1, dOk = good(res.direct), rOk = good(res.relay);
      const verdict = dOk ? "Прямой путь работает: ответы базы доходят."
        : rOk ? "Напрямую длинные ответы не доходят, через посредника — доходят. Кабинет на этом устройстве будет работать без VPN."
        : res.relay ? "Ответы не доходят ни напрямую, ни через посредника. Проверьте интернет; если сайты открываются — скажите владельцу кабинета."
        : res.direct.small[0] >= N - 1 ? "Короткие ответы доходят, длинные — нет: на этом устройстве кабинет без VPN работать не будет, пока не подключён посредник."
        : "Ответы базы до этого устройства не доходят. Проверьте интернет.";
      res.verdict = dOk ? "direct" : rOk ? "relay" : "none";
      let sent = false;
      for (const b of [CFG.url, CFG.relay].filter(Boolean)) {
        if (sent) break;
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
        try {
          const r = await fetch(b + "/rest/v1/rpc/mp_net_note", { method: "POST", signal: ctl.signal,
            headers: { apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify({ p_note: res }) });
          sent = r.ok && ((await r.json().catch(() => null)) || {}).ok === true;
        } catch (e) { sent = false; } finally { clearTimeout(timer); }
      }
      out.replaceChildren(el("p", { class: "hint " + (dOk || rOk ? "good" : "bad") }, verdict),
        el("p", { class: "hint" }, line("Напрямую, короткий ответ", res.direct.small)), el("p", { class: "hint" }, line("Напрямую, длинный ответ", res.direct.big)),
        ...(res.relay ? [el("p", { class: "hint" }, line("Через посредника, короткий", res.relay.small)), el("p", { class: "hint" }, line("Через посредника, длинный", res.relay.big))]
          : [el("p", { class: "hint" }, "Посредник к кабинету ещё не подключён.")]),
        el("p", { class: "hint" }, sent ? "Результат записан — владельцу кабинета его видно." : "Результат записать не удалось: покажите этот экран владельцу кабинета."));
      btn.disabled = false;
      btn.textContent = "Проверить ещё раз";
    });
    root.replaceChildren(card);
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
    const got = await ask("/rest/v1/rpc/" + fn, { method: "POST",
      headers: { apikey: CFG.key, Authorization: "Bearer " + CFG.key, "Content-Type": "application/json" }, body: JSON.stringify({ p_token: secret }) },
      WAIT_AUTH, fn === "mp_password_link_peek", 7000);
    const r = got.r, data = got.data;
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
    const go = el("button", { type: "button" }, session ? "В кабинет" : "Скопировать пароль и перейти ко входу");
    go.addEventListener("click", async () => {
      if (session) { boot(); return; }
      try { await navigator.clipboard.writeText(got.password); } catch (e) { /* не скопировалось — человек скопирует сам кнопкой у пароля */ }
      showLogin("", got.login);
    });
    root.replaceChildren(linkCard(el("h1", {}, "Ваш вход в Pumbik"), ...row("Учётное имя", got.login), ...row("Пароль", got.password),
      el("div", { class: "note" }, "Сохраните пароль сейчас — в хранителе паролей или там, где его видите только вы. " +
        (got.left > 0 ? "Эта ссылка покажет его ещё " + times(got.left) + "." : "Больше эта ссылка пароль не покажет.")),
      got.must_change ? el("div", { class: "hint" }, "При первом входе кабинет попросит придумать свой пароль — после этого выданный перестанет действовать.")
        : el("div", { class: "hint" }, "Этот пароль остаётся вашим. Сменить его можно в кабинете: меню под своим именем → «Сменить пароль»."),
      session ? el("div", { class: "hint" }, "В этом браузере кабинет уже открыт под другим входом. Чтобы войти под этим — сначала выйдите из кабинета: меню под именем → «Выйти».") : null,
      go));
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
        const got = await ask("/rest/v1/rpc/app", { method: "POST",
          headers: { apikey: CFG.key, Authorization: "Bearer " + await token(), "Content-Type": "application/json",
            "Content-Profile": "cab", "Accept-Profile": "cab" },
          body: JSON.stringify(Object.assign({}, want ? { p_release: want } : {}, CFG.channel ? { p_channel: CFG.channel } : {})) }, WAIT_APP, true, 20000);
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
    window.MP = { cfg: CFG, token, signOut, release: { id: pack.id, version: pack.version, preview: !!pack.preview, channel: CFG.channel || null }, started: false,
      send, base, net: () => ({ relay: !!CFG.relay, via: CFG.relay ? net.via || "direct" : "direct", until: net.until || 0, lvl: net.lvl || 0,
        hedge: hedgeBad.length, hedging: hedgeNow }) };
    try { await run(pack); } catch (e) { showStop("Кабинет не запустился."); }
  }

  window.addEventListener("storage", (ev) => {
    if (ev.key !== KEY) return;
    const now = stored();
    if (!now || !session) location.reload();
    else if (now.until > session.until) session = now;
  });

  const seen = window.visualViewport;
  if (seen) {
    const fit = () => { const top = document.documentElement;
      top.style.setProperty("--login-h", Math.round(seen.height) + "px");
      top.classList.toggle("login-kbd", seen.height < window.innerHeight - 120); };
    seen.addEventListener("resize", fit);
    fit();
  }

  session = stored();
  const message = sessionStorage.getItem(MSG);
  sessionStorage.removeItem(MSG);
  const secret = () => { const m = /^#pw=([A-Za-z0-9_-]{30,100})$/.exec(location.hash || ""); return m ? m[1] : null; };
  window.addEventListener("hashchange", () => { if (secret()) location.reload(); });     // ссылку вставили в уже открытую вкладку
  const netPage = () => location.hash === "#net";
  window.addEventListener("hashchange", () => { if (netPage() && !window.MP) showNet(); });
  if (secret()) showPassLink(secret());
  else if (netPage()) showNet();
  else if (session) boot(); else showLogin(message);
})();
