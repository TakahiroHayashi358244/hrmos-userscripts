// ==UserScript==
// @name         XJK1 CPT別 未Pick（Picker Eligibilities のヘッダー・Rodeo の表の下）
// @namespace    gworker.xjk1.pickview
// @version      6.0.4
// @description  CPT別 未Pick の表示と進捗の送信。画面を開くたびに GitHub から安定版の本体を読み込んで動かす（フロアのPC用）
// @match        https://fc-eligibility-website.fe.aftx.amazonoperations.app/*
// @match        https://fc-picking-eligibility.fe.aft.amazonoperations.app/*
// @match        https://fclm-portal.amazon.com/*
// @match        https://fclm-portal-nrt.nrt.proxy.amazon.com/*
// @match        https://rodeo-fe.amazon.com/XJK1/*
// @match        https://rodeo-*.amazon.com/XJK1/*
// @match        https://rodeo.fe.aftx.amazonoperations.app/XJK1/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_deleteValue
// @grant        GM_notification
// @connect      raw.githubusercontent.com
// @connect      rodeo.fe.aftx.amazonoperations.app
// @connect      rodeo-fe.amazon.com
// @connect      amazon.com
// @connect      fclm-portal.amazon.com
// @connect      fclm-portal-nrt.nrt.proxy.amazon.com
// @connect      picking-console.fe.aftx.amazonoperations.app
// @connect      qifcr.fe.aftx.amazonoperations.app
// @connect      identitytoolkit.googleapis.com
// @connect      securetoken.googleapis.com
// @connect      gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/xjk1/xjk1-cptbar-dist.user.js
// @downloadURL  https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/xjk1/xjk1-cptbar-dist.user.js
// ==/UserScript==
// この小さなスクリプトだけを Tampermonkey に入れておく。
// 本体は画面を開くたびに GitHub から読み込むので、本体を直しても Tampermonkey 側の入れ替えは要らない。
// GitHub に届かないときは、前回読み込めた本体で動かす。
(function () {
  'use strict';
  const SRC = 'https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/xjk1/xjk1-cptbar.stable.js';
  const KEY = 'xjk1_code_stable';
  let ran = false;
  console.log('[XJK1] 読み込み用 6.0.4 を開始（' + location.host + '）');
  const run = (code) => {
    if (ran) return; ran = true;
    if (!code) { console.error('[XJK1] 本体を読み込めませんでした'); return; }
    console.log('[XJK1] 本体を受け取りました（' + code.length + '文字）');
    try {
      new Function('GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_addValueChangeListener', 'GM_notification', code)(
        GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM_addValueChangeListener, GM_notification);
    } catch (e) { console.error('[XJK1] 本体の実行に失敗しました', e); }
  };
  const old = () => run(GM_getValue(KEY, ''));
  GM_xmlhttpRequest({
    method: 'GET', url: SRC + '?t=' + Date.now(), timeout: 15000, headers: { 'Cache-Control': 'no-cache' },
    onload: (r) => {
      const t = r.responseText || '';
      if (r.status === 200 && t.length > 1000) { GM_setValue(KEY, t); run(t); }
      else { console.warn('[XJK1] GitHub から読み込めないため、前回の本体で動かします（HTTP ' + r.status + '）'); old(); }
    },
    onerror: () => { console.warn('[XJK1] GitHub に届かないため、前回の本体で動かします'); old(); },
    ontimeout: () => { console.warn('[XJK1] GitHub の応答がないため、前回の本体で動かします'); old(); },
  });
})();
