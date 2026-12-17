// HFO1 マスターPC 本体：FC Eligibility 氏名・会社名表示（元の版 1.3.0）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(function () {
  'use strict';

  // ---------------- 設定 ----------------
  const API = 'https://radio-lending.takahiro884.workers.dev/api/mobile/attendees';
  const REFRESH_MS = 3 * 60 * 1000;   // 自動更新の間隔（3分）

  // ---------------- 配置ダッシュボードへの送信（v1.1） ----------------
  //   この画面（Summary など LOGIN と Pick Area が並ぶ表）に出ている人ごとの Pick Area を、変わったときだけ送る
  //   v1.2：表が書き換わったら2秒後に送る（今までは1分ごとに見ていた。1分ごとの確認は予備として残す）
  //   Picking Console では「今のゾーンが終わると切り替わる予約」が見えないため、配置ダッシュボードで「予約」として出すのに使う
  const FB_API_KEY = "AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM";
  const FB_DB = "https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app";
  // ---- Firebase 通信（C4 送信と同じ匿名ログイン） ----
  function req(method, url, body, headers) {
      const viaGM = () => new Promise((ok, ng) => GM_xmlhttpRequest({
          method, url,
          data: body == null ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
          headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
          timeout: 30000,
          onload: r => {
              let j = null; try { j = JSON.parse(r.responseText); } catch (e) {}
              const etag = ((r.responseHeaders || "").match(/^etag:\s*(.+)$/im) || [])[1];
              const res = { status: r.status, json: j, etag: etag ? etag.trim() : "" };
              (r.status >= 200 && r.status < 300) ? ok(res) : ng(Object.assign(new Error(r.status + " " + (r.responseText || "").slice(0, 200)), res));
          },
          onerror: () => ng(new Error("通信エラー")),
          ontimeout: () => ng(new Error("タイムアウト"))
      }));
      // v1.3：Firebase の読み書きは fetch で（拡張機能のメモリをためない）
      if (fbCanDirect(url, headers)) return fbViaDirect(method, url, body, Object.assign({ "Content-Type": "application/json" }, headers || {}), viaGM);
      return viaGM();
  }
  // ---- Firebase との通信は、まずブラウザの通常の通信（fetch）で行う ----
  //   Tampermonkey 経由（GM_xmlhttpRequest）は中身が拡張機能を通り、Firefox では拡張機能のメモリがたまり続ける
  //   （タブのリロードでは減らない）。fetch ならタブの中で片付く。Firebase の読み書きの量は変わらない。
  //   担当の取り合い（X-Firebase-ETag・if-match を使う書き込み）だけは、確実に動く Tampermonkey 経由のまま。
  //   fetch で通信そのものができない環境なら、以後は Tampermonkey 経由に戻す
  let fbDirectNg = false;
  function fbDirect(method, url, body, headers) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const tm = setTimeout(() => { if (ac) ac.abort(); }, 30000);
    const h = Object.assign({}, headers || {});
    if (body == null) delete h['Content-Type'];
    const opt = { method, headers: h, credentials: 'omit', cache: 'no-store' };
    if (body != null) opt.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (ac) opt.signal = ac.signal;
    return fetch(url, opt).then((r) => r.text().then((t) => {
      clearTimeout(tm);
      let j = null; try { j = JSON.parse(t); } catch (e) { /* noop */ }
      const res = { status: r.status, json: j, etag: '' };
      if (r.status >= 200 && r.status < 300) return res;
      throw Object.assign(new Error(r.status + ' ' + String(t || '').slice(0, 160)), res, { fbHttp: true });
    }), (e) => { clearTimeout(tm); if (e && e.name === 'AbortError') throw Object.assign(new Error('タイムアウト'), { fbHttp: true }); throw e; });
  }
  function fbCanDirect(url, headers) {
    return !fbDirectNg && typeof fetch === 'function' && /firebasedatabase\.app/.test(url) &&
      !Object.keys(headers || {}).some((k) => /^(if-match|x-firebase-etag)$/i.test(k));
  }
  function fbViaDirect(method, url, body, headers, viaGM) {
    return fbDirect(method, url, body, headers).catch((e) => {
      if (e && e.fbHttp) throw e;   // Firebase の返事がエラー（権限など）はそのまま返す
      fbDirectNg = true;
      console.warn('Firebase への直接の通信ができないため、Tampermonkey 経由に切り替えます', e);
      return viaGM();
    });
  }
  async function token() {
      const t = GM_getValue("fbTok", null);
      if (t && t.idToken && t.exp > Date.now() + 60000) return t.idToken;
      let r = null;
      if (t && t.refreshToken) {
          try {
              const x = await req("POST", "https://securetoken.googleapis.com/v1/token?key=" + FB_API_KEY,
                  "grant_type=refresh_token&refresh_token=" + encodeURIComponent(t.refreshToken),
                  { "Content-Type": "application/x-www-form-urlencoded" });
              r = { idToken: x.json.id_token, refreshToken: x.json.refresh_token, expiresIn: x.json.expires_in };
          } catch (e) { r = null; }
      }
      if (!r) {
          const x = await req("POST", "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + FB_API_KEY, { returnSecureToken: true });
          r = x.json;
      }
      GM_setValue("fbTok", { idToken: r.idToken, refreshToken: r.refreshToken, exp: Date.now() + (Number(r.expiresIn) || 3600) * 1000 });
      return r.idToken;
  }

  const url = (path, tok) => `${FB_DB}/${path}.json?auth=${encodeURIComponent(tok)}`;
  let eligSent = '', eligAt = '', eligErr = '';
  function readElig() {
    const by = {};
    const tables = document.querySelectorAll('table, [role="table"], [role="grid"]');
    for (const tb of tables) {
      const rows = Array.from(tb.querySelectorAll('tr, [role="row"]'));
      let iLogin = -1, hdr = null;
      for (const r of rows) { const cs = cellsOf(r).map(c => textOf(c).toUpperCase()); const l = cs.indexOf('LOGIN'); if (l >= 0) { iLogin = l; hdr = r; break; } }
      if (iLogin < 0) continue;
      for (const r of rows) {
        if (r === hdr) continue;
        const cs = cellsOf(r); if (cs.length <= iLogin) continue;
        const login = textOf(cs[iLogin]).toLowerCase(); if (!login || /[.#$\[\]\/]/.test(login)) continue;
        const areas = new Set();
        cs.forEach((c, i) => { if (i === iLogin) return; (textOf(c).match(/\bp\d+-[a-z](?:_[a-z]+)?\b/gi) || []).forEach(a => areas.add(a.toLowerCase())); });
        by[login] = [...areas];
      }
    }
    return by;
  }
  async function sendElig() {
    try {
      const by = readElig(), n = Object.keys(by).length;
      if (!n) return;   // 表が出ていないページでは送らない（前回の分を残す）
      const sig = JSON.stringify(by);
      if (sig === eligSent && Date.now() - (sendElig.at || 0) < 10 * 60000) return;
      const tok = await token();
      await req('PUT', url('pickElig', tok), { at: Date.now(), n, by });
      eligSent = sig; sendElig.at = Date.now(); eligErr = ''; eligAt = new Date().toTimeString().slice(0, 5);
    } catch (e) { eligErr = String(e.message || e).slice(0, 60); }
    renderPill();
  }

  // ---------------- 状態 ----------------
  let MAP = {};          // alias(小文字) → { names:[], company, state: 'in' | 'out' | 'master' }
  let lastAt = '';       // 最終取得時刻
  let lastErr = '';
  let stat = { total: 0, hit: 0 };

  GM_addStyle(`
    .gwx-tag{display:block;margin-top:3px;font-size:12px;line-height:1.35;color:#1d4ed8;font-weight:600;white-space:nowrap}
    .gwx-tag .gwx-co{color:#475569;font-weight:400;margin-left:6px}
    .gwx-tag .gwx-st{display:inline-block;margin-left:6px;padding:0 5px;border-radius:3px;font-size:11px;font-weight:400;background:#e2e8f0;color:#475569}
    .gwx-tag.gwx-out{color:#64748b}
    .gwx-tag.gwx-none{color:#b91c1c;font-weight:400}
    #gwx-pill{position:fixed;right:10px;bottom:10px;z-index:99999;font:12px/1.4 sans-serif;background:#1e293b;color:#fff;
      border-radius:14px;padding:4px 10px;box-shadow:0 1px 4px rgba(0,0,0,.3);display:flex;gap:8px;align-items:center;opacity:.85;user-select:none}
    #gwx-pill:hover{opacity:1}
    #gwx-pill.gwx-err{background:#b91c1c}
    #gwx-pill.gwx-min{padding:0;width:12px;height:12px;border-radius:50%;cursor:pointer}
    #gwx-pill.gwx-min > *{display:none}
    #gwx-pill button{all:unset;cursor:pointer;padding:0 2px;color:#cbd5e1}
    #gwx-pill button:hover{color:#fff}
  `);

  // ---------------- データ取得 ----------------
  function load() {
    GM_xmlhttpRequest({
      method: 'GET',
      url: API + '?_=' + Date.now(),
      timeout: 20000,
      onload: (r) => {
        if (r.status !== 200) { fail('HTTP ' + r.status); return; }
        try { build(JSON.parse(r.responseText)); } catch (e) { fail('解析エラー'); return; }
        lastErr = '';
        lastAt = new Date().toTimeString().slice(0, 5);
        GM_setValue('cache', JSON.stringify({ at: lastAt, map: MAP }));
        apply(true);
      },
      onerror: () => fail('通信エラー'),
      ontimeout: () => fail('タイムアウト'),
    });
  }
  function fail(msg) { lastErr = msg; renderPill(); }

  // 出勤者一覧 → エイリアス別の表示情報
  function build(j) {
    const aliases = j.aliases || {};   // バッチID(大文字) → エイリアス
    const emp = j.emp || {};           // バッチID(大文字) → { name }
    const m = {};
    for (const x of (j.list || [])) {
      const badge = String(x.key || '').trim().toUpperCase();
      const alias = String(aliases[badge] || '').trim().toLowerCase();
      if (!alias) continue;
      // 貸アカウントは手入力名、通常は貸出時の名前（なければマスタ名）
      const name = (x.inputName || '').trim() || (x.accountName || '').trim() || ((emp[badge] || {}).name || '');
      const active = !(x.returnTime || '').trim();
      const cur = m[alias] || (m[alias] = { act: [], ret: [], company: '' });
      (active ? cur.act : cur.ret).push({ name, company: x.company || '', t: x.lendTime || '' });
    }
    const out = {};
    for (const [alias, v] of Object.entries(m)) {
      // 稼働中（IDカード未返却）の人を優先。同じアカウントを複数人が使っていれば併記
      const src = v.act.length ? v.act : v.ret.sort((a, b) => (b.t > a.t ? 1 : -1)).slice(0, 1);
      const names = [...new Set(src.map(s => s.name).filter(Boolean))];
      const company = [...new Set(src.map(s => s.company).filter(Boolean))].join('／');
      out[alias] = { names, company, state: v.act.length ? 'in' : 'out' };
    }
    // 本日の出勤記録がない人は社員マスタの氏名だけ出す
    for (const [badge, a] of Object.entries(aliases)) {
      const alias = String(a || '').trim().toLowerCase();
      if (!alias || out[alias] || !emp[badge] || !emp[badge].name) continue;
      out[alias] = { names: [emp[badge].name], company: '', state: 'master' };
    }
    MAP = out;
  }

  // ---------------- 盤面への差し込み ----------------
  const cellsOf = (row) => Array.from(row.querySelectorAll(':scope > td, :scope > th, :scope > [role="cell"], :scope > [role="gridcell"], :scope > [role="columnheader"]'));
  const textOf = (el) => Array.from(el.childNodes)
    .filter(n => !(n.nodeType === 1 && n.classList.contains('gwx-tag')))
    .map(n => n.textContent).join('').trim();

  function apply(force) {
    let total = 0, hit = 0;
    const tables = document.querySelectorAll('table, [role="table"], [role="grid"]');
    for (const tb of tables) {
      const rows = Array.from(tb.querySelectorAll('tr, [role="row"]'));
      // 見出し行から LOGIN と NAME の列位置を探す
      let iLogin = -1, iName = -1, hdr = null;
      for (const r of rows) {
        const cs = cellsOf(r).map(c => textOf(c).toUpperCase());
        const l = cs.indexOf('LOGIN');
        if (l >= 0) { iLogin = l; iName = cs.indexOf('NAME'); hdr = r; break; }
      }
      if (iLogin < 0) continue;
      if (iName < 0) iName = iLogin;
      for (const r of rows) {
        if (r === hdr) continue;
        const cs = cellsOf(r);
        if (cs.length <= Math.max(iLogin, iName)) continue;
        const login = textOf(cs[iLogin]).toLowerCase();
        if (!login) continue;
        total++;
        const info = MAP[login];
        if (info) hit++;
        const sig = login + '|' + (info ? JSON.stringify(info) : '-');
        let tag = cs[iName].querySelector(':scope > .gwx-tag');
        if (tag && tag.dataset.sig === sig && !force) continue;
        if (!tag) { tag = document.createElement('span'); tag.className = 'gwx-tag'; cs[iName].appendChild(tag); }
        if (tag.dataset.sig === sig) continue;
        tag.dataset.sig = sig;
        tag.className = 'gwx-tag';
        tag.textContent = '';
        if (!info) {
          tag.classList.add('gwx-none');
          tag.textContent = '未登録';
        } else {
          tag.append(info.names.join('／') || '（氏名なし）');
          if (info.company) { const c = document.createElement('span'); c.className = 'gwx-co'; c.textContent = info.company; tag.append(c); }
          if (info.state !== 'in') {
            tag.classList.add('gwx-out');
            const s = document.createElement('span'); s.className = 'gwx-st';
            s.textContent = info.state === 'out' ? '返却済' : '本日未出勤';
            tag.append(s);
          }
        }
      }
    }
    stat = { total, hit };
    renderPill();
  }

  // ---------------- 小さな状態表示（右下） ----------------
  let pill;
  function renderPill() {
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'gwx-pill';
      pill.innerHTML = '<span id="gwx-msg"></span><button id="gwx-re" title="今すぐ更新">更新</button><button id="gwx-x" title="最小化">−</button>';
      document.body.appendChild(pill);
      pill.querySelector('#gwx-re').onclick = (e) => { e.stopPropagation(); load(); };
      pill.querySelector('#gwx-x').onclick = (e) => { e.stopPropagation(); setMin(true); };
      pill.onclick = () => { if (pill.classList.contains('gwx-min')) setMin(false); };
      setMin(GM_getValue('min', false));
    }
    pill.classList.toggle('gwx-err', !!lastErr);
    pill.title = lastErr ? '取得失敗：' + lastErr : '機器管理と照合 ' + stat.hit + '/' + stat.total + '（' + (lastAt || '--:--') + ' 取得）';
    pill.querySelector('#gwx-msg').textContent = lastErr
      ? '取得失敗（' + lastErr + '）'
      : '照合 ' + stat.hit + '/' + stat.total + ' ・ ' + (lastAt || '--:--') + (eligErr ? ' ・ 送信エラー' : eligAt ? ' ・ 送信 ' + eligAt : '');
  }
  function setMin(v) { pill.classList.toggle('gwx-min', !!v); GM_setValue('min', !!v); }

  // ---------------- 起動 ----------------
  try { const c = JSON.parse(GM_getValue('cache', '')); MAP = c.map || {}; lastAt = c.at || ''; } catch (e) { /* 初回 */ }

  let timer = 0, eTimer = 0;
  const mo = new MutationObserver((muts) => {
    // 自分が差し込んだ表示の変化は無視
    if (muts.every(m => (m.target.closest && m.target.closest('.gwx-tag, #gwx-pill')))) return;
    clearTimeout(timer); timer = setTimeout(() => apply(false), 300);
    clearTimeout(eTimer); eTimer = setTimeout(sendElig, 2000);   // v1.2：表が変わったらすぐ送る（変わっていなければ送らない）
  });
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });

  apply(true);
  load();
  setInterval(load, REFRESH_MS);
  setTimeout(sendElig, 3000);
  setInterval(sendElig, 60000);
})();