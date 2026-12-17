// ==UserScript==
// @name         HFO1 マスターPC（読み込み用）
// @namespace    gworker.hfo1.master
// @version      1.2.1
// @description  マスターPCのスクリプトを GitHub から読み込んで動かす。PC1：ドックマスター（IDX）から Rodeo・Picking Console・FC Eligibility を、PC2：打刻（timeClock）から間接打刻・ToT・Function Rollup・C4 を裏で開いて見守る。同じ画面を2つ開いても片方だけが動く
// @match        https://idx.fe.aftx.amazonoperations.app/*
// @match        https://*.idx-website.aft.amazon.dev/*
// @match        https://idx-website.aft.amazon.dev/*
// @match        https://qifcr.fe.aftx.amazonoperations.app/*
// @include      https://rodeo*.amazonoperations.app/*
// @include      https://rodeo-*.amazon.com/*
// @match        https://picking-console.fe.aftx.amazonoperations.app/*
// @match        https://fc-eligibility-website.fe.aftx.amazonoperations.app/*
// @match        https://menu.fe.aftx.amazonoperations.app/*
// @match        https://*.corp.amazon.com/*/timeClock*
// @match        https://*.corp.amazon.com/*/laborTrackingKiosk*
// @match        https://fcmenu-nrt-regionalized.corp.amazon.com/*
// @match        https://fclm-portal.amazon.com/reports/timeOnTask*
// @match        https://fclm-portal.amazon.com/reports/functionRollup*
// @match        https://fclm-portal-nrt.nrt.proxy.amazon.com/reports/timeOnTask*
// @match        https://fclm-portal-nrt.nrt.proxy.amazon.com/reports/functionRollup*
// @match        https://ui.ap-northeast-1.prod.c4tool.jcfs.amazon.dev/HFO1/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_notification
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// @grant        GM_getTabs
// @grant        GM_saveTab
// @grant        GM_info
// @grant        window.close
// @connect      raw.githubusercontent.com
// @connect      hooks.slack.com
// @connect      identitytoolkit.googleapis.com
// @connect      securetoken.googleapis.com
// @connect      gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app
// @connect      qifcr.fe.aftx.amazonoperations.app
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @connect      workers.dev
// @connect      indirect-relay-hfo1.takahiro884.workers.dev
// @connect      punch-relay-hfo1.takahiro884.workers.dev
// @connect      radio-lending.takahiro884.workers.dev
// @connect      *
// @updateURL    https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hfo1/hfo1-master.user.js
// @downloadURL  https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hfo1/hfo1-master.user.js
// ==/UserScript==

