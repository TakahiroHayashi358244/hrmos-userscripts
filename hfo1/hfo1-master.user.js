// ==UserScript==
// @name         HFO1 マスターPC（読み込み用）
// @namespace    gworker.hfo1.master
// @version      2.0.0
// @description  マスターPCのスクリプトを GitHub から読み込んで動かす（仕組みも中身も GitHub から読むので、このスクリプトの入れ直しはほぼ不要）。PC1：ドックマスター（IDX）から Rodeo・Picking Console・FC Eligibility を、PC2：打刻（timeClock）から間接打刻・ToT・Function Rollup・C4 を裏で開いて見守る。同じ画面を2つ開いても片方だけが動く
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

// 2.0.0：この読み込み用スクリプトは「仕組み（core）」を読んで動かすだけにした。
//   タブの見張りなどの仕組みも GitHub（hfo1/core.stable.js）から読むので、直したときにこのスクリプトを入れ直す必要はない。
//   入れ直しが要るのは、新しいサイトを足すとき（@match・@connect）と、Tampermonkey の権限（@grant）を足すときだけ。
//   前回読んだ仕組みをこのPCに残しておき、画面を開いたらすぐそれで動かす（新しい版は仕組みが自分で取りに行って入れ替える）。
(function () {
  'use strict';
  const BOOT_VER = '2.0.0';
  const BASE = 'https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hfo1/';
  const ch = GM_getValue('hfo1_channel', 'stable') === 'dev' ? 'dev' : 'stable';
  const KEY = 'hfo1_code_' + ch + '_core';
  const P = ['GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addValueChangeListener', 'GM_addStyle', 'GM_setClipboard', 'GM_notification', 'GM_openInTab', 'GM_info', 'unsafeWindow', 'HFO1', 'window', 'exportFunction', 'cloneInto', 'XPCNativeWrapper',
    'GM_registerMenuCommand', 'GM_getTabs', 'GM_saveTab', 'HFO1BOOT'];
  const A = [GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener, GM_addStyle, GM_setClipboard, GM_notification, GM_openInTab,
    typeof GM_info !== 'undefined' ? GM_info : {}, typeof unsafeWindow !== 'undefined' ? unsafeWindow : window, undefined, window,
    typeof exportFunction === 'function' ? exportFunction : undefined, typeof cloneInto === 'function' ? cloneInto : undefined, typeof XPCNativeWrapper === 'function' ? XPCNativeWrapper : undefined,
    GM_registerMenuCommand, typeof GM_getTabs === 'function' ? GM_getTabs : (cb) => cb({}), typeof GM_saveTab === 'function' ? GM_saveTab : () => {}, { ver: BOOT_VER }];
  const run = (code) => new Function(...P, code)(...A);
  const code = GM_getValue(KEY, '');
  if (code) {
    try { run(code); return; } catch (e) {
      console.error('[HFO1] 仕組みが動きませんでした。前の版で動かします', e);
      const prev = GM_getValue('hfo1_prev_core', '');
      if (prev) { try { run(prev); return; } catch (e2) { console.error('[HFO1] 前の版も動きませんでした', e2); } }
    }
  }
  // 初めて（このPCにまだ仕組みが無い）：取りに行き、取れたら読み直す（見えない枠の中では何もしない）
  if (window.top !== window) return;
  GM_xmlhttpRequest({
    method: 'GET', url: BASE + 'core' + (ch === 'dev' ? '.js' : '.stable.js') + '?t=' + Date.now(), timeout: 20000,
    onload: (r) => {
      const t = r.status === 200 ? (r.responseText || '') : '';
      if (t.length < 1000) return;
      try { new Function(...P, t); } catch (e) { console.error('[HFO1] 仕組みに書き間違いがあります', e); return; }
      GM_setValue(KEY, t);
      location.reload();
    },
  });
})();
