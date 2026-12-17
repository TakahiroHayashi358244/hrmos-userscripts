// HFO1 マスターPC 本体：見守り（ドックマスターの画面だけで動く）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。
// ・Rodeo・Picking Console・FC Eligibility を裏のタブで開き、止まったら開き直す（同じ画面が2つになっても、読み込み用スクリプトが片方だけ動かす）
// ・各画面の動き（このPCの中の合図）と、データ収集の接続状況（Rodeo が1分ごとに読んでいる全PCの状況）を、左下の枠に出す
(function () {
  'use strict';
  if (document.getElementById('hfo1-sup')) return;
  // 1.2.1：読み込み用スクリプト 1.2.0 以前の不具合への遠隔の手当て（読み込み用の入れ直しを待たずに直す）
  //   ・ドックマスターとして扱う画面を Day Schedule だけにする（読み込み用が読む設定 hfo1_home）
  //   ・Day Schedule ではない IDX の画面で見守りが動いていたら（＝この画面がドックマスターから IDX の仕事を取っていたら）、譲る
  if (GM_getValue('hfo1_role', '') === 'pc1') {
    if (!GM_getValue('hfo1_home', '')) GM_setValue('hfo1_home', 'day-schedule|dockmaster');
    if (!/day-schedule|dockmaster/i.test(location.href)) {
      // 少しで切れる「譲った印」を書く：この画面の読み込み用スクリプトは止まって待ち、Day Schedule の画面が引き継ぐ
      GM_setValue('hfo1_lock_idx', JSON.stringify({ tab: 'hfo1-yield', at: Date.now() - 3 * 60000 + 20000, prio: 2, force: 1 }));
      return;
    }
  }
  const STALE = (HFO1 && HFO1.staleMs) || 3 * 60000;
  // 1.1.0：PC2（打刻の画面）にも対応。見守る画面はPCの役割で決める
  const ROLE = GM_getValue('hfo1_role', '') === 'pc2' ? 'pc2' : 'pc1';
  const MODS_PC2 = [
    { m: 'kiosk', n: '間接打刻', url: 'https://fcmenu-nrt-regionalized.corp.amazon.com/HFO1/laborTrackingKiosk', known: true },
    { m: 'tot', n: 'ToT（Time Off Task）', url: '' },
    { m: 'fr', n: 'Function Rollup', url: '' },
    { m: 'c4', n: 'C4（オーダー）', url: '' },
  ];
  const HOME_NAME = ROLE === 'pc2' ? '打刻（この画面）' : 'IDX（この画面）';
  const TITLE = ROLE === 'pc2' ? 'マスターPC 2' : 'マスターPC 1';
  const MODS_PC1 = [
    { m: 'rodeo', n: 'Rodeo', url: 'https://rodeo.fe.aftx.amazonoperations.app/HFO1/ExSD', known: true, code: '1300', data: 'rodeoOrder/at', dataMin: 20 },
    { m: 'picking', n: 'Picking Console', url: 'https://picking-console.fe.aftx.amazonoperations.app/', data: 'pickLiveN/at', dataMin: 15 },
    { m: 'elig', n: 'FC Eligibility', url: 'https://fc-eligibility-website.fe.aftx.amazonoperations.app/' },
  ];
  const MODS = ROLE === 'pc2' ? MODS_PC2 : MODS_PC1;
  const SYS_LIST = [
    { g: 1, k: 'dock/idxMaster/at', n: 'IDX マスタPC（ドック）', lim: 3 },
    { g: 1, k: 'rodeoOrder/at', n: 'Rodeo', lim: 10 },
    { g: 1, k: 'pickLiveN/at', n: 'Picking Console Sync', lim: 5 },
    { g: 1, k: 'pickElig/at', n: 'FC Eligibility', lim: 360 },
    { g: 2, k: 'orderData/at', n: 'C4（オーダー・予備）', lim: 10, opt: true },
    { g: 2, k: 'fclm', n: 'FCLM（作業変化モニター）', lim: 30 },
    { g: 2, k: 'punch', n: '打刻監視（打刻PC）', custom: true },
    { g: 2, k: 'ind', n: '間接打刻（マスタPC）', custom: true },
  ];
  const SYS_G = { 1: 'マスタPC 1', 2: 'マスタPC 2' };
  const OPEN_WAIT = 4 * 60000;     // 開いてから動き出すまで待つ時間
  const TRY_MAX = 3, TRY_WIN = 30 * 60000;   // 30分に3回開いても動かなければ、自動で開くのをやめる（ログイン切れなど）
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? '今' : m < 60 ? m + '分前' : Math.floor(m / 60) + '時間' + (m % 60) + '分前'; };
  const dur = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)), h = Math.floor(m / 60); return h ? h + '時間' + (m % 60) + '分' : m + '分'; };
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jget = (k) => { try { return JSON.parse(GM_getValue(k, '') || 'null'); } catch (e) { return null; } };
  const jset = (k, v) => { try { GM_setValue(k, JSON.stringify(v)); } catch (e) { /* noop */ } };
  const lockOf = (m) => jget('hfo1_lock_' + m);
  // 1.0.4：画面の読み直し中（前のページが手放してから次のページが動き出すまで）は止まったとみなさない。
  //        Rodeo は送信前に自分で読み直すので、その数十秒の間に見守りが確かめると、もう1つ開いてしまっていた
  const RELOAD_GRACE = 2 * 60000;
  const alive = (l) => !!(l && l.at && Date.now() - l.at < (l.released ? RELOAD_GRACE : STALE));
  const urlOf = (x) => GM_getValue('hfo1_url_' + x.m, '') || (x.known ? x.url : '');
  const autoOn = (x) => GM_getValue('hfo1_auto_' + x.m, true) !== false;
  const handles = {};   // このページで開いたタブ（閉じるのに使う。ページを読み直すと消える）
  const tries = (m) => (jget('hfo1_tries_' + m) || []).filter((t) => Date.now() - t < TRY_WIN);
  const opened = {};

  function openTab(x, active) {
    const url = urlOf(x) || x.url;
    try { if (handles[x.m] && !handles[x.m].closed) handles[x.m].close(); } catch (e) { /* noop */ }
    handles[x.m] = GM_openInTab(url, { active: !!active, insert: true, setParent: true });
    opened[x.m] = Date.now();
    { const lo = jget('hfo1_last_open') || {}; lo[x.m] = { m: x.m, url, at: Date.now(), code: x.code || '' }; jset('hfo1_last_open', lo); }   // code：AFT-X Menu のツールコード   // AFT-X Menu で倉庫を聞かれたとき、読み込み用スクリプトが HFO1 を選んでこの画面へ進む
    GM_setValue('hfo1_opened_' + x.m, Date.now());
    if (!active) jset('hfo1_tries_' + x.m, tries(x.m).concat(Date.now()));
    else jset('hfo1_tries_' + x.m, []);
  }
  const cmd = (act, m) => jset('hfo1_cmd', { act, mod: m, at: Date.now() });

  // ---------- 止まった画面を開き直す ----------
  const dataReload = {};
  // 1.0.2：画面は1つずつ開く（AFT-X のログインの受け渡しを同時にすると、どれかが「561 Authentication Error」になるため）
  const SEQ_MS = 45000;
  const lastAnyOpen = () => Math.max(0, ...MODS.map((y) => {
    const op = GM_getValue('hfo1_opened_' + y.m, 0) || 0;
    return alive(lockOf(y.m)) && (lockOf(y.m).at > op) ? 0 : op;   // もう動き出した画面は待たない
  }));
  function tick() {
    const sys = jget('rodeo:rss_sys_cache');
    let openedNow = Date.now() - lastAnyOpen() < SEQ_MS;
    MODS.forEach((x) => {
      const l = lockOf(x.m);
      if (alive(l)) {
        jset('hfo1_tries_' + x.m, []);
        // 動いているのにデータが届いていない：読み直す（20分に1回まで）
        const v = sys && sys.v && sys.v[x.data];
        if (x.data && sys && Date.now() - sys.at < 5 * 60000 && typeof v === 'number' && Date.now() - v > x.dataMin * 60000 &&
            Date.now() - (dataReload[x.m] || 0) > 20 * 60000 && Date.now() - (GM_getValue('hfo1_opened_' + x.m, 0) || 0) > OPEN_WAIT) {
          dataReload[x.m] = Date.now(); cmd('reload', x.m);
        }
        return;
      }
      if (!autoOn(x) || !urlOf(x)) return;
      const w = jget('hfo1_wait_' + x.m);
      if (w && Date.now() - w.at < 40000) return;   // 待っているタブがあれば、そのタブが引き継ぐ
      if (Date.now() - (GM_getValue('hfo1_opened_' + x.m, 0) || 0) < OPEN_WAIT) return;
      if (tries(x.m).length >= TRY_MAX) return;
      if (openedNow) return;   // ほかの画面を開いている途中：次の回に開く
      openedNow = true;
      openTab(x, false);
    });
    draw();
  }

  // ---------- 表示 ----------
  const box = document.createElement('div'); box.id = 'hfo1-sup';
  document.body.appendChild(box);
  const st = document.createElement('style');
  st.textContent = '#hfo1-sup{position:fixed;left:12px;bottom:12px;z-index:2147483600;font:12px/1.35 "Yu Gothic UI","Meiryo",Arial,sans-serif;color:#1f2937;background:#fff;border:1px solid #d5d9d9;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.16);padding:6px 9px}' +
    '#hfo1-sup .hd{display:flex;align-items:center;gap:8px;font-weight:bold;cursor:pointer;user-select:none;white-space:nowrap}#hfo1-sup .hd small{font-weight:normal;color:#64748b}' +
    '#hfo1-sup i{width:9px;height:9px;border-radius:50%;background:#cbd5e1;flex:none;display:inline-block}#hfo1-sup i.ok{background:#22c55e}#hfo1-sup i.wn{background:#f59e0b}#hfo1-sup i.ng{background:#ef4444}' +
    '#hfo1-sup .gs{display:flex;gap:8px;margin-top:6px;align-items:flex-start}#hfo1-sup .grp{border:1px solid #e2e8f0;border-radius:7px;padding:3px 8px;min-width:250px}' +
    '#hfo1-sup .gt{font-size:10.5px;font-weight:bold;color:#475569;padding:1px 0 2px}' +
    '#hfo1-sup .r{display:flex;align-items:center;gap:6px;padding:2px 0;border-top:1px solid #f1f5f9;white-space:nowrap}#hfo1-sup .r b{font-weight:600;flex:1}' +
    '#hfo1-sup span.ng{color:#dc2626;font-weight:bold}#hfo1-sup span.wn{color:#b45309;font-weight:bold}#hfo1-sup span.mu{color:#64748b}' +
    '#hfo1-sup button{font:inherit;font-size:11px;padding:1px 7px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;color:#334155;cursor:pointer}#hfo1-sup button:hover{border-color:#64748b}' +
    '#hfo1-sup .hd .rt{margin-left:auto;font-weight:normal;color:#475569}';
  document.head.appendChild(st);
  let min = GM_getValue('hfo1_sup_min', ROLE === 'pc2');   // PC2 は打刻の画面なので、最初はたたんでおく

  // 1.2.0：「このPCの画面」と「マスタPC（このPC）」を1つにまとめた。1行に、タブの状態とデータが届いた時刻を並べる
  //   丸の色：タブが止まっている・データが遅れている、のどちらかがあれば黄・赤
  const HOME_SYS = ROLE === 'pc2' ? '' : 'dock/idxMaster/at';
  const SYS_OF = { rodeo: 'rodeoOrder/at', picking: 'pickLiveN/at', elig: 'pickElig/at', kiosk: 'ind', fr: 'fclm', c4: 'orderData/at' };
  const MY_G = ROLE === 'pc2' ? 2 : 1;
  function sysState() {   // 接続状況（Rodeo が1分ごとに読んでいる）を項目ごとに {s, tx}
    const c = jget('rodeo:rss_sys_cache'), st = {};
    const now = Date.now(), v0 = (c && c.v) || {};
    const old = !c || now - c.at > 5 * 60000;
    SYS_LIST.forEach((x) => {
      const v = v0[x.k]; let s = '', tx = old ? '－' : '確認中…';
      if (!old) {
        if (x.custom) { if (v) { s = v.st; tx = v.tx; } }
        else if (v === 'err') { s = 'ng'; tx = '読めません'; }
        else if (v !== undefined) {
          if (!v) { s = x.opt ? '' : 'ng'; tx = 'データなし'; }
          else { const m = Math.max(0, Math.round((now - v) / 60000)); s = m <= x.lim ? 'ok' : x.opt ? 'wn' : m <= x.lim * 3 ? 'wn' : 'ng'; tx = hm(v) + '（' + (m < 1 ? '今' : m + '分前') + '）' + (s === 'ok' ? '' : '・止まっています'); }
        }
      }
      st[x.k] = { s, tx, bad: s === 'ng' || (s === 'wn' && !x.opt) };
    });
    return { st, at: c && c.at, old, start: c && c.st, none: !c };
  }
  const worse = (a, b) => { const r = { '': 0, ok: 1, wn: 2, ng: 3 }; return (r[a] || 0) >= (r[b] || 0) ? a : b; };
  const row = (cls, name, txCls, tx, btn) => '<div class="r"><i class="' + cls + '"></i><b>' + esc(name) + '</b><span class="' + txCls + '">' + esc(tx) + '</span>' + (btn || '') + '</div>';
  function myRows(y) {
    const rows = []; let bad = 0;
    const d = (k) => (k && !y.old && y.st[k]) || null;
    // この画面（IDX・打刻）
    const hd = d(HOME_SYS);
    if (hd && hd.bad) bad++;
    rows.push(row(hd ? hd.s : 'ok', HOME_NAME, hd && hd.s !== 'ok' ? hd.s : 'mu', hd ? hd.tx : '動いています'));
    MODS.forEach((x) => {
      const l = lockOf(x.m), ok = alive(l), url = urlOf(x), tr = tries(x.m).length;
      const op = GM_getValue('hfo1_opened_' + x.m, 0) || 0;
      const dd = d(SYS_OF[x.m]);
      if (ok) {   // タブは動いている：データの時刻を出す
        const cls = dd ? worse('ok', dd.s || 'ok') : 'ok';
        if (dd && dd.bad) bad++;
        rows.push(row(cls, x.n, cls === 'ok' ? 'mu' : cls, dd ? dd.tx : '動いています', '<button data-a="reload" data-m="' + x.m + '">読み直し</button>'));
        return;
      }
      let cls = '', tx = '', btn = '';
      if (!url) { tx = '未登録'; btn = '<button data-a="open" data-m="' + x.m + '">開く</button>'; }
      else if (tr >= TRY_MAX) { cls = 'ng'; tx = '開いても動きません'; btn = '<button data-a="open" data-m="' + x.m + '">開く</button>'; bad++; }
      else if (!autoOn(x)) { cls = 'wn'; tx = '止めています'; btn = '<button data-a="auto" data-m="' + x.m + '">自動で開く</button>'; }
      else if (Date.now() - op < OPEN_WAIT) { cls = 'wn'; tx = '開いています…'; }
      else { cls = 'wn'; tx = '確認中…'; bad++; }
      rows.push(row(cls, x.n, cls || 'mu', tx, btn));
    });
    return { html: rows.join(''), bad };
  }
  function otherRows(y, g) {   // もう1台のPC（接続状況だけ）
    let bad = 0;
    const html = SYS_LIST.filter((x) => x.g === g).map((x) => {
      const z = y.st[x.k] || { s: '', tx: '－' };
      if (!y.old && z.bad) bad++;
      return row(z.s, x.n, z.s === 'ok' ? 'mu' : z.s, z.tx);
    }).join('');
    return { html, bad };
  }
  function draw() {
    const y = sysState(), t = myRows(y);
    const og = MY_G === 1 ? 2 : 1, o = y.none ? null : otherRows(y, og);
    const bad = t.bad + (o ? o.bad : 0);
    const dot = bad ? 'ng' : 'ok';
    let html = '<div class="hd"><i class="' + dot + '"></i>' + TITLE +
      (bad ? '<span class="ng">止まっている所 ' + bad + '</span>' : '') +
      '<small>' + (y.at && !y.old ? hm(y.at) + ' 時点' : '') + '　' + (min ? '＋ 開く' : '－ たたむ') + '</small>' +
      (y.start ? '<span class="rt">Rodeo 起動 <b>' + hm(y.start) + '</b>（' + dur(Date.now() - y.start) + '）</span>' : '') + '</div>';
    if (!min) {
      html += '<div class="gs"><div class="grp"><div class="gt">' + esc(SYS_G[MY_G]) + '（このPC）</div>' + t.html + '</div>' +
        (o ? '<div class="grp"><div class="gt">' + esc(SYS_G[og]) + '</div>' + o.html + '</div>' : '') + '</div>' +
        '<div style="display:flex;gap:6px;margin-top:5px;justify-content:flex-end"><button data-a="set">設定</button></div>';
    }
    if (box.__h !== html) { box.innerHTML = html; box.__h = html; }
  }
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) { if (e.target.closest('.hd')) { min = !min; GM_setValue('hfo1_sup_min', min); draw(); } return; }
    const a = b.dataset.a, x = MODS.find((y) => y.m === b.dataset.m);
    if (a === 'set') { if (HFO1 && HFO1.openSettings) HFO1.openSettings(); return; }
    if (!x) return;
    if (a === 'reload') cmd('reload', x.m);
    if (a === 'open') { GM_setValue('hfo1_auto_' + x.m, true); openTab(x, true); }
    if (a === 'auto') { GM_setValue('hfo1_auto_' + x.m, true); jset('hfo1_tries_' + x.m, []); GM_setValue('hfo1_opened_' + x.m, 0); setTimeout(tick, 300); }
    draw();
  });

  draw();
  setInterval(draw, 5000);
  setTimeout(tick, 25000);       // 開いたばかりのときは、ほかのタブの合図が届くのを少し待つ
  setInterval(tick, 30000);
})();