// この小さなスクリプトだけをマスターPCの Tampermonkey に入れる（前の IDX・Rodeo・Picking Console・FC Eligibility のスクリプトは止める）。
// 本体（hfo1/*.js）は GitHub から読む。前回読んだ本体をこのPCに残しておき、画面を開いたらすぐそれで動かし、
// 新しい版が出ていたら取りに行って入れ替える（裏の画面はすぐ読み直し、ドックマスターは操作していないときに読み直す）。
// 秘密の値（Rodeo の送信先など）は GitHub に置かず、このPCの設定（設定コード）に入れる。
(function () {
  'use strict';
  const LOADER_VER = '1.2.1';
  const BASE = 'https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hfo1/';
  const CHECK_MIN = 10;          // 新しい版を確かめる間隔（分）
  const LOCK_STALE = 3 * 60000;  // 動いているタブの合図がこれだけ途絶えたら止まったとみなす
  const BEAT_MS = 10000;
  const MOD_NAME = { idx: 'IDX（ドック連携）', rodeo: 'Rodeo（進捗の送信）', picking: 'Picking Console', elig: 'FC Eligibility',
    punch: '打刻レポーター', kiosk: '間接打刻リレー', tot: 'Time Off Task Alert', fr: 'FR Activity Monitor', c4: 'C4 オーダー送信', sup: 'マスターPC の見守り' };
  const g = (k, d) => { try { const v = GM_getValue(k, d); return v === undefined ? d : v; } catch (e) { return d; } };
  const s = (k, v) => { try { GM_setValue(k, v); } catch (e) { /* noop */ } };
  const jget = (k) => { try { return JSON.parse(g(k, '') || 'null'); } catch (e) { return null; } };
  const channel = () => (g('hfo1_channel', 'stable') === 'dev' ? 'dev' : 'stable');
  const fileOf = (mod) => BASE + mod + (channel() === 'dev' ? '.js' : '.stable.js');
  const H = location.hostname, inFrame = window.top !== window;

  // ---------- この画面で動かす本体 ----------
  // ドックマスター＝IDX の画面ならどこでも（AFT-X Menu から起動すると、別の URL で開いてから Day Schedule に移るため、URL では決めない）
  //   IDX の画面を2つ開いても、見守りが動くのは IDX を動かしている1つだけ（下の「同じ画面を2つ開いたとき」）
  // 1.2.1：PC1 の見守りは Day Schedule（ドックマスター）の画面だけ。ほかの IDX の画面（詳細・レポートなど）を開いても、ドックマスターから IDX の仕事を取らない
  //        （1.2.0 で「あとから開いた画面を使う」にしたため、ほかの IDX の画面を開くとドックマスターが止まり、ドック反映が進まなくなっていた）
  //        URL は開いたあとに変わることがある（AFT-X Menu から起動したとき）ので、その都度確かめる
  const atHome = () => { try { const p = g('hfo1_home', ''); if (p) return new RegExp(p, 'i').test(location.href); } catch (e) { /* noop */ } return /day-schedule|dockmaster/i.test(location.href) || !isIdx; };
  const isIdx = /(^|\.)idx\.fe\.aftx\.amazonoperations\.app$|idx-website\.aft\.amazon\.dev$/.test(H);
  const isFclm = /^fclm-portal(-nrt\.nrt\.proxy)?\.amazon\.com$/.test(H);
  const isCorp = /\.corp\.amazon\.com$/.test(H);
  const isPunchPage = isCorp && /\/timeClock/i.test(location.pathname);
  // 見守りを動かす画面：PC1＝IDX の画面、PC2＝打刻（timeClock）の画面
  const isHome = () => { const r = g('hfo1_role', ''); return atHome() && ((r === 'pc1' && isIdx) || (r === 'pc2' && isPunchPage)); };
  let mod = '', lock = true;
  if (H === 'qifcr.fe.aftx.amazonoperations.app') { mod = 'idx'; lock = false; }   // FCリサーチ（IDX が見えない枠で開く）
  else if (inFrame) return;                                                    // ほかの画面の枠の中では動かさない
  else if (isIdx) mod = 'idx';
  else if (/^rodeo/.test(H) && /\/ExSD/i.test(location.pathname)) mod = 'rodeo';
  else if (H === 'picking-console.fe.aftx.amazonoperations.app') mod = 'picking';
  else if (H === 'fc-eligibility-website.fe.aftx.amazonoperations.app') mod = 'elig';
  else if (isPunchPage) mod = 'punch';
  else if (isCorp) { mod = 'kiosk'; lock = /\/laborTrackingKiosk/i.test(location.pathname); }   // 間接打刻（ログインの途中の画面では本体が自分で判断する）
  else if (isFclm && /\/reports\/timeOnTask/i.test(location.pathname)) mod = 'tot';
  else if (isFclm && /\/reports\/functionRollup/i.test(location.pathname)) mod = 'fr';
  else if (H === 'ui.ap-northeast-1.prod.c4tool.jcfs.amazon.dev') mod = 'c4';
  if (mod === 'idx' && H === 'qifcr.fe.aftx.amazonoperations.app' && !inFrame) return;   // FCリサーチを普通に開いたときは何もしない

  // ---------- タブの識別（読み直しても同じ。タブを複製したときは下の確認で別のタブとして扱う） ----------
  let TAB = '';
  try { TAB = sessionStorage.getItem('hfo1_tab') || ''; if (!TAB) { TAB = Math.random().toString(36).slice(2, 10); sessionStorage.setItem('hfo1_tab', TAB); } } catch (e) { TAB = Math.random().toString(36).slice(2, 10); }
  const newTab = () => { TAB = Math.random().toString(36).slice(2, 10); try { sessionStorage.setItem('hfo1_tab', TAB); } catch (e) { /* noop */ } };

  // ---------- 本体の保存・取得 ----------
  const codeKey = (m) => 'hfo1_code_' + channel() + '_' + m;
  const verKey = (m) => 'hfo1_ver_' + channel() + '_' + m;
  function http(url, cb) {
    GM_xmlhttpRequest({
      method: 'GET', url: url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), timeout: 20000, headers: { 'Cache-Control': 'no-cache' },
      onload: (r) => cb(r.status === 200 ? (r.responseText || '') : null, r.status),
      onerror: () => cb(null, 'net'), ontimeout: () => cb(null, 'timeout'),
    });
  }
  const PARAMS = ['GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addValueChangeListener', 'GM_addStyle', 'GM_setClipboard', 'GM_notification', 'GM_openInTab', 'GM_info', 'unsafeWindow', 'HFO1', 'window', 'exportFunction', 'cloneInto', 'XPCNativeWrapper',
    'GM_registerMenuCommand', 'GM_getTabs', 'GM_saveTab'];
  const compile = (code) => new Function(...PARAMS, code);   // 書き間違いのある本体はここで弾く（保存しない）
  // 新しい版を確かめる。cb(変わったか)
  let checking = false;
  function checkUpdate(mods, cb) {
    if (checking) { if (cb) cb(false); return; }
    checking = true;
    http(BASE + 'version.json', (txt) => {
      let vj = null; try { vj = JSON.parse(txt || 'null'); } catch (e) { vj = null; }
      const vs = vj && vj[channel()];
      if (!vs) { checking = false; if (cb) cb(false); return; }
      s('hfo1_latest', JSON.stringify({ at: Date.now(), ch: channel(), v: vs, loader: vj.loader || '' }));
      const need = mods.filter((m) => vs[m] && vs[m] !== g(verKey(m), ''));
      if (!need.length) { checking = false; if (cb) cb(false); return; }
      let left = need.length, changed = false;
      need.forEach((m) => http(fileOf(m), (code) => {
        if (code && code.length > 500) {
          try { compile(code); s('hfo1_prev_' + m, g(codeKey(m), '')); s(codeKey(m), code); s(verKey(m), vs[m]); changed = true; }
          catch (e) { console.error('[HFO1] ' + m + ' ' + vs[m] + ' に書き間違いがあるため入れ替えません', e); }
        }
        if (--left === 0) { checking = false; if (cb) cb(changed); }
      }));
    });
  }

  // 本体へ渡す道具
  const secret = (name) => { const a = jget('hfo1_secret') || {}; return a[name] || null; };
  function hfo1For(m) {
    return { mod: m, ver: g(verKey(m), ''), loader: LOADER_VER, managed: true, tab: () => TAB, secret, isHome: isHome(), openSettings: () => openSettings(), names: MOD_NAME, staleMs: LOCK_STALE };
  }
  // 本体ごとに保存の名前を分ける（「本体名:名前」）。前は別々のスクリプトだったので、同じ名前を違う意味で使っている
  function store(m) {
    if (m === 'sup') return { get: GM_getValue, set: GM_setValue, del: GM_deleteValue, list: GM_listValues, on: GM_addValueChangeListener };
    const P = m + ':';
    return {
      get: (k, d) => GM_getValue(P + k, d),
      set: (k, v) => GM_setValue(P + k, v),
      del: (k) => GM_deleteValue(P + k),
      list: () => (GM_listValues() || []).filter((k) => k.indexOf(P) === 0).map((k) => k.slice(P.length)),
      on: (k, f) => GM_addValueChangeListener(P + k, (kk, o, n, r) => f(k, o, n, r)),
    };
  }
  function runCode(m, code) {
    const info = { script: { name: MOD_NAME[m] || m, version: g(verKey(m), '') || '?' }, scriptHandler: (typeof GM_info !== 'undefined' && GM_info.scriptHandler) || '' };
    const uw = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const st = store(m);
    // Firefox：本体が自分で入れていたときと同じ道具（exportFunction など）と window を渡す（ページの通信の見張りに使う）
    compile(code)(GM_xmlhttpRequest, st.get, st.set, st.del, st.list, st.on, GM_addStyle, GM_setClipboard, GM_notification, GM_openInTab, info, uw, hfo1For(m),
      window, typeof exportFunction === 'function' ? exportFunction : undefined, typeof cloneInto === 'function' ? cloneInto : undefined,
      typeof XPCNativeWrapper === 'function' ? XPCNativeWrapper : undefined,
      (n, f) => { try { return GM_registerMenuCommand(n, f); } catch (e) { return null; } },
      typeof GM_getTabs === 'function' ? GM_getTabs : (cb) => cb({}), typeof GM_saveTab === 'function' ? GM_saveTab : () => {});
  }
  function run(m) {
    const code = g(codeKey(m), '');
    if (!code) return false;
    try { runCode(m, code); return true; } catch (e) {
      console.error('[HFO1] ' + m + ' の本体が動きませんでした。前の版で動かします', e);
      const prev = g('hfo1_prev_' + m, '');
      if (prev) { try { runCode(m, prev); return true; } catch (e2) { console.error('[HFO1] 前の版も動きませんでした', e2); } }
      return false;
    }
  }

  // ---------- 同じ画面を2つ開いたとき：片方だけ動かす ----------
  const lockKey = (m) => 'hfo1_lock_' + m;
  const fresh = (l) => !!(l && l.at && Date.now() - l.at < LOCK_STALE);
  let running = false, myBeat = 0, forced = false;
  const INST = Math.random().toString(36).slice(2, 10), SINCE = Date.now();   // このページの読み込みごとの印
  const prio = () => isHome() ? 2 : 1;   // 見守りを動かす画面（ドックマスター・打刻）が優先。ほかの画面からは取られない
  function beat() {
    myBeat = Date.now();
    s(lockKey(mod), JSON.stringify({ tab: TAB, at: myBeat, url: location.href, prio: prio(), force: forced ? 1 : 0, inst: INST, since: SINCE, title: document.title || '' }));
    if (mod !== 'idx' || isHome()) s('hfo1_url_' + mod, location.href);
  }
  function canTake(force) {
    const l = jget(lockKey(mod));
    if (force || !fresh(l) || l.released) return true;   // 前のタブが閉じた・読み直した（手放した）なら引き継ぐ
    if (l.tab === TAB) return true;                  // 読み直し（同じタブ）
    return !l.force && prio() > (l.prio || 0);       // ドックマスターの画面はほかの IDX から引き継ぐ（手で「こちらで動かす」を押したタブからは取らない）
  }

  // ---------- 本体を動かす ----------
  function begin() {
    if (!lock) { if (!run(mod)) firstLoad(); return; }
    let take = false; try { take = sessionStorage.getItem('hfo1_take_' + mod) === '1'; sessionStorage.removeItem('hfo1_take_' + mod); } catch (e) { take = false; }
    let yielded = false; try { yielded = sessionStorage.getItem('hfo1_yield_' + mod) === '1'; } catch (e) { yielded = false; }
    const l = jget(lockKey(mod));
    // 1.2.0：あとから開いた画面を使う（前のタブは譲って閉じる）。「こちらで動かす」を押さなくても入れ替わる
    //        ただし、譲ったタブ（下の yieldTab）が読み直したときは取り返さない（取り合いにならないように）
    if (!take && !yielded && l && fresh(l) && l.tab !== TAB && !l.released && prio() >= (l.prio || 0)) take = true;
    if (take) { forced = true; try { sessionStorage.removeItem('hfo1_yield_' + mod); } catch (e) { /* noop */ } }
    if (!canTake(take)) { standby(); return; }
    try { sessionStorage.removeItem('hfo1_yield_' + mod); } catch (e) { /* noop */ }
    beat(); running = true;
    window.addEventListener('pagehide', () => {
      const c = jget(lockKey(mod));
      if (c && c.tab === TAB) { c.released = 1; s(lockKey(mod), JSON.stringify(c)); }
    });
    setInterval(() => {
      const c = jget(lockKey(mod));
      if (c && c.tab !== TAB && fresh(c) && !c.released && c.at > myBeat - 1000 && (c.force || (c.prio || 0) >= prio())) { yieldTab(); return; }   // 新しく開いた画面に引き継がれた
      // タブを複製すると同じ名前のタブが2つになる：あとから開いた方が別の名前になって譲る
      if (c && c.tab === TAB && c.inst && c.inst !== INST && c.at > myBeat - 1000 && (c.since || 0) < SINCE) { newTab(); location.reload(); return; }
      beat();
      if (!supStarted && isHome()) startSup();   // 開いたあとで Day Schedule に移ったとき
    }, BEAT_MS);
    // 同時に開いたときの取り合い：少し後で読み直し、ほかのタブの名前になっていたら譲る
    setTimeout(() => { const c = jget(lockKey(mod)); if (c && c.tab !== TAB && fresh(c) && !c.released && (c.prio || 0) >= prio()) yieldTab(); }, 2500 + Math.random() * 1500);
    if (!run(mod)) firstLoad();
    if (isHome()) startSup();
  }
  // 譲る：裏の画面（Rodeo など）は閉じる。人が使う画面（ドックマスター・打刻）は閉じずに止めて待つ
  let yielding = false;
  function yieldTab() {
    if (yielding) return; yielding = true; running = false;
    try { sessionStorage.setItem('hfo1_yield_' + mod, '1'); } catch (e) { /* noop */ }
    if (!isHome()) { try { window.close(); } catch (e) { /* noop */ } }
    setTimeout(() => location.reload(), 1500);   // 閉じられなかったとき：読み直して待つ（取り返さない）
  }
  // 本体がまだこのPCに無い（初めて）：取りに行き、取れたら読み直す
  function firstLoad() {
    const need = isHome() ? [mod, 'sup'] : [mod];
    checkUpdate(need, (changed) => {
      if (changed) { location.reload(); return; }
      toast('本体を GitHub から読み込めませんでした。少し待ってから読み直します');
      setTimeout(() => location.reload(), 60000);
    });
  }
  function standby() {
    const show = () => {
      const l = jget(lockKey(mod)) || {};
      banner('<b>' + esc(MOD_NAME[mod]) + '</b> はほかのタブで動いています（このタブでは止めています）', 'こちらで動かす', () => {
        s(lockKey(mod), JSON.stringify({ tab: TAB, at: Date.now(), url: location.href, prio: prio(), force: 1 }));
        try { sessionStorage.setItem('hfo1_take_' + mod, '1'); sessionStorage.removeItem('hfo1_yield_' + mod); } catch (e) { /* noop */ }
        location.reload();
      }, l.title || '');
    };
    const wait = () => { if (document.body) show(); else setTimeout(wait, 100); };
    wait();
    const waitBeat = () => s('hfo1_wait_' + mod, JSON.stringify({ tab: TAB, at: Date.now() }));   // 待っているタブがあることを見守りに知らせる（見守りは新しく開かない）
    waitBeat();
    let yielded = false; try { yielded = sessionStorage.getItem('hfo1_yield_' + mod) === '1'; } catch (e) { yielded = false; }
    const iv = setInterval(() => {
      if (canTake(false)) { clearInterval(iv); location.reload(); return; }
      // あとから開いたタブ（譲ったタブではない）が、開いたあとで同じ優先度になったとき（Day Schedule に移ったなど）は引き継ぐ
      const c = jget(lockKey(mod));
      if (!yielded && c && c.tab !== TAB && prio() >= (c.prio || 0) && SINCE > (c.since || 0)) {
        clearInterval(iv); try { sessionStorage.setItem('hfo1_take_' + mod, '1'); } catch (e) { /* noop */ } location.reload(); return;
      }
      waitBeat();
    }, 15000);
  }

  // ---------- 新しい版の確認と入れ替え ----------
  let lastInput = Date.now();
  ['pointerdown', 'keydown', 'wheel'].forEach((ev) => window.addEventListener(ev, () => { lastInput = Date.now(); }, true));
  function applyWhenIdle() {
    const idleMs = isHome() || mod === 'idx' || mod === 'punch' ? 60000 : 0;   // 人が触る画面（ドックマスター・打刻）は1分さわっていないとき
    const tryIt = () => { if (Date.now() - lastInput >= idleMs) location.reload(); else setTimeout(tryIt, 15000); };
    tryIt();
  }
  function periodic() {
    const mine = isHome() ? [mod, 'sup'] : [mod];
    checkUpdate(mine, (changed) => { if (changed && running) applyWhenIdle(); });
  }
  if (mod) {
    setTimeout(periodic, 20000 + Math.random() * 20000);
    setInterval(periodic, CHECK_MIN * 60000);
    // 見守りの画面からの指示（今すぐ更新・読み直し）
    try {
      GM_addValueChangeListener('hfo1_cmd', (k, o, n, remote) => {
        let c = null; try { c = JSON.parse(n || 'null'); } catch (e) { c = null; }
        if (!c || Date.now() - c.at > 60000) return;
        if (c.act === 'update') periodic();
        if (c.act === 'reload' && c.mod === mod && running) location.reload();
        if (c.act === 'reloadall' && running && c.tab !== TAB) location.reload();   // 設定を保存したとき：ほかの画面も新しい設定で読み直す
      });
    } catch (e) { /* noop */ }
  }

  // ---------- 見守り（ドックマスターの画面だけ） ----------
  let supStarted = false;
  function startSup() {
    if (supStarted) return;
    const code = g(codeKey('sup'), '');
    if (!code) { checkUpdate(['sup'], (ch) => { if (ch) startSup(); }); return; }
    supStarted = true;
    const go = () => { try { runCode('sup', code); } catch (e) { console.error('[HFO1] 見守りが動きませんでした', e); } };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }

  // ---------- 小さな表示 ----------
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function banner(html, btn, onBtn) {
    let b = document.getElementById('hfo1-standby');
    if (!b) { b = document.createElement('div'); b.id = 'hfo1-standby'; document.body.appendChild(b); }
    b.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483646;background:#fffbeb;color:#78350f;border:1px solid #fcd34d;border-radius:8px;padding:8px 12px;font:13px/1.4 "Yu Gothic UI","Meiryo",sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.15);display:flex;gap:10px;align-items:center';
    b.innerHTML = '<span>' + html + '</span><button type="button" style="font:inherit;font-weight:bold;padding:3px 10px;border:1px solid #d97706;border-radius:6px;background:#fff;color:#92400e;cursor:pointer">' + esc(btn) + '</button>';
    b.querySelector('button').onclick = onBtn;
  }
  function toast(t) {
    const show = () => {
      if (!document.body) { setTimeout(show, 200); return; }
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;bottom:12px;left:12px;z-index:2147483646;background:#1f2937;color:#fff;border-radius:6px;padding:6px 10px;font:12px "Yu Gothic UI","Meiryo",sans-serif';
      d.textContent = '[HFO1] ' + t; document.body.appendChild(d); setTimeout(() => d.remove(), 15000);
    };
    show();
  }

  // ---------- 設定（Tampermonkey のメニュー「HFO1 マスターPC の設定」と、見守りの画面の「設定」から開く） ----------
  function openSettings() {
    if (!document.body) return;
    let d = document.getElementById('hfo1-settings'); if (d) d.remove();
    d = document.createElement('div'); d.id = 'hfo1-settings';
    const sec = jget('hfo1_secret') || {};
    const lat = jget('hfo1_latest');
    const role = g('hfo1_role', '');
    const css = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.35);display:flex;align-items:center;justify-content:center;font:13px/1.5 "Yu Gothic UI","Meiryo",sans-serif;color:#1f2937';
    d.style.cssText = css;
    const MODS_OF = { pc1: ['idx', 'rodeo', 'picking', 'elig'], pc2: ['punch', 'kiosk', 'tot', 'fr', 'c4'] };
    const myMods = MODS_OF[role] || MODS_OF.pc1.concat(MODS_OF.pc2);
    const vers = myMods.concat('sup').map((m) => '<tr><td>' + esc(MOD_NAME[m]) + '</td><td>' + esc(g(verKey(m), '') || '－') + '</td><td>' + esc((lat && lat.ch === channel() && lat.v[m]) || '') + '</td></tr>').join('');
    d.innerHTML = '<div style="background:#fff;border-radius:10px;width:560px;max-height:90vh;overflow:auto;padding:16px 18px;box-shadow:0 10px 30px rgba(0,0,0,.25)">' +
      '<div style="display:flex;align-items:center;margin-bottom:10px"><b style="font-size:15px">HFO1 マスターPC の設定</b><span style="margin-left:auto;color:#64748b;font-size:11px">読み込み用 ' + LOADER_VER + '</span></div>' +
      '<div style="display:grid;grid-template-columns:130px 1fr;gap:8px 10px;align-items:center">' +
      '<span>このPC</span><select id="h1role"><option value="">マスターPCではない</option><option value="pc1"' + (role === 'pc1' ? ' selected' : '') + '>マスターPC 1（ドックマスター）</option><option value="pc2"' + (role === 'pc2' ? ' selected' : '') + '>マスターPC 2（打刻）</option></select>' +
      '<span>読み込む版</span><select id="h1ch"><option value="stable">安定版</option><option value="dev"' + (channel() === 'dev' ? ' selected' : '') + '>調整中の版</option></select>' +
      '<span>Rodeo の送信先</span><span>' + (sec.rodeo && sec.rodeo.token ? '設定済み' : '<b style="color:#dc2626">未設定</b>') + '</span>' +
      '</div>' +
      '<div style="margin-top:12px;display:flex;align-items:center;gap:8px">設定コード<span style="flex:1"></span><select id="h1to" title="前のスクリプトのストレージを貼るときの取り込み先"><option value="">取り込み先</option>' +
      myMods.map((m) => '<option value="' + m + '">' + esc(MOD_NAME[m]) + '</option>').join('') + '</select></div>' +
      '<textarea id="h1sec" rows="4" style="width:100%;font:12px monospace" placeholder="{ ... }"></textarea>' +
      '<table style="width:100%;margin-top:10px;border-collapse:collapse;font-size:12px"><tr style="color:#64748b"><td>本体</td><td>このPC</td><td>GitHub</td></tr>' + vers + '</table>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button id="h1upd" type="button">今すぐ更新</button><span style="flex:1"></span><button id="h1cancel" type="button">閉じる</button><button id="h1save" type="button" style="font-weight:bold">保存</button></div>' +
      '<div id="h1msg" style="margin-top:6px;color:#b91c1c;font-size:12px"></div></div>';
    d.querySelectorAll('button').forEach((b) => { b.style.cssText += ';font:inherit;padding:4px 12px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer'; });
    document.body.appendChild(d);
    const $ = (id) => d.querySelector('#' + id);
    const msg = (t) => { $('h1msg').textContent = t; };
    $('h1cancel').onclick = () => d.remove();
    d.addEventListener('click', (e) => { if (e.target === d) d.remove(); });
    $('h1upd').onclick = () => { s('hfo1_cmd', JSON.stringify({ act: 'update', at: Date.now() })); periodic(); msg('更新を確かめています（新しい版があれば、各画面が読み直します）'); };
    $('h1save').onclick = () => {
      const txt = $('h1sec').value.trim();
      let o = null;
      try { if (txt) { o = JSON.parse(txt); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; } } catch (e) { msg('設定コードの形が違います'); return; }
      // 形：① まとめた設定コード {hfo1:1, secret:{...}, import:{本体名:{名前:値}}}
      //     ② Tampermonkey の書き出し（ストレージ）{ts, data:{名前:"s文字"|"btrue"|"n数"|"o{…}"}}（取り込み先を選ぶ）
      //     ③ 秘密の値だけ {rodeo:{token, gasUrl, fcUrl}}
      const dec = (v) => {
        if (typeof v !== 'string' || !v) return v;
        const t = v[0], r = v.slice(1);
        if (t === 's') return r; if (t === 'b') return r === 'true'; if (t === 'n') return Number(r);
        if (t === 'o') { try { return JSON.parse(r); } catch (e) { return r; } }
        return v;
      };
      let secObj = null; const imp = {};
      if (o && o.hfo1) { secObj = o.secret || null; Object.assign(imp, o.import || {}); if (o.urls) Object.keys(o.urls).forEach((m) => { if (MOD_NAME[m] && o.urls[m]) s('hfo1_url_' + m, String(o.urls[m])); }); }
      else if (o && o.ts && o.data && typeof o.data === 'object') {
        const to = $('h1to').value;
        if (!to) { msg('取り込み先を選んでください'); return; }
        imp[to] = {}; Object.keys(o.data).forEach((k) => { imp[to][k] = dec(o.data[k]); });
      } else if (o) secObj = o;
      s('hfo1_role', $('h1role').value);
      s('hfo1_channel', $('h1ch').value);
      if (secObj) s('hfo1_secret', JSON.stringify(Object.assign(jget('hfo1_secret') || {}, secObj)));
      let n = 0;
      Object.keys(imp).forEach((m) => { if (!MOD_NAME[m] || m === 'sup') return; const kv = imp[m] || {}; Object.keys(kv).forEach((k) => { s(m + ':' + k, kv[k]); n++; }); });
      d.remove();
      s('hfo1_cmd', JSON.stringify({ act: 'reloadall', tab: TAB, at: Date.now() }));
      toast('保存しました' + (n ? '（前の設定 ' + n + ' 件を取り込み）' : '') + '。読み直します');
      setTimeout(() => location.reload(), 800);
    };
  }
  try { GM_registerMenuCommand('HFO1 マスターPC の設定', openSettings); } catch (e) { /* noop */ }
  try { (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).__hfo1OpenSettings = openSettings; } catch (e) { /* noop */ }
  window.__hfo1OpenSettings = openSettings;

  // ドックマスター・打刻の画面で、このPCの役割がまだ決まっていないとき：聞く
  if ((isIdx || isPunchPage) && g('hfo1_role', null) === null && atHome()) {
    const R = isIdx ? { id: 'pc1', name: 'マスターPC 1（ドックマスター）', btn: 'はい（マスターPC 1 にする）' } : { id: 'pc2', name: 'マスターPC 2（打刻）', btn: 'はい（マスターPC 2 にする）' };
    const ask = () => {
      if (!document.body) { setTimeout(ask, 300); return; }
      banner('このPCは <b>' + R.name + '</b> ですか？', R.btn, () => { s('hfo1_role', R.id); location.reload(); });
      const b = document.getElementById('hfo1-standby');
      const no = document.createElement('button'); no.type = 'button'; no.textContent = 'いいえ';
      no.style.cssText = 'font:inherit;padding:3px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer';
      no.onclick = () => { s('hfo1_role', ''); b.remove(); };
      b.appendChild(no);
    };
    setTimeout(ask, 1500);
  }

  // ---------- AFT-X Menu から起動する（見守りが開いた画面が AFT-X Menu に送り返されたとき） ----------
  //   倉庫選び（/location）→ HFO1 を押す。部門選び（/process）→ ツールコードを入れて Search（コードが無い画面は URL を開き直す）。
  //   起動した画面がトップページに出たら、開きたかったページ（Rodeo なら ExSD）へ進む。
  //   見守りが開いて3分以内のときだけ動く（人が自分で開いた AFT-X Menu には触らない）。開いたタブが複数あれば1タブ1画面ずつ受け持つ。
  const MENU = 'menu.fe.aftx.amazonoperations.app';
  const lastOpen = () => jget('hfo1_last_open') || {};
  if (H === MENU && !inFrame && g('hfo1_role', '')) {
    const SITE = 'HFO1';
    const all = lastOpen();
    const list = Object.keys(all).map((k) => all[k]).filter(Boolean);
    const mine = list.find((p) => p.tab === TAB && Date.now() - p.at < 3 * 60000);
    const pend = mine || list.filter((p) => !p.tab && !p.done && Date.now() - p.at < 3 * 60000).sort((x, y) => x.at - y.at)[0];
    const save = () => { const cur = lastOpen(); cur[pend.m] = pend; s('hfo1_last_open', JSON.stringify(cur)); };
    if (pend) {
      if (!mine) { pend.tab = TAB; save(); }   // 先に受け持ちを書く（同時に開いたタブが同じ画面を取らないように）
      const t0 = Date.now();
      const txt = (el) => (el.textContent || '').trim();
      const findText = (t) => [...document.querySelectorAll('body *')].find((el) => !el.children.length && txt(el) === t && el.offsetParent !== null);
      const press = (el) => {
        const t = el.closest('button,a,[role="button"],[role="option"],li') || el;
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((ev) => { try { t.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, view: window })); } catch (e) { /* noop */ } });
        t.click();
      };
      const setVal = (inp, v) => {
        const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        try { d.set.call(inp, v); } catch (e) { inp.value = v; }
        inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const enter = (inp) => ['keydown', 'keypress', 'keyup'].forEach((ev) => inp.dispatchEvent(new KeyboardEvent(ev, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })));
      const close = () => { pend.done = 1; save(); try { window.close(); } catch (e) { /* noop */ } };   // うまくいかないタブは閉じる（たまらないように）
      const errPage = () => /Authentication Error|^\s*5\d\d\b/i.test((document.title || '') + ' ' + ((document.body && document.body.innerText) || '').slice(0, 200));
      let siteTried = 0;
      const step = () => {
        if (Date.now() - t0 > 40000) { close(); return; }
        if (!document.body) { setTimeout(step, 300); return; }
        const cur = lastOpen()[pend.m];
        if (cur && cur.tab && cur.tab !== TAB) { location.reload(); return; }   // ほかのタブが受け持った：選び直す
        if (errPage()) {   // 「561 Authentication Error」など：少し待って開き直す（2回まで）
          if ((pend.err || 0) >= 2) { close(); return; }
          pend.err = (pend.err || 0) + 1; pend.launched = 0; save();
          setTimeout(() => { location.href = pend.url; }, 5000 + Math.random() * 5000);
          return;
        }
        if (/\/location/.test(location.pathname)) {   // 倉庫選び
          const b = findText(SITE);
          if (b) { press(b); setTimeout(step, 2500); return; }
          const inp = document.querySelector('input[placeholder*="Site" i]') || document.querySelector('input[type="text"],input[type="search"]');
          if (inp && inp.value !== SITE) setVal(inp, SITE);
          else if (inp && ++siteTried === 8) enter(inp);
          setTimeout(step, 500);
          return;
        }
        // 部門選び・ツールの検索
        const inp = document.querySelector('input[placeholder*="Tool" i],input[placeholder*="Department" i]');
        if (pend.code && inp) {
          if (pend.launched && Date.now() - pend.launched < 12000) { setTimeout(step, 1000); return; }   // 起動を待つ
          if ((pend.tries || 0) >= 2) { close(); return; }
          pend.tries = (pend.tries || 0) + 1; pend.launched = Date.now(); save();
          setVal(inp, pend.code);
          setTimeout(() => { const sb = findText('Search'); if (sb) press(sb); else enter(inp); }, 400);
          setTimeout(step, 3000);
          return;
        }
        if (inp && !pend.fwd) { pend.fwd = 1; save(); location.href = pend.url; return; }   // コードが分からない画面：URL を開き直す
        setTimeout(step, 1000);
      };
      setTimeout(step, 800);
    }
  }
  // 起動した画面がトップページに出たとき：開きたかったページへ進む（Rodeo：/HFO1/ → /HFO1/ExSD）
  if (!inFrame && H !== MENU && g('hfo1_role', '')) {
    const all = lastOpen();
    const p = Object.keys(all).map((k) => all[k]).find((x) => {
      if (!x || !x.url || !x.launched || x.fwd2 || Date.now() - x.launched > 2 * 60000) return false;
      try { return new URL(x.url).hostname === H; } catch (e) { return false; }
    });
    if (p) {
      const want = new URL(p.url).pathname.split(';')[0].replace(/\/$/, '');
      if (location.pathname.split(';')[0].replace(/\/$/, '') !== want) {
        p.fwd2 = 1; const cur = lastOpen(); cur[p.m] = p; s('hfo1_last_open', JSON.stringify(cur));
        setTimeout(() => { location.href = p.url; }, 1500);
      }
    }
  }

  if (!mod) return;
  if (mod === 'idx' || mod === 'kiosk') begin();   // IDX・間接打刻は画面の仕組みを開いてすぐ差し替えるため、すぐ動かす
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(begin, 0));
  else begin();
})();
