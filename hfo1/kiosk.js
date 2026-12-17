// HFO1 マスターPC 本体：間接打刻リレー（laborTrackingKiosk）（元の版 1.5.1）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(async function () {
  'use strict';
  const VER = '1.5.1';

  // このタブが間接打刻のタブか（ログイン画面に飛ばされた後も分かるよう、タブごとの印を付ける）
  const IS_KIOSK = /\/laborTrackingKiosk/i.test(location.pathname);
  try {
    // v1.5.1：打刻（timeClock）の画面では何もしない。間接打刻のタブから開いた・同じタブで切り替えた場合も、
    //   タブの印を消して、間接打刻の画面へ戻す動き（ログイン切れからの復帰・時間切れ防止）をしない
    if (/\/timeClock/i.test(location.pathname)) { sessionStorage.removeItem('irKioskTab'); return; }
    if (IS_KIOSK) sessionStorage.setItem('irKioskTab', '1');
    else if (sessionStorage.getItem('irKioskTab') !== '1') return;   // その他の画面（ログイン画面を除く）では何もしない
  } catch (e) { if (!IS_KIOSK) return; }

  // ---------------- 画面のエラー小窓（alert / confirm）で止まらないようにする ----------------
  // 小窓は「OK」を押すまでブラウザの処理をすべて止めるため、リレーの入力中だけは文言を記録して自動で閉じる
  // （人がマスタPCで直接操作しているときは、いつもどおり小窓を表示する）
  try {
    const W0 = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const oAlert = W0.alert, oConfirm = W0.confirm;
    const relaying = () => !!GM_getValue('inflight', null);
    const keep = (kind, m) => GM_setValue('lastDialog', { kind, msg: String(m == null ? '' : m).slice(0, 300), at: Date.now() });
    W0.alert = function (m) { if (relaying()) { keep('alert', m); return; } return oAlert.apply(this, arguments); };
    W0.confirm = function (m) { if (relaying()) { keep('confirm', m); return true; } return oConfirm.apply(this, arguments); };
  } catch (e) { /* 差し替えできなくても動作は継続 */ }

  // ---------------- 設定 ----------------
  const DEF = {
    server: 'https://indirect-relay-hfo1.takahiro884.workers.dev',
    token: '',
    enabled: true,
    stepTimeoutMs: 8000,     // 作業コード入力後、バッチID画面に変わるまで待つ最大時間
    resultTimeoutMs: 10000,  // バッチID入力後、結果（作業コード画面に戻る等）を待つ最大時間
    returnTimeoutMs: 10000,  // 作業コード画面に戻るまで待つ最大時間（超えたら再読み込み）
    minGapMs: 1200,          // 1件ごとの最低間隔
    codeHint: '間接|作業コード|indirect|labor ?function|function|calm|job',
    badgeHint: 'バッジ|バッチ|badge|login|ログイン|社員|employee|associate',
    codeSelector: '',        // 空なら自動検出
    badgeSelector: '',       // 空なら自動検出
    errorWords: 'エラー,無効,見つかりません,存在しません,失敗,できません,正しくありません,invalid,not found,failed,denied',
    reloadIfMissingSec: 90,
    humanIdleDoneSec: 180,   // 人がバッジ画面のまま放置したら、この秒数で Done を押して閉じる
    flightMaxSec: 60,        // 1件の入力がこの秒数を超えたら打ち切って次へ（画面が固まった場合の安全策）
    refreshMin: 20,          // 待機中、この分数ごとに間接打刻の画面を開き直す（時間切れでログイン画面になるのを防ぐ。0で無効）
    kioskUrl: 'https://fcmenu-nrt-regionalized.corp.amazon.com/HFO1/laborTrackingKiosk',
  };
  const cfg = {};
  for (const k of Object.keys(DEF)) cfg[k] = GM_getValue(k, DEF[k]);
  if (!cfg.server || cfg.server.includes('__SERVER')) cfg.server = '';
  const save = (k, v) => { cfg[k] = v; GM_setValue(k, v); };

  // 本体は画面（body）ができてから動かす
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));

  // ---------------- タイマー（タブが裏にあっても遅れにくいよう Worker のタイマーを使う） ----------------
  let tw = null, twSeq = 0;
  const twWait = new Map();
  try {
    const src = 'onmessage=function(e){setTimeout(function(){postMessage(e.data.id)},e.data.ms)}';
    tw = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    tw.onmessage = (e) => { const f = twWait.get(e.data); if (f) { twWait.delete(e.data); f(); } };
  } catch (e) { tw = null; }
  const sleep = (ms) => new Promise((r) => {
    if (tw) { const id = ++twSeq; twWait.set(id, r); tw.postMessage({ id, ms }); } else setTimeout(r, ms);
  });

  // ---------------- 通信 ----------------
  function req(method, path, body, timeout) {
    return new Promise((resolve, reject) => {
      if (!cfg.server || !cfg.token) return reject(new Error('サーバURL/トークン未設定'));
      GM_xmlhttpRequest({
        method,
        url: cfg.server.replace(/\/$/, '') + path,
        headers: { 'content-type': 'application/json', 'x-token': cfg.token },
        data: body ? JSON.stringify(body) : undefined,
        timeout: timeout || 10000,
        onload: (r) => {
          if (r.status === 401) return reject(new Error('トークンが違います'));
          try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error('応答エラー ' + r.status)); }
        },
        onerror: () => reject(new Error('通信エラー')),
        ontimeout: () => reject(new Error('タイムアウト')),
      });
    });
  }

  // ---------------- 画面の判定 ----------------
  const visible = (el) => el && !el.disabled && el.offsetParent !== null && el.getBoundingClientRect().width > 0;
  const inputs = () => [...document.querySelectorAll('input')]
    .filter((i) => /^(text|number|tel|password|search|)$/i.test(i.type || '') && visible(i) && !panel.contains(i));
  // 入力欄の手がかり（placeholder・id・name・ラベル・見出し）
  function hintOf(i) {
    let s = [i.placeholder, i.id, i.name, i.getAttribute('aria-label'), i.title].join(' ');
    if (i.labels) s += ' ' + [...i.labels].map((l) => l.innerText).join(' ');
    // 入力欄を含むカード（数階層上）の見出しテキスト
    let p = i.parentElement;
    for (let n = 0; p && n < 6; n++, p = p.parentElement) {
      const h = p.querySelector('h1,h2,h3,h4,.header,.title,[class*="header"],[class*="title"]');
      if (h && !panel.contains(h)) { s += ' ' + h.innerText; break; }
    }
    return s;
  }
  // 戻り値 { kind: 'code' | 'badge' | 'unknown' | 'none', input }
  // パネルを除いた画面の文字
  function pageText() {
    let t = (document.body.innerText || '').replace(panel.innerText || '', '');
    for (const id of ['gwTag', 'gwMixWarn']) { const el = document.getElementById(id); if (el && el.innerText) t = t.replace(el.innerText, ''); }   // 見出し・警告の文字は画面の判定に使わない
    return t;
  }
  // バッジ画面の「アソシエイトが追加されました（n）」の n
  function assocCount() { const m = pageText().match(/アソシエイトが追加されました\s*[（(]\s*(\d+)\s*[）)]|associates?\s+added\s*\(\s*(\d+)\s*\)/i); return m ? Number(m[1] || m[2]) : null; }
  // Done ボタン
  function findDone() {
    return [...document.querySelectorAll('button,input[type=button],input[type=submit],a')]
      .filter((b) => visible(b) && !panel.contains(b))
      .find((b) => /^\s*(done|完了|終了)\s*$/i.test(b.innerText || b.value || '')) || null;
  }
  function screen() {
    if (cfg.codeSelector) { const el = document.querySelector(cfg.codeSelector); if (visible(el)) return { kind: 'code', input: el }; }
    if (cfg.badgeSelector) { const el = document.querySelector(cfg.badgeSelector); if (visible(el)) return { kind: 'badge', input: el }; }
    const all = inputs();
    if (!all.length) return { kind: 'none', input: null };
    // 実機の見出し：作業コード画面「間接作業コードのスキャン」／バッジ画面「バッジをスキャンしてサインインする」＋「アソシエイトが追加されました（n）」
    const page = pageText();
    const one = all.length === 1 ? all[0] : null;
    if (/バッジをスキャン|アソシエイトが追加|scan\s+(your\s+)?badge|associates?\s+added/i.test(page)) return { kind: 'badge', input: one || all.find((i) => !/間接|作業コード/.test(i.placeholder || '')) || all[0] };
    if (/間接作業コードのスキャン|間接作業コード/.test(page)) return { kind: 'code', input: one || all.find((i) => /間接|作業コード/.test(i.placeholder || '')) || all[0] };
    const cRe = new RegExp(cfg.codeHint, 'i'), bRe = new RegExp(cfg.badgeHint, 'i');
    // placeholder など入力欄そのものの手がかりを最優先
    for (const i of all) {
      const own = [i.placeholder, i.id, i.name, i.getAttribute('aria-label')].join(' ');
      if (bRe.test(own) && !cRe.test(own)) return { kind: 'badge', input: i };
      if (cRe.test(own)) return { kind: 'code', input: i };
    }
    for (const i of all) {
      const h = hintOf(i);
      if (bRe.test(h) && !cRe.test(h)) return { kind: 'badge', input: i };
      if (cRe.test(h)) return { kind: 'code', input: i };
    }
    return { kind: 'unknown', input: all.length === 1 ? all[0] : null };
  }

  // ページ側の通信を数える（Enter後に送信されたかの判定用）
  let netCount = 0;
  try {
    const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const oSend = W.XMLHttpRequest.prototype.send;
    W.XMLHttpRequest.prototype.send = function () { netCount++; return oSend.apply(this, arguments); };
    const oFetch = W.fetch;
    if (oFetch) W.fetch = function () { netCount++; return oFetch.apply(this, arguments); };
  } catch (e) { /* 取得できなくても動作は継続 */ }

  function pressEnter(input) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const ev = new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
      try {
        Object.defineProperty(ev, 'keyCode', { get: () => 13 });
        Object.defineProperty(ev, 'which', { get: () => 13 });
        Object.defineProperty(ev, 'charCode', { get: () => (type === 'keypress' ? 13 : 0) });
      } catch (e) {}
      input.dispatchEvent(ev);
    }
  }
  // キー操作で反応しない画面（form の submit で処理する画面）向け：少し待って変化がなければ submit
  async function submitIfIdle(input, net0) {
    await sleep(400);
    if (netCount !== net0 || !document.contains(input) || !input.value) return;
    const f = input.form;
    if (f) { try { f.requestSubmit ? f.requestSubmit() : f.submit(); } catch (e) {} }
  }
  function setValue(input, v) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const textLines = () => {
    const own = new Set((panel.innerText || '').split('\n').map((s) => s.trim()));
    return new Set((document.body.innerText || '').split('\n').map((s) => s.trim()).filter((s) => s && !own.has(s)));
  };
  const errs = () => cfg.errorWords.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const hasErr = (t) => { const l = String(t || '').toLowerCase(); return errs().some((w) => l.includes(w)); };
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 300);

  // 条件を満たすまで待つ（画面の変化を監視。新しく出た文言は消えても集めておく）
  function watch(before, cond, timeout) {
    return new Promise((resolve) => {
      const seen = new Set();
      let done = false, timer = null;
      const check = () => {
        if (done) return;
        for (const l of textLines()) if (!before.has(l)) seen.add(l);
        const r = cond(seen);
        if (r) finish(r);
      };
      const finish = (r) => { done = true; mo.disconnect(); clearInterval(timer); resolve({ result: r, seen: [...seen] }); };
      const mo = new MutationObserver(check);
      mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'placeholder', 'disabled'] });
      const t0 = Date.now();
      // 見落とし防止の定期確認（Workerタイマー）
      (async () => { while (!done) { await sleep(400); if (done) break; check(); if (Date.now() - t0 > timeout) finish('timeout'); } })();
      check();
    });
  }

  // ---------------- 人の操作（マスタPCでの直接スキャン）を優先 ----------------
  let automating = false;
  let lastHumanKey = 0;
  let directBusy = 0;
  document.addEventListener('keydown', (e) => { if (e.isTrusted && !automating && !panel.contains(e.target)) lastHumanKey = Date.now(); }, true);
  async function waitHumanIdle() {
    let waited = false;
    while (Date.now() - lastHumanKey < 3000 || Date.now() < directBusy) {
      if (!waited) { setStatus('マスタPCの直接スキャンを優先中', 'busy'); waited = true; }
      await sleep(300);
    }
    if (waited) await sleep(1500);
    return waited;
  }

  // Done を押してバッジ画面を閉じる（ボタンが見つからなければ空欄で Enter）
  function pressDone() {
    const d = findDone();
    automating = true;
    try {
      if (d) d.click();
      else { const s = screen(); if (s.input) { if (s.input.value) setValue(s.input, ''); pressEnter(s.input); } }
    } finally { automating = false; }
    return !!d;
  }
  // 何か画面が変わるまで（最大 ms）待つ
  function waitAny(ms) {
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (done) return; done = true; mo.disconnect(); resolve(); };
      const mo = new MutationObserver(() => setTimeout(fin, 150));
      mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      sleep(ms).then(fin);
    });
  }
  // 作業コード画面に戻す
  async function ensureCodeScreen() {
    let s = screen();
    if (s.kind === 'code') { if (s.input && s.input.value) setValue(s.input, ''); return s; }
    if (s.kind === 'badge') { pressDone(); await waitAny(3000); }
    const t0 = Date.now();
    while (Date.now() - t0 < cfg.returnTimeoutMs) {
      s = screen();
      if (s.kind === 'code') return s;
      await sleep(500);
    }
    return null;
  }

  // ---------------- 1件の入力 ----------------
  // 実機の流れ（2026-10-22 確認）：
  //   作業コード → Enter →（ページが切り替わる）バッジ画面 → バッチID → Enter → 「アソシエイトが追加されました（n）」が増える → Done → 作業コード画面
  // 途中でページが切り替わってスクリプトが読み直されても続きから進められるよう、段階（phase）を保存しながら進める
  //   start: 作業コード画面で作業コードを入れる / code: バッジ画面を待つ / badge: 追加を待つ / done: 作業コード画面に戻るのを待つ
  const getFlight = () => GM_getValue('inflight', null);
  const setFlight = (f) => GM_setValue('inflight', f);
  function act(input, value) {
    automating = true;
    try { input.focus({ preventScroll: true }); setValue(input, value); pressEnter(input); } finally { automating = false; }
  }
  const errNow = () => {
    // 入力中に出た小窓（エラー表示）は、文言に関係なくエラーとして扱う
    const d = GM_getValue('lastDialog', null), f = getFlight();
    if (d && f && d.at >= (f.phaseAt || f.at) - 1000) return clean('画面の小窓：' + d.msg);
    const l = pageText().split('\n').map((x) => x.trim()).filter(hasErr); return l.length ? clean(l.join(' / ')) : '';
  };
  const pageMsg = () => clean(pageText()).slice(0, 200);

  async function drive() {
    for (let guard = 0; guard < 400; guard++) {
      const f = getFlight();
      if (!f) return null;
      if (isLoginPage()) return null;   // ログイン画面 → ループ側で復帰させる
      if (f.phase !== 'report' && Date.now() - f.at > cfg.flightMaxSec * 1000) {
        // 画面が固まった等で進まない：まだ何も入れていなければ入れ直し、入れた後なら要確認にして次へ
        return f.phase === 'start'
          ? { outcome: 'retry', message: `${cfg.flightMaxSec}秒たっても入力を始められなかったため順番待ちに戻しました` }
          : { outcome: 'unknown', sentAt: f.sentAt, reload: true, message: `${cfg.flightMaxSec}秒たっても完了しないため打ち切り（${f.phase}） ` + pageMsg() };
      }
      const s = screen();
      const age = Date.now() - f.phaseAt;
      const next = (phase, extra) => { Object.assign(f, extra || {}, { phase, phaseAt: Date.now() }); setFlight(f); };

      if (f.phase === 'report') return f.res;   // 結果の送信中にページが切り替わった → 送り直す

      if (f.phase === 'start') {
        if (Date.now() - lastHumanKey < 3000) { setStatus('マスタPCの直接スキャンを優先中', 'busy'); await sleep(500); continue; }
        if (s.kind !== 'code') {
          if (!(await ensureCodeScreen())) return { outcome: 'retry', reload: true, message: '作業コード画面に戻れないため再読み込み' };
          continue;
        }
        next('code', { net0: netCount });      // 先に保存してから入力（入力でページが切り替わっても続きから再開できる）
        act(s.input, f.code);
        await submitIfIdle(s.input, f.net0);
        await waitAny(1500);
        continue;
      }

      if (f.phase === 'code') {
        if (s.kind === 'badge' && s.input) {
          next('badge', { count0: assocCount(), sentAt: Date.now(), net1: netCount });
          act(s.input, f.badge);
          await submitIfIdle(s.input, f.net1);
          await waitAny(1500);
          continue;
        }
        const e = errNow();
        if (e) return { outcome: 'rejected', message: '作業コードでエラー：' + e };
        if (age > cfg.stepTimeoutMs) {
          if (s.kind === 'code' && s.input && s.input.value === f.code && netCount === f.net0) { setValue(s.input, ''); return { outcome: 'retry', message: '作業コードを入れても画面が反応しませんでした（未送信）' }; }
          return { outcome: 'rejected', message: 'バッジ画面に進みませんでした ' + pageMsg() };
        }
        await waitAny(800);
        continue;
      }

      if (f.phase === 'badge') {
        const e = errNow();
        if (e) return { outcome: 'rejected', sentAt: f.sentAt, message: 'バッチIDでエラー：' + e };
        if (s.kind === 'code') return { outcome: 'done', sentAt: f.sentAt, message: '入力完了（作業コード画面に戻りました）' };
        const n = assocCount();
        const added = n != null && n > (f.count0 == null ? 0 : f.count0);
        // 件数の表示が読めない画面でも、入力欄が空に戻ってエラーが出ていなければ追加されたとみなす
        const weak = n == null && s.input && !s.input.value && age > 2500;
        if (added || weak) {
          next('done', { added: n, weak });
          pressDone();
          await waitAny(2000);
          continue;
        }
        if (age > cfg.resultTimeoutMs) {
          return { outcome: 'unknown', sentAt: f.sentAt, reload: true, message: 'アソシエイトに追加されたか確認できませんでした ' + pageMsg() };
        }
        await waitAny(800);
        continue;
      }

      if (f.phase === 'done') {
        if (s.kind === 'code') return { outcome: 'done', sentAt: f.sentAt, message: f.weak ? '入力完了（追加件数の表示は確認できず）' : `入力完了（アソシエイト追加 ${f.added}件目 → Done）` };
        if (age > 3500 && !f.done2) { f.done2 = true; setFlight(f); pressDone(); }
        if (age > cfg.returnTimeoutMs) return { outcome: 'done', sentAt: f.sentAt, reload: true, message: '追加は確認済み。Done後に画面が戻らないため再読み込み' };
        await waitAny(800);
        continue;
      }
      return { outcome: 'unknown', message: '不明な段階 ' + f.phase };
    }
    return { outcome: 'unknown', reload: true, message: '処理が進まないため中断' };
  }

  async function runFlight() {
    const f = getFlight();
    if (!f) return;
    setStatus(`入力中 ${f.name || f.badge} → ${f.work || f.code}`, 'busy');
    let res = f.phase === 'report' ? f.res : (Date.now() - f.at > 5 * 60000) ? { outcome: 'unknown', message: '入力開始から5分以上たったため中断' } : await drive();
    if (!res) return;
    // 結果を保存してから送る（送信中にページが切り替わっても、次に読み込んだとき送り直す。同じ受付を二重に入力しないため）
    if (f.phase !== 'report') { log(`${time()} ${f.name || f.badge} ${f.work || f.code} → ${label(res.outcome)}${res.outcome !== 'done' ? '：' + res.message : ''}`); setFlight({ ...getFlight(), phase: 'report', res }); }
    for (let i = 0; i < 5; i++) {
      try { await req('POST', '/api/relay/result', { id: f.id, v: VER, ...res }); break; }
      catch (e) { log('結果送信エラー ' + e.message); await sleep(3000); }
    }
    setFlight(null);
    // バッジ画面に残っていれば Done で閉じてから次へ（失敗・要確認のとき）
    const back = await ensureCodeScreen();
    if (res.reload && !back) { GM_setValue('lastReload', Date.now()); location.reload(); return 'reload'; }
    if (!back) { log(`${time()} 作業コード画面に戻らないため再読み込み`); GM_setValue('lastReload', Date.now()); location.reload(); return 'reload'; }
  }

  // ---------------- 時間切れでログイン画面になったときの復帰 ----------------
  // 手作業での回避（タブを閉じて新しいタブで開き直す）と同じことを自動で行う
  //   1回目：3秒後に間接打刻の画面を開き直す / 2回目：10秒後にもう一度 / 3回目：新しいタブで開いてこのタブを閉じる
  //   それでもだめなら止めて「ログインが必要」と表示（管理画面・受付PCにも「マスタPC 要ログイン」と出る）
  const pageLoadedAt = Date.now();
  function isLoginPage() {
    const pw = [...document.querySelectorAll('input[type=password]')].some((i) => i.offsetParent !== null);
    return pw || !IS_KIOSK;
  }
  function goKiosk() { GM_setValue('lastReload', Date.now()); location.assign(cfg.kioskUrl); }
  async function recoverLogin() {
    const st = GM_getValue('recover', { n: 0, at: 0 });
    if (Date.now() - st.at > 15 * 60000) st.n = 0;
    st.n++; st.at = Date.now(); GM_setValue('recover', st);
    // 入力の途中だった場合：バッジをまだ入れていなければ最初からやり直す（作業コードだけ入った状態は打刻されていない）
    const f = getFlight();
    if (f && (f.phase === 'start' || f.phase === 'code')) setFlight({ ...f, phase: 'start', phaseAt: Date.now(), at: Date.now() });
    const msg = `ログイン画面を検知（${st.n}回目）`;
    log(`${time()} ${msg}`);
    await req('GET', `/api/relay/next?state=login&wait=0&v=${VER}&info=${encodeURIComponent('ログイン画面')}`).catch(() => {});
    if (st.n <= 2) {
      setStatus(`${msg}：間接打刻の画面を開き直します`, 'busy');
      await sleep(st.n === 1 ? 3000 : 10000);
      goKiosk();
      return;
    }
    if (st.n === 3) {
      setStatus(`${msg}：新しいタブで開き直します`, 'busy');
      await sleep(2000);
      try { GM_openInTab(cfg.kioskUrl, { active: true, insert: true }); } catch (e) {}
      await sleep(1500);
      try { window.close(); } catch (e) {}
      return;
    }
    setStatus('ログインが必要です（自動では戻せませんでした）。ログイン後、間接打刻の画面を開いてください', 'off');
    for (;;) {   // 人がログインして間接打刻の画面に戻るまで、状態だけ知らせ続ける
      await req('GET', `/api/relay/next?state=login&wait=0&v=${VER}&info=${encodeURIComponent('要ログイン')}`).catch(() => {});
      await sleep(30000);
    }
  }

  // ---------------- メインループ ----------------
  let left = 0, missingSince = 0, badgeSince = 0;
  async function loop() {
    for (;;) {
      let wait = 0;
      try {
        // 入力の途中（ページ切替で読み直された場合を含む）なら、まず続きを進める
        if (isLoginPage()) { await recoverLogin(); return; }
        if (getFlight()) { if ((await runFlight()) === 'reload') return; wait = cfg.minGapMs; render(); await sleep(wait); continue; }
        if (!cfg.enabled) { setStatus('停止中', 'off'); await req('GET', `/api/relay/next?state=paused&wait=0&v=${VER}`).catch(() => {}); await sleep(15000); continue; }
        if (Date.now() - lastHumanKey < 3000) { setStatus('直接スキャン中', 'busy'); await sleep(500); continue; }
        const s = screen();
        if (s.kind === 'badge') {
          // 人がバッジ画面で操作中。放置されたら Done で閉じる
          badgeSince = badgeSince || Date.now();
          const idle = Math.min(Date.now() - badgeSince, Date.now() - (lastHumanKey || badgeSince));
          setStatus('バッジ画面（マスタPCで直接スキャン中）', 'busy');
          await req('GET', `/api/relay/next?state=human&wait=0&v=${VER}&info=${encodeURIComponent('直接スキャン中')}`).catch(() => {});
          if (idle > cfg.humanIdleDoneSec * 1000) { log(`${time()} 放置されたバッジ画面を Done で閉じました`); pressDone(); badgeSince = 0; await waitAny(3000); }
          else await sleep(3000);
          continue;
        }
        badgeSince = 0;
        if (s.kind !== 'code') {
          missingSince = missingSince || Date.now();
          const sec = Math.round((Date.now() - missingSince) / 1000);
          setStatus(`間接作業コードの入力欄が見つかりません ${sec}秒`, 'off');
          await req('GET', `/api/relay/next?state=not_ready&wait=0&v=${VER}&info=${encodeURIComponent('入力欄なし' + sec + '秒')}`).catch(() => {});
          if (sec > cfg.reloadIfMissingSec && Date.now() - GM_getValue('lastReload', 0) > 5 * 60000) {
            goKiosk(); return;
          }
          await sleep(5000); continue;
        }
        missingSince = 0;
        if (GM_getValue('recover', { n: 0 }).n) { GM_setValue('recover', { n: 0, at: 0 }); log(`${time()} 間接打刻の画面に復帰しました`); }
        if (IS_KIOSK) GM_setValue('kioskUrl', location.origin + location.pathname), cfg.kioskUrl = location.origin + location.pathname;
        // 予防：待機中に一定時間ごとに開き直して、時間切れでログイン画面になるのを防ぐ（人が操作中は待つ）
        if (cfg.refreshMin > 0 && Date.now() - pageLoadedAt > cfg.refreshMin * 60000 && Date.now() - lastHumanKey > 60000) {
          setStatus('時間切れ防止のため開き直します', 'busy'); await sleep(500); goKiosk(); return;
        }
        setStatus('待機中', 'on');
        const info = encodeURIComponent((document.hidden ? 'タブ裏' : '表示中') + (tw ? '' : '・Workerタイマー不可'));
        // ロングポーリング：サーバが最大20秒保留し、受付があれば即返す
        const r = await req('GET', `/api/relay/next?state=ready&v=${VER}&info=${info}`, null, 35000);
        left = r.left || 0;
        if (r.paused) { setStatus('管理画面で一時停止中', 'off'); render(); await sleep(15000); continue; }
        if (r.item) {
          const it = r.item;
          if (Date.now() - lastHumanKey < 3000 || screen().kind !== 'code') {
            // 受け取った直後に人が操作し始めた → すぐ順番待ちに戻す
            await req('POST', '/api/relay/result', { id: it.id, outcome: 'retry', message: 'マスタPCの直接スキャンを優先' }).catch(() => {});
            continue;
          }
          GM_setValue('lastDialog', null);
          setFlight({ id: it.id, code: it.code, badge: it.badge, name: it.name || '', work: it.work_name || '', phase: 'start', at: Date.now(), phaseAt: Date.now() });
          await req('POST', '/api/relay/extend', { id: it.id }).catch(() => {});
          if ((await runFlight()) === 'reload') return;
          wait = cfg.minGapMs;
        }
      } catch (e) {
        setStatus(e.message, 'off');
        wait = 8000;
      }
      render();
      if (wait) await sleep(wait);
    }
  }
  const label = (o) => ({ done: '完了', retry: '入れ直し', rejected: '失敗', unknown: '要確認' }[o] || o);
  const time = () => new Date().toLocaleTimeString('ja-JP');


  // ===== v1.5.0：画面の見分け（色の枠と見出し）と取り違えの警告 =====
  //  ・この画面がどちらか（出退勤の打刻／間接打刻）を、画面のふちの色と上の見出しで示す（クリックは邪魔しない）
  //  ・取り違えた値を読んだら、Amazon へ送る前に止めて警告する。同じ値でもう一度 Enter（15秒以内）なら、そのまま通す
  //  ・Tampermonkey のメニューで警告をオフにできる
  const MIX_KEY = 'mixGuard';
  const mixOn = () => GM_getValue(MIX_KEY, true) !== false;
  function gwMark(label, color) {
    const add = () => {
      if (!document.body || document.getElementById('gwFrame')) return;
      const f = document.createElement('div');
      f.id = 'gwFrame';
      f.style.cssText = `position:fixed;inset:0;border:6px solid ${color};z-index:2147483645;pointer-events:none;box-sizing:border-box`;
      const t = document.createElement('div');
      t.id = 'gwTag';
      t.textContent = label;
      t.style.cssText = `position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483646;pointer-events:none;background:${color};color:#fff;font:bold 15px/1.5 "Segoe UI",Meiryo,sans-serif;padding:2px 18px 4px;border-radius:0 0 10px 10px;white-space:nowrap;opacity:.95`;
      document.body.appendChild(f); document.body.appendChild(t);
    };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add, { once: true });
  }
  let mixLast = { v: '', at: 0 }, mixT = null;
  // 取り違えの疑い：true を返したら Enter を止めた（警告を出した）
  function gwMixCheck(e, input, bad, title, html) {
    if (!mixOn() || !bad) return false;
    const v = String(input.value || '').trim();
    if (mixLast.v === v && Date.now() - mixLast.at < 15000) { mixLast = { v: '', at: 0 }; return false; }   // 2回目はそのまま通す
    mixLast = { v, at: Date.now() };
    e.preventDefault(); e.stopImmediatePropagation();
    let w = document.getElementById('gwMixWarn');
    if (!w) {
      w = document.createElement('div');
      w.id = 'gwMixWarn';
      w.style.cssText = 'position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:2147483647;max-width:min(860px,92vw);background:#7f1d1d;color:#fff;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.4);text-align:center;padding:22px 28px;font:bold 24px/1.6 "Segoe UI",Meiryo,sans-serif;cursor:pointer';
      w.addEventListener('click', () => { w.style.display = 'none'; });
      document.body.appendChild(w);
    }
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    w.innerHTML = `<div style="font-size:30px;margin-bottom:10px">${title}</div><div style="font-size:21px;font-weight:600">${html.replace('{v}', esc(v))}</div>`
      + `<div style="font-size:15px;font-weight:400;margin-top:14px;opacity:.85">まちがいでなければ、もう一度 Enter（スキャン）で、そのまま送ります。（押すか10秒で閉じます）</div>`;
    w.style.display = 'block';
    clearTimeout(mixT); mixT = setTimeout(() => { w.style.display = 'none'; }, 10000);
    return true;
  }
  GM_registerMenuCommand('取り違えの警告：オン／オフ（いま ' + (mixOn() ? 'オン' : 'オフ') + '）', () => {
    GM_setValue(MIX_KEY, !mixOn());
    alert('取り違えの警告を' + (mixOn() ? 'オン' : 'オフ') + 'にしました（画面を読み込み直すとメニューの表示も変わります）');
  });

  if (IS_KIOSK) gwMark('間接打刻（① 作業コード → ② バッジ）', '#c2410c');
  // 作業コードの画面でバッジ番号（数字だけ）を読んだ
  window.addEventListener('keydown', (e) => {
    if (automating || !e.isTrusted || e.key !== 'Enter' || panel.contains(e.target)) return;
    const s = screen();
    if (s.kind !== 'code' || !s.input || e.target !== s.input) return;
    const v = (s.input.value || '').trim();
    if (gwMixCheck(e, s.input, /^\d{5,}$/.test(v),
      'ここは「間接打刻」の画面です',
      'バッジ番号（{v}）を読み取りました。<br>出勤・休憩・退勤の打刻は、この画面ではできません。<br>間接作業は、<b>先に作業コードのバーコード</b>を読んでください。')) log(`${time()} 作業コードの画面でバッジ番号（${v}）→ 警告`);
  }, true);

  // ---------------- マスタPCでの直接スキャンも記録 ----------------
  // 作業コード → バッジ（何人でも）→ Done。ページが切り替わるので、作業コードは保存しておく
  document.addEventListener('keydown', (e) => {
    if (automating || !e.isTrusted || e.key !== 'Enter' || panel.contains(e.target)) return;
    if (getFlight()) return;
    const s = screen();
    if (!s.input || e.target !== s.input) return;
    const v = (s.input.value || '').trim();
    if (!v) return;
    const at = Date.now();
    if (s.kind === 'code') { GM_setValue('directCode', { code: v.toUpperCase(), at }); return; }
    if (s.kind === 'badge') {
      const last = GM_getValue('lastDirect', { badge: '', at: 0 });
      if (last.badge === v && at - last.at < 15000) return;     // 同じバッチIDで Enter を押し直しただけ
      GM_setValue('lastDirect', { badge: v, at });
      const dc = GM_getValue('directCode', null);
      const code = dc && at - dc.at < 30 * 60000 ? dc.code : '';
      // 送信してすぐページが切り替わることがあるため、結果は待たずに記録する
      req('POST', '/api/relay/direct', { code, badge: v, scannedAt: at, clientId: 'direct-' + at + '-' + v, message: 'マスタPCで直接スキャン' })
        .then((j) => log(`${time()} 直接 ${j.name || v} ${code}`))
        .catch((er) => log('直接スキャン記録エラー ' + er.message));
    }
  }, true);

  // ---------------- 診断（初回設定用） ----------------
  function diagnose() {
    const s = screen();
    const lines = [
      `間接打刻リレー v${VER} 診断 ${new Date().toLocaleString('ja-JP')}`,
      `URL: ${location.href}`,
      `判定: ${s.kind}  タブ: ${document.hidden ? '裏' : '表示中'}  Workerタイマー: ${tw ? 'OK' : '不可'}`,
      `追加件数: ${assocCount()}  Doneボタン: ${findDone() ? 'あり' : 'なし'}  入力中: ${JSON.stringify(getFlight())}`,
      '--- 入力欄 ---',
      ...inputs().map((i, n) => `#${n} type=${i.type} id=${i.id} name=${i.name} class=${i.className} placeholder=${i.placeholder} form=${!!i.form} / 見出し: ${clean(hintOf(i)).slice(0, 120)}`),
      '--- ボタン ---',
      ...[...document.querySelectorAll('button,input[type=button],input[type=submit],a.btn')].filter(visible).filter((b) => !panel.contains(b)).map((b) => `${b.tagName} ${clean(b.innerText || b.value)}`),
      '--- 画面の文字 ---',
      clean([...textLines()].join(' / ')).slice(0, 600),
    ];
    const t = lines.join('\n');
    try { GM_setClipboard(t); } catch (e) {}
    alertBox(t + '\n\n（クリップボードにコピーしました）');
  }

  // ---------------- 表示パネル ----------------
  const logs = GM_getValue('logs', []);
  function log(s) { logs.unshift(s); logs.length = Math.min(logs.length, 40); GM_setValue('logs', logs); render(); }
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:360px;background:#111827;color:#f9fafb;font:12px/1.5 "Segoe UI",Meiryo,sans-serif;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.35);overflow:hidden';
  panel.innerHTML = `
    <div style="display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1f2937">
      <span id="irDot" style="width:10px;height:10px;border-radius:50%;background:#9ca3af"></span>
      <b style="flex:1">間接打刻リレー</b>
      <button id="irToggle" style="font-size:11px;padding:2px 8px;border:0;border-radius:4px;cursor:pointer"></button>
      <button id="irDiag" style="font-size:11px;padding:2px 8px;border:0;border-radius:4px;cursor:pointer">診断</button>
      <button id="irSet" style="font-size:11px;padding:2px 8px;border:0;border-radius:4px;cursor:pointer">設定</button>
      <button id="irMin" style="font-size:11px;padding:2px 6px;border:0;border-radius:4px;cursor:pointer">_</button>
    </div>
    <div id="irBody" style="padding:8px 10px">
      <div id="irStatus">起動中</div>
      <div id="irLeft" style="color:#9ca3af"></div>
      <div id="irLog" style="margin-top:6px;max-height:150px;overflow:auto;color:#d1d5db;white-space:pre-wrap"></div>
      <div style="text-align:right;margin-top:4px"><button id="irClear" style="font-size:11px;padding:1px 8px;border:0;border-radius:4px;cursor:pointer;background:#374151;color:#d1d5db">記録を消去</button></div>
    </div>
    <div id="irBox" style="display:none;padding:8px 10px;border-top:1px solid #374151">
      <textarea id="irBoxText" readonly style="width:100%;height:220px;font:11px/1.4 monospace;background:#0b1220;color:#e5e7eb;border:0"></textarea>
      <button id="irBoxClose" style="margin-top:4px;font-size:11px;padding:2px 8px;border:0;border-radius:4px;cursor:pointer">閉じる</button>
    </div>`;
  document.body.appendChild(panel);
  const $p = (id) => panel.querySelector('#' + id);
  let statusText = '', statusKind = '';
  function setStatus(t, k) { statusText = t; statusKind = k; render(); }
  function render() {
    $p('irStatus').textContent = statusText;
    $p('irDot').style.background = { on: '#22c55e', busy: '#3b82f6', off: '#ef4444' }[statusKind] || '#9ca3af';
    $p('irLeft').textContent = `入力待ち ${left}件 ／ ${cfg.server ? cfg.server.replace(/^https?:\/\//, '') : 'サーバ未設定'}`;
    $p('irToggle').textContent = cfg.enabled ? '一時停止' : '再開';
    $p('irLog').textContent = logs.slice(0, 15).join('\n');
  }
  function alertBox(t) { $p('irBoxText').value = t; $p('irBox').style.display = ''; }
  $p('irBoxClose').onclick = () => { $p('irBox').style.display = 'none'; };
  $p('irToggle').onclick = () => { save('enabled', !cfg.enabled); render(); };
  $p('irMin').onclick = () => { const b = $p('irBody'); b.style.display = b.style.display === 'none' ? '' : 'none'; };
  $p('irDiag').onclick = diagnose;
  $p('irClear').onclick = () => { logs.length = 0; GM_setValue('logs', []); render(); };
  function openSettings() {
    const s = prompt('サーバURL（例 https://indirect-relay-hfo1.xxxx.workers.dev）', cfg.server);
    if (s === null) return;
    save('server', s.trim());
    const t = prompt('トークン（API_TOKEN）', cfg.token);
    if (t !== null) save('token', t.trim());
    const c = prompt('作業コード入力欄のCSSセレクタ（空欄で自動検出）', cfg.codeSelector);
    if (c !== null) save('codeSelector', c.trim());
    const b = prompt('バッチID入力欄のCSSセレクタ（空欄で自動検出）', cfg.badgeSelector);
    if (b !== null) save('badgeSelector', b.trim());
    const r = prompt('時間切れ防止：待機中に間接打刻の画面を開き直す間隔（分。0で無効）', cfg.refreshMin);
    if (r !== null && r.trim() !== '' && !isNaN(Number(r))) save('refreshMin', Math.max(0, Number(r)));
    render();
  }
  $p('irSet').onclick = openSettings;
  GM_registerMenuCommand('間接打刻リレー：設定', openSettings);
  GM_registerMenuCommand('間接打刻リレー：診断', diagnose);
  GM_registerMenuCommand('間接打刻リレー：一時停止/再開', () => { save('enabled', !cfg.enabled); render(); });

  render();
  loop();
})();