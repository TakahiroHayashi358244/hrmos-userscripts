// ==UserScript==
// @name         HRMOS勤怠 一括アシスト（配布版）
// @namespace    https://gworker.jp/
// @version      1.0.1
// @description  HRMOSの一括承認画面を開くたびに、GitHubから一括アシストの安定版を読み込んで動かす
// @match        https://p.ieyasu.co/*bulk_approvals*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hrmos-bulk-assist-dist.user.js
// @downloadURL  https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hrmos-bulk-assist-dist.user.js
// ==/UserScript==

// この小さなスクリプトだけをTampermonkeyに入れておく。
// 安定版の本体（hrmos-bulk-assist.stable.js）はページを開くたびにGitHubから読み込むので、
// 本体を直してもTampermonkey側の入れ替えは要らない。
// GitHubに届かないときは、前回読み込めた本体で動かす。
(async function () {
  'use strict';
  const SRC = 'https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hrmos-bulk-assist.stable.js';
  const KEY = 'hba_code_cache_dist';
  let code = '';
  try {
    const res = await fetch(SRC + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    code = await res.text();
    try { localStorage.setItem(KEY, code); } catch (e) { /* 保存できなくても動かす */ }
  } catch (e) {
    code = localStorage.getItem(KEY) || '';
    console.warn('[一括アシスト] GitHubから読み込めないため、前回の本体で動かします', e);
  }
  if (!code) { console.error('[一括アシスト] 本体を読み込めませんでした'); return; }
  window.__HBA_DIST = true; // 配布版の印（最初から本番モード・初回は自動で学習）
  try { new Function(code)(); }
  catch (e) { console.error('[一括アシスト] 本体の実行に失敗しました', e); }
})();
