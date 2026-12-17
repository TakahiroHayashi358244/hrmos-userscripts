// HFO1 マスターPC 本体：FR Activity Monitor（FCLM）（元の版 2.7.3）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(function () {
  'use strict';

  // ===================== 設定 =====================
  const CFG = {
    POLL_MIN: 15,       // 確認間隔（分）。15分区間の終わり＋BACKFILL_LAG_MIN の時刻（:10 :25 :40 :55）にそろえて動く
    FULL_SCAN_MIN: 60,  // 全プロセスを再スキャンする間隔（分）。人の配置が落ち着いているとき
    FULL_SCAN_FAST_MIN: 15, // 全件スキャンで監視対象が増えた（始業直後など）・まだ誰もいないときは、この間隔で次の全件スキャン
    CONCURRENCY: 2,     // 同時に取得するプロセス数
    STALE_MIN: 30,      // 最後にJobsが増えてからこの分数以内なら「直近作業あり」
    HOUR_EPS: 0.004,    // Paid Hours の変化とみなす最小値（時間）
    RECENT_MIN: 60,     // 直近窓の長さ（分）。全件スキャン直後に、人がいるプロセスだけIntradayで取得
    RECENT_VALID_MIN: 30, // 直近窓の結果を「状態」の判定に使う有効時間（分）
    INTRADAY_STEP: 15,  // Intradayの分の刻み（FCLMの選択肢に合わせる）
    BACKFILL_MIN: 15,   // 区間（分）。確認のたびに、終わった区間の実績を Intraday で取り、間接打刻管理へ送る（INTRADAY_STEP と同じにする）
    BACKFILL_LAG_MIN: 10, // FCLMの反映遅れ。区間が終わってこの分数たってから取る（取り残しは全件スキャン時の直前1時間の取り直しで補正）
    DAY_START_HOUR: 5,  // 営業日の始まり（間接打刻管理と同じ5:00）
    NIGHT_BACK_HOURS: 5, // 埋め戻しは営業日の始まりのさらにこの時間前から（前日の夜勤の 0:00〜5:00 を取りこぼさないため）
    // プロセス名（なければ機能名）から大分類を決める。上から順に最初に当たったもの
    CAT_RULES: [
      [/stow/i, 'Stow'],
      [/pick/i, 'Pick'],
      [/pack/i, 'Pack'],
      [/receiv|rcv|decant|prep|dock/i, 'Receive'],
    ],
  };
  const SYNC_KEY = 'frActMon_sync';   // 間接打刻管理への送信設定 {url, key}
  const LS_KEY = 'frActMon_v2';
  const PID_KEY = 'frActMon_pids';

  // ===================== 共通 =====================
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const num = (s) => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? 0 : v; };
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const hhmm = (t) => (t ? new Date(t).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }) : '-');

  // ページのProcessプルダウンから選択肢を集める
  function processOptions() {
    const sels = [...document.querySelectorAll('select')];
    const sel = sels.find((s) => /process/i.test(s.name || s.id)) ||
      sels.find((s) => [...s.options].filter((o) => /^\d{6,}$/.test(o.value)).length > 5);
    if (!sel) return [];
    return [...sel.options].filter((o) => /^\d{6,}$/.test(o.value)).map((o) => ({ id: o.value, name: txt(o) }));
  }
  let pnameCache = null;
  function processName(pid) {
    if (!pnameCache) pnameCache = Object.fromEntries(processOptions().map((o) => [o.id, o.name]));
    return pnameCache[pid] || '';
  }
  function catOf(pid, fn) {
    for (const src of [processName(pid), fn]) {
      for (const [re, c] of CFG.CAT_RULES) if (re.test(src || '')) return c;
    }
    return 'Other';
  }
  function savedPids() {
    try { const a = JSON.parse(localStorage.getItem(PID_KEY) || 'null'); return Array.isArray(a) && a.length ? a.map(String) : null; } catch (e) { return null; }
  }
  // 全件スキャンの対象（プロセス選択で絞っていればその範囲、なければプルダウン全件）
  function universePids() {
    const s = savedPids();
    if (s) return s;
    const all = processOptions().map((o) => o.id);
    if (all.length) return all;
    return [new URL(location.href).searchParams.get('processId') || ''];
  }
  function scopeKey() {
    const u = new URL(location.href);
    const s = savedPids();
    return (u.searchParams.get('warehouseId') || '') + '|' + (s ? s.join(',') : 'ALL');
  }

  // ===================== 状態 =====================
  let state = load();
  function blank() {
    return {
      day: today(), scope: scopeKey(),
      snap: null, diff: null, lastActive: {},
      active: [], lastFull: 0, fullInfo: null,
      lastCheck: 0, error: '', recent: null, recentError: '',
    };
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (s && s.day === today() && s.scope === scopeKey()) return s;
    } catch (e) { /* ignore */ }
    return blank();
  }
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  // ===================== 解析 =====================
  function headerGrid(table) {
    let rows = table.tHead ? [...table.tHead.rows] : [];
    if (!rows.length) {
      for (const r of table.rows) { if (r.querySelector('td')) break; rows.push(r); }
    }
    const grid = [];
    rows.forEach((tr, ri) => {
      grid[ri] = grid[ri] || [];
      let ci = 0;
      for (const cell of tr.cells) {
        while (grid[ri][ci] !== undefined) ci++;
        const rs = cell.rowSpan || 1, cs = cell.colSpan || 1, t = txt(cell);
        for (let r = 0; r < rs; r++) {
          grid[ri + r] = grid[ri + r] || [];
          for (let c = 0; c < cs; c++) grid[ri + r][ci + c] = t;
        }
        ci += cs;
      }
    });
    const ncol = Math.max(0, ...grid.map((r) => r.length));
    const cols = [];
    for (let c = 0; c < ncol; c++) {
      cols.push(grid.map((r) => r[c] || '').filter((v, i, a) => v && a.indexOf(v) === i));
    }
    return { cols, headRows: new Set(rows) };
  }
  const findCol = (cols, fn) => cols.findIndex(fn);

  // 「SIOC Picking [4300012730]」のような機能見出し
  function functionHeaders(doc) {
    const out = [];
    doc.querySelectorAll('body *').forEach((el) => {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
      const m = own.match(/^(.+?)\s*\[(\d{6,})\]$/);
      if (m) out.push({ el, name: m[1].trim(), code: m[2] });
    });
    return out;
  }
  function fnForTable(table, headers) {
    let hit = null;
    for (const h of headers) {
      if (table.contains(h.el) || (h.el.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING)) hit = h;
    }
    return hit || { name: '(機能不明)', code: '?' };
  }
  function rowCells(tr) {
    const arr = [];
    for (const c of tr.cells) { const cs = c.colSpan || 1; for (let i = 0; i < cs; i++) arr.push(c); }
    return arr;
  }

  function parseDoc(doc) {
    const headers = functionHeaders(doc);
    const out = [];
    for (const table of doc.querySelectorAll('table')) {
      const { cols, headRows } = headerGrid(table);
      const jobsC = findCol(cols, (s) => s.some((t) => /^Jobs\b/i.test(t)));
      if (jobsC < 0) continue;
      const idC = findCol(cols, (s) => s.some((t) => /^ID\b/.test(t)));
      let nameC = findCol(cols, (s) => s.some((t) => /^Name\b/i.test(t)));
      const hrsC = findCol(cols, (s) => s.some((t) => /Paid Hours/i.test(t)) && s.some((t) => /^Total\b/i.test(t)));
      // UPH用のユニット数：「EACH-Total」などの合計列の UNIT（なければ UNIT 列の合計、それもなければ Jobs）
      const unitCols = cols.map((s, i) => (s.some((t) => /^UNIT\b/i.test(t)) ? i : -1)).filter((i) => i >= 0);
      const unitTotC = unitCols.find((i) => cols[i].some((t) => /Total/i.test(t) && !/Paid Hours/i.test(t)));
      if (nameC < 0 && idC >= 0) nameC = idC + 1;
      const fn = fnForTable(table, headers);

      for (const tr of table.rows) {
        if (headRows.has(tr) || !tr.querySelector('td')) continue;
        const cells = rowCells(tr);
        let id = idC >= 0 ? txt(cells[idC]) : '';
        if (!/^\d{6,12}$/.test(id)) {
          const c = cells.find((x) => /^\d{6,12}$/.test(txt(x)));
          if (!c) continue; // 合計行など
          id = txt(c);
        }
        out.push({
          key: id + '|' + fn.code,
          id,
          name: nameC >= 0 ? txt(cells[nameC]) : '',
          fn: fn.name,
          jobs: num(txt(cells[jobsC])),
          units: unitTotC != null ? num(txt(cells[unitTotC])) : unitCols.length ? unitCols.reduce((s, i) => s + num(txt(cells[i])), 0) : num(txt(cells[jobsC])),
          hrs: hrsC >= 0 ? num(txt(cells[hrsC])) : 0,
        });
      }
    }
    return out;
  }

  // ===================== URL =====================
  // 1日分（Day）のURL。開いているページの日付ではなく、必ず今日の日付で取る
  //  （ページを前の日のまま開いていると、全件スキャンが前の日の実績で「人がいるプロセス」を決めてしまい、今日の時間を取りこぼすため）
  function dayUrl(pid) {
    const u = new URL(location.href);
    const p = u.searchParams;
    if (pid) p.set('processId', pid);
    const d = new Date();
    p.set('spanType', 'Day');
    p.set('startDateDay', `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`);
    ['startDateIntraday', 'startHourIntraday', 'startMinuteIntraday', 'endDateIntraday', 'endHourIntraday', 'endMinuteIntraday', 'startDateWeek', 'startDateMonth'].forEach((k) => p.delete(k));
    return u.href;
  }
  function recentWindow() {
    const step = CFG.INTRADAY_STEP;
    const end = new Date();
    end.setMinutes(Math.ceil(end.getMinutes() / step) * step, 0, 0);
    const start = new Date(end.getTime() - CFG.RECENT_MIN * 60000);
    return { start: start.getTime(), end: end.getTime() };
  }
  function intradayUrl(pid, w) {
    const u = new URL(dayUrl(pid));
    const p = u.searchParams;
    const ymd = (d) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    const s = new Date(w.start), e = new Date(w.end);
    p.set('spanType', 'Intraday');
    p.set('startDateIntraday', ymd(s));
    p.set('startHourIntraday', String(s.getHours()));
    p.set('startMinuteIntraday', String(s.getMinutes()));
    p.set('endDateIntraday', ymd(e));
    p.set('endHourIntraday', String(e.getHours()));
    p.set('endMinuteIntraday', String(e.getMinutes()));
    return u.href;
  }

  // ===================== 取得 =====================
  // pids を CONCURRENCY 本ずつ取得。data のキーは「ID|機能コード」、hit は人がいたプロセス、ok は取得成功したプロセス
  async function fetchData(pids, urlFor, label) {
    const data = {}, hit = new Set(), ok = new Set();
    let done = 0, fail = 0, idx = 0;
    async function worker() {
      while (idx < pids.length) {
        const pid = pids[idx++];
        try {
          const res = await fetch(urlFor(pid), { credentials: 'include', cache: 'no-store' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
          const rows = parseDoc(doc);
          ok.add(pid);
          if (rows.length) hit.add(pid);
          for (const r of rows) {
            if (data[r.key]) { data[r.key].jobs += r.jobs; data[r.key].hrs += r.hrs; data[r.key].units += r.units; }
            else data[r.key] = { id: r.id, name: r.name, fn: r.fn, pid, jobs: r.jobs, hrs: r.hrs, units: r.units };
          }
        } catch (e) { fail++; }
        done++;
        setStatus(`${label} 取得中 ${done}/${pids.length}` + (fail ? `（失敗${fail}）` : ''));
      }
    }
    await Promise.all(Array.from({ length: Math.min(CFG.CONCURRENCY, pids.length) }, worker));
    if (pids.length && fail === pids.length) throw new Error(`${label}: 全プロセスの取得に失敗`);
    return { data, hit, ok, fail };
  }

  let busy = false;
  async function poll(forceFull) {
    if (busy) return;
    busy = true;
    state.error = '';
    try {
      const now = Date.now();
      const needFull = forceFull || !state.lastFull || now >= (state.nextFull || state.lastFull + CFG.FULL_SCAN_MIN * 60000);
      let pids, r;
      if (needFull) {
        pids = universePids();
        r = await fetchData(pids, dayUrl, '全件スキャン');
        // 取得失敗したプロセスは、前回人がいたなら監視対象に残す
        const keep = state.active.filter((p) => !r.ok.has(p));
        const before = new Set(state.active);
        state.active = [...new Set([...r.hit, ...keep])];
        // 監視対象が増えた（人が集まってきている）か、まだ誰もいなければ15分後にもう一度。増えなくなったら1時間ごとに戻す
        const grew = state.active.some((p) => !before.has(p));
        const fast = grew || !state.active.length;
        state.nextFull = now + (fast ? CFG.FULL_SCAN_FAST_MIN : CFG.FULL_SCAN_MIN) * 60000;
        state.lastFull = now;
        state.fullInfo = { t: now, total: pids.length, hit: r.hit.size, fail: r.fail };
        ingest(r.data, [...r.ok], now);
      }
      // 全件スキャン以外では1日分の累計は取らない（区間ごとの実績だけで足りる。取得回数を抑える）
      // 区間の実績：確認のたびに、終わった15分区間を Intraday で取って送る（全件スキャンのときは直前1時間も取り直す）
      if (state.active.length) await backfill(now, needFull);
    } catch (e) {
      state.error = e.message;
    }
    await flushSync();
    try { await pprTick(Date.now()); } catch (e) { pprSt.err = e.message; }
    busy = false;
    save();
    render();
  }

  // ===================== 1日分の埋め戻し =====================
  // 差分（15分ごと）はモニター起動前やPCが閉じていた間が抜けるので、区間ごとの実績を直接取りに行って埋める
  function dayStart(now) {
    const d = new Date(now);
    d.setHours(CFG.DAY_START_HOUR, 0, 0, 0);
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  async function backfill(now, refetch) {
    const step = CFG.BACKFILL_MIN * 60000;
    const ds = dayStart(now) - CFG.NIGHT_BACK_HOURS * 3600000;
    if (!state.bfUntil || state.bfUntil < ds) state.bfUntil = ds;
    // 直前1時間は反映遅れで欠けていた可能性があるので取り直す
    let from = refetch ? Math.max(ds, state.bfUntil - 60 * 60000) : Math.max(ds, state.bfUntil);
    from = ds + Math.floor((from - ds) / step) * step;
    const wins = [];
    for (let a = from; a + step <= now - CFG.BACKFILL_LAG_MIN * 60000; a += step) wins.push({ start: a, end: a + step });
    // いま進行中の区間も途中まで取る（グラフを現在時刻に追いつかせる）。次の確認で区間全体を取り直して置き換わる
    const curStart = ds + Math.floor((now - ds) / step) * step;
    const last = wins.length ? wins[wins.length - 1].end : from;
    for (let a = Math.max(last, curStart - step); a < now - 3 * 60000; a += step) {
      if (a + step <= now - CFG.BACKFILL_LAG_MIN * 60000) continue;
      wins.push({ start: a, end: a + step, partial: true });
    }
    if (!wins.length) return;
    state.bfError = '';
    for (let i = 0; i < wins.length; i++) {
      const w = wins[i];
      try {
        const rr = await fetchData(state.active, (pid) => intradayUrl(pid, w), `${w.partial ? '進行中' : '区間'} ${hhmm(w.start)}（${i + 1}/${wins.length}）`);
        const sum = summarizeRecent(rr.data, w, intradayUrl(state.active[0], w), now);
        const people = sum.people;
        // 一番新しい区間を「直近」として画面の状態に使う
        if (w.end >= (state.recent ? state.recent.end : 0)) { state.recent = sum; state.recentError = ''; }
        for (const o of Object.values(people)) if (o.status === 'WORK' || o.status === 'NOPUNCH') {
          const la = state.lastActive[o.id];
          if (!la || la.t <= w.end) state.lastActive[o.id] = { fn: o.fn, t: w.end };
        }
        if (!syncCfg().url) { if (!w.partial) state.bfUntil = Math.max(state.bfUntil, w.end); save(); continue; }
        pendingSync.push({ t0: w.start, t1: w.partial ? Math.min(w.end, now) : w.end, src: 'bf', rows: packRows(people, (o) => o.fns.map((f) => ({ fn: f.fn, cat: f.cat, dJ: f.jobs, dH: f.hrs, dU: f.units }))) });
        await flushSync();
        if (state.sync && !state.sync.ok) throw new Error('送信失敗: ' + state.sync.msg);
        if (!w.partial) state.bfUntil = Math.max(state.bfUntil, w.end);
        save();
      } catch (e) {
        if (w.partial) continue;   // 進行中の区間は次の確認で取り直すので、失敗しても止めない
        state.bfError = e.message;
        break;   // 次の全件スキャンで続きから
      }
    }
  }

  // ===================== 間接打刻管理への送信 =====================
  const pendingSync = [];
  function syncCfg() {
    try { return JSON.parse(localStorage.getItem(SYNC_KEY) || 'null') || {}; } catch (e) { return {}; }
  }
  // 人×大分類にまとめて状態を付ける（WORK / NOPUNCH / HOURS）
  function packRows(people, pick) {
    const rows = [];
    for (const o of Object.values(people)) {
      const by = {};
      for (const f of pick(o)) {
        // Jobのある機能と、Jobのない機能（同じプロセス内の間接系など）は分けて集計する
        //  まとめると、間接系の時間がダイレクトのUPHの分母に入ってUPHが低く出るため
        const key = f.cat + (f.dJ > 0 ? '' : '|h');
        const x = by[key] || (by[key] = { cat: f.cat, dJ: 0, dH: 0, dU: 0, fns: [] });
        x.dJ += f.dJ; x.dH += f.dH; x.dU += f.dU || 0;
        if (f.fn && !x.fns.includes(f.fn)) x.fns.push(f.fn);
      }
      for (const x of Object.values(by)) {
        const cat = x.cat;
        const status = x.dJ > 0 ? (x.dH > CFG.HOUR_EPS ? 'WORK' : 'NOPUNCH') : x.dH > CFG.HOUR_EPS ? 'HOURS' : '';
        if (status) rows.push({ id: o.id, name: o.name, cat, status, dJ: x.dJ, dU: x.dU, dH: Math.round(x.dH * 1000) / 1000, fn: x.fns.join(' / ') });
      }
    }
    return rows;
  }
  function diffRows(d) {
    const winH = (d.t1 - d.t0) / 3600000;
    // Jobを伴わない大きな時間の増加は業務後の打刻修正とみなして送らない
    const rows = packRows(d.people, (o) => o.fns.filter((f) => !(f.dJ <= 0 && f.dH > winH * 1.5 + 0.1)));
    return { t0: d.t0, t1: d.t1, rows };
  }
  function recentRows(rc, now) {
    const rows = packRows(rc.people, (o) => o.fns.map((f) => ({ fn: f.fn, cat: f.cat, dJ: f.jobs, dH: f.hrs, dU: f.units })));
    return { t0: rc.start, t1: Math.min(rc.end, now), rows };
  }
  function post(url, key, body) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': key }, body: JSON.stringify(body) })
          .then(async (r) => resolve({ status: r.status, json: await r.json().catch(() => ({})) }), reject);
        return;
      }
      GM_xmlhttpRequest({
        method: 'POST', url, headers: { 'content-type': 'application/json', 'x-token': key }, data: JSON.stringify(body), timeout: 30000,
        onload: (r) => { let j = {}; try { j = JSON.parse(r.responseText); } catch (e) { /* ignore */ } resolve({ status: r.status, json: j }); },
        onerror: () => reject(new Error('通信エラー')), ontimeout: () => reject(new Error('タイムアウト')),
      });
    });
  }
  async function flushSync() {
    const c = syncCfg();
    if (!c.url || !c.key) { pendingSync.length = 0; return; }
    const wh = new URL(location.href).searchParams.get('warehouseId') || '';
    while (pendingSync.length) {
      const b = pendingSync[0];
      if (!b.rows.length) { pendingSync.shift(); continue; }
      try {
        const r = await post(c.url.replace(/\/+$/, '') + '/api/fr/sync', c.key, { warehouse: wh, ...b });
        if (r.status !== 200 || !r.json.ok) throw new Error(r.json.error || 'HTTP ' + r.status);
        state.sync = { at: Date.now(), ok: true, msg: `${r.json.inserted}件（バッチID未対応 ${r.json.unmapped}件）` };
        pendingSync.shift();
      } catch (e) {
        state.sync = { at: Date.now(), ok: false, msg: e.message };
        if (pendingSync.length > 8) pendingSync.shift();   // 送れない間は古いものから捨てる
        break;
      }
    }
  }
  function syncSettings() {
    const c = syncCfg();
    const url = prompt('間接打刻管理のURL（例: https://indirect-relay-hfo1.xxxx.workers.dev）\n空欄で送信をやめます', c.url || '');
    if (url === null) return;
    if (!url.trim()) { try { localStorage.removeItem(SYNC_KEY); } catch (e) { /* ignore */ } render(); return; }
    const key = prompt('TOT連携の鍵（間接打刻管理の設定「TOT連携」に表示される鍵）', c.key || '');
    if (key === null) return;
    try { localStorage.setItem(SYNC_KEY, JSON.stringify({ url: url.trim(), key: key.trim() })); } catch (e) { /* ignore */ }
    render();
  }

  // ===================== 差分 =====================
  function ingest(data, okPids, now) {
    state.lastCheck = now;
    const prev = state.snap;
    const cur = { t: now, pids: okPids, data };
    if (prev) {
      const d = computeDiff(prev, cur);
      // FCLM側が未更新（どこにも動きがない）なら前回の差分を残す
      // 差分は画面表示だけに使う（間接打刻管理へは区間ごとの実績を送る）
      if (d.moved) state.diff = d;
    }
    state.snap = cur;
  }

  // 前回と今回の両方で取得できたプロセスだけを比較（全件スキャンで新たに加わったプロセスを「急増」と誤判定しない）
  function computeDiff(prev, cur) {
    const both = new Set(prev.pids.filter((p) => cur.pids.includes(p)));
    const byId = {};
    let moved = false;
    const keys = new Set([...Object.keys(prev.data), ...Object.keys(cur.data)]);
    for (const k of keys) {
      const c = cur.data[k], p = prev.data[k], b = c || p;
      if (!both.has(b.pid)) continue;
      const dJ = (c ? c.jobs : 0) - (p ? p.jobs : 0);
      const dH = (c ? c.hrs : 0) - (p ? p.hrs : 0);
      // 更新前（ユニット未記録）の前回データとの比較は Jobs で代用
      const dU = p && p.units == null ? dJ : (c ? c.units || 0 : 0) - (p ? p.units || 0 : 0);
      const o = byId[b.id] || (byId[b.id] = { id: b.id, name: b.name, fns: [] });
      if (dJ !== 0 || Math.abs(dH) > CFG.HOUR_EPS) { o.fns.push({ fn: b.fn, cat: catOf(b.pid, b.fn), dJ, dH, dU }); moved = true; }
    }
    for (const o of Object.values(byId)) {
      const working = o.fns.filter((f) => f.dJ > 0).sort((a, b) => b.dJ - a.dJ);
      const hoursOnly = o.fns.filter((f) => f.dH > CFG.HOUR_EPS).sort((a, b) => b.dH - a.dH);
      if (working.length) {
        const m = working[0];
        Object.assign(o, { fn: m.fn, cat: m.cat, dJ: m.dJ, dH: m.dH, status: m.dH > CFG.HOUR_EPS ? 'WORK' : 'NOPUNCH' });
        if (moved) state.lastActive[o.id] = { fn: m.fn, t: cur.t };
      } else if (hoursOnly.length) {
        const m = hoursOnly[0];
        Object.assign(o, { fn: m.fn, cat: m.cat, dJ: 0, dH: m.dH, status: 'HOURS' });
      } else {
        Object.assign(o, { fn: '', dJ: 0, dH: 0, status: 'NOCHANGE' });
      }
    }
    return { t0: prev.t, t1: cur.t, people: byId, moved };
  }

  function summarizeRecent(data, w, url, fetched) {
    const people = {};
    for (const r of Object.values(data)) {
      const o = people[r.id] || (people[r.id] = { id: r.id, name: r.name, fns: [] });
      o.fns.push({ fn: r.fn, cat: catOf(r.pid, r.fn), jobs: r.jobs, hrs: r.hrs, units: r.units || 0 });
    }
    for (const o of Object.values(people)) {
      o.fns.sort((a, b) => b.jobs - a.jobs || b.hrs - a.hrs);
      const top = o.fns[0];
      if (top && top.jobs > 0) { o.fn = top.fn; o.status = top.hrs > CFG.HOUR_EPS ? 'WORK' : 'NOPUNCH'; }
      else if (top && top.hrs > CFG.HOUR_EPS) { o.fn = top.fn; o.status = 'HOURS'; }
      else { o.fn = ''; o.status = ''; }
    }
    return { start: w.start, end: w.end, url, fetched, people };
  }

  // ===================== 表示 =====================
  const ST = {
    NOPUNCH: { label: '打刻なし（Jobのみ）', cls: 'st-np', ord: 0 },
    R_NOPUNCH: { label: '打刻なし（Jobのみ・直近）', cls: 'st-np', ord: 0.5 },
    WORK: { label: '作業中', cls: 'st-wk', ord: 1 },
    RECENT: { label: '直近作業あり', cls: 'st-rc', ord: 2 },
    HOURS: { label: '実績なし（時間のみ）', cls: 'st-hr', ord: 3 },
    R_HOURS: { label: '実績なし（時間のみ・直近）', cls: 'st-hr', ord: 3.5 },
    NOCHANGE: { label: '直近実績なし', cls: 'st-nc', ord: 4 },
  };

  function recentText(rc) {
    if (!rc) return '';
    return rc.fns.filter((f) => f.jobs > 0 || f.hrs > CFG.HOUR_EPS).map((f) =>
      `${f.fn} ${f.jobs}件` + (f.hrs > CFG.HOUR_EPS ? ` ${f.hrs.toFixed(2)}h(${(f.jobs / f.hrs).toFixed(0)})` : ' 時間なし')
    ).join(' / ');
  }

  function buildRows() {
    const cur = state.snap;
    const ids = {};
    if (cur) for (const r of Object.values(cur.data)) ids[r.id] = ids[r.id] || r.name;
    const rp = state.recent ? state.recent.people : {};
    for (const o of Object.values(rp)) ids[o.id] = ids[o.id] || o.name;
    const now = Date.now();
    const recentValid = state.recent && now - state.recent.fetched <= CFG.RECENT_VALID_MIN * 60000;
    const map = { WORK: 'RECENT', NOPUNCH: 'R_NOPUNCH', HOURS: 'R_HOURS' };
    return Object.entries(ids).map(([id, name]) => {
      const d = state.diff && state.diff.people[id];
      const rc = rp[id];
      const la = state.lastActive[id];
      let status = 'NOCHANGE', fn = '';
      if (d && d.status !== 'NOCHANGE') { status = d.status; fn = d.cat ? `${d.cat}：${d.fn}` : d.fn; }
      else if (la && now - la.t <= CFG.STALE_MIN * 60000) { status = 'RECENT'; fn = la.fn; }
      else if (recentValid && rc && rc.status) { status = map[rc.status]; fn = rc.fn; }
      const dJ = d ? d.dJ : 0, dH = d ? d.dH : 0;
      return {
        id, name, status, fn, dJ, dH,
        jph: dH > CFG.HOUR_EPS ? dJ / dH : null,
        recent: recentText(rc),
        lastFn: la ? la.fn : '', lastT: la ? la.t : 0,
      };
    }).sort((a, b) => ST[a.status].ord - ST[b.status].ord || a.name.localeCompare(b.name));
  }

  function injectStyle() {
    const css = `
#fram{position:fixed;right:12px;bottom:12px;z-index:99999;width:min(1000px,calc(100vw - 24px));max-height:70vh;background:#fff;border:1px solid #888;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,.25);font:12px/1.4 sans-serif;color:#222;display:flex;flex-direction:column}
#fram.min{width:auto;max-height:none}
#fram.min .fram-body{display:none}
#fram .fram-head{display:flex;gap:6px;align-items:center;padding:6px 8px;background:#232f3e;color:#fff;border-radius:6px 6px 0 0}
#fram .fram-head b{flex:1}
#fram button{font-size:11px;padding:2px 6px;cursor:pointer}
#fram .fram-body{display:flex;flex-direction:column;flex:1;min-height:0}
#fram .fram-info{padding:4px 8px;background:#f3f3f3;border-bottom:1px solid #ddd}
#fram .fram-info input{width:140px;font-size:11px;margin-left:6px}
#fram .fram-tbl{overflow:auto;flex:1;min-height:0}
#fram .fram-pick{display:none;padding:6px 8px;border-bottom:1px solid #ddd;max-height:40vh;overflow:auto;background:#fafafa}
#fram .fram-pick.open{display:block}
#fram .fram-pick label{display:inline-block;width:32%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fram table{border-collapse:collapse;width:100%}
#fram th,#fram td{border-bottom:1px solid #eee;padding:2px 6px;text-align:left;white-space:nowrap}
#fram th{position:sticky;top:0;background:#e8eefc}
#fram td.n{text-align:right}
.st-np{background:#ffd6d6;color:#a00;font-weight:bold}
.st-wk{background:#d9f5dd;color:#065}
.st-hr{background:#fff0cc;color:#850}
.st-rc{background:#eef6ee;color:#486}
.st-nc{color:#999}
#fram .err{color:#c00}`;
    const s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  let panel, filterText = '';
  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'fram';
    panel.innerHTML = `
      <div class="fram-head"><b>作業変化モニター</b>
        <button data-a="pick">プロセス範囲</button>
        <button data-a="poll">今すぐ取得</button>
        <button data-a="full">全件再スキャン</button>
        <button data-a="sync">連携設定</button>
        <button data-a="ppr" title="Process Path Rollup の出荷（Outbound）・入荷（Total Inbound）を今すぐ間接打刻管理へ送る。数字を入れるとその日数さかのぼって取り直す">出荷実績</button>
        <button data-a="csv">CSV</button>
        <button data-a="reset">リセット</button>
        <button data-a="min">最小化</button></div>
      <div class="fram-body">
        <div class="fram-pick" id="fram-pick"></div>
        <div class="fram-info"><span id="fram-status"></span><input id="fram-filter" placeholder="名前・作業で絞り込み"></div>
        <div class="fram-tbl" id="fram-tbl"></div>
      </div>`;
    document.body.appendChild(panel);
    panel.addEventListener('click', (e) => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a === 'poll') poll(false);
      if (a === 'full') poll(true);
      if (a === 'pick') togglePicker();
      if (a === 'pick-all') panel.querySelectorAll('#fram-pick input[type=checkbox]').forEach((c) => { c.checked = true; });
      if (a === 'pick-none') panel.querySelectorAll('#fram-pick input[type=checkbox]').forEach((c) => { c.checked = false; });
      if (a === 'pick-save') savePicker();
      if (a === 'csv') exportCsv();
      if (a === 'sync') syncSettings();
      if (a === 'ppr') { const v = prompt('出荷実績（PPR）を今すぐ送ります。さかのぼる日数（1〜31。空欄＝昨日から）', ''); if (v !== null) { const b = Math.min(31, Math.max(1, Number(v) || 1)); pprTick(Date.now(), true, b); } }
      if (a === 'min') { panel.classList.toggle('min'); e.target.textContent = panel.classList.contains('min') ? '展開' : '最小化'; }
      if (a === 'reset' && confirm('本日の比較データをリセットして全件スキャンし直しますか？')) { state = blank(); save(); poll(true); }
    });
    panel.querySelector('#fram-filter').addEventListener('input', (e) => { filterText = e.target.value.trim(); render(); });
  }

  function togglePicker() {
    const box = document.getElementById('fram-pick');
    if (box.classList.toggle('open')) {
      const opts = processOptions();
      const sel = savedPids();
      const cur = new Set(sel || opts.map((o) => o.id));
      const active = new Set(state.active);
      box.innerHTML = opts.length
        ? `<div style="margin-bottom:4px"><button data-a="pick-all">全選択</button> <button data-a="pick-none">全解除</button> <button data-a="pick-save">保存して全件スキャン</button>
           <span>全件スキャンの範囲です（${opts.length}件中）。太字は現在人がいて監視中のプロセス</span></div>`
          + opts.map((o) => `<label title="${esc(o.name)}"><input type="checkbox" value="${esc(o.id)}" ${cur.has(o.id) ? 'checked' : ''}> ${active.has(o.id) ? `<b>${esc(o.name)}</b>` : esc(o.name)}</label>`).join('')
        : 'このページでProcessのプルダウンが見つかりませんでした';
    }
  }
  function savePicker() {
    const boxes = [...panel.querySelectorAll('#fram-pick input[type=checkbox]')];
    const ids = boxes.filter((c) => c.checked).map((c) => c.value);
    try {
      if (ids.length && ids.length < boxes.length) localStorage.setItem(PID_KEY, JSON.stringify(ids));
      else localStorage.removeItem(PID_KEY); // 全選択（または未選択）は「全件」
    } catch (e) { /* ignore */ }
    document.getElementById('fram-pick').classList.remove('open');
    state = blank();
    save();
    poll(true);
  }

  function setStatus(msg) {
    const el = document.getElementById('fram-status');
    if (el) el.textContent = msg;
  }

  function render() {
    if (!panel) return;
    const d = state.diff, f = state.fullInfo, rc = state.recent;
    const parts = [];
    if (f) parts.push(`全件スキャン ${hhmm(f.t)}（${f.total}件中 人あり${f.hit}件${f.fail ? `・失敗${f.fail}` : ''}）`);
    parts.push(`監視中 ${state.active.length}件`);
    parts.push(`確認 ${hhmm(state.lastCheck)}`);
    if (state.lastFull) parts.push(`次の全件 ${hhmm(state.nextFull || state.lastFull + CFG.FULL_SCAN_MIN * 60000)}`);
    parts.push(d ? `比較区間 ${hhmm(d.t0)}→${hhmm(d.t1)}` : '差分は次のデータ更新から');
    const el = document.getElementById('fram-status');
    el.innerHTML = esc(parts.join(' / '))
      + (rc ? ` / 直近窓 ${hhmm(rc.start)}–${hhmm(rc.end)} <a href="${esc(rc.url)}" target="_blank">URL確認</a>` : '')
      + (syncCfg().url ? (state.sync ? ` / 間接打刻管理へ送信 ${hhmm(state.sync.at)} ${state.sync.ok ? esc(state.sync.msg) : `<span class="err">失敗: ${esc(state.sync.msg)}</span>`}` : ' / 間接打刻管理へ送信 待機中') : ' / 間接打刻管理へ未連携')
      + (state.bfUntil ? ` / 埋め戻し済み〜${hhmm(state.bfUntil)}` : '')
      + (pprSt.at ? ` / 出荷実績（PPR） ${hhmm(pprSt.at)}${pprSt.last ? ` ${esc(pprSt.last.d.slice(5))}${pprSt.last.cut === '20' ? '(20時〜)' : ''} OUT ${Number(pprSt.last.out || 0).toLocaleString()}` : ''}` : '')
      + (pprSt.err ? ` <span class="err">出荷実績: ${esc(pprSt.err)}</span>` : '')
      + (state.bfError ? ` <span class="err">埋め戻し: ${esc(state.bfError)}</span>` : '')
      + (state.error ? ` <span class="err">エラー: ${esc(state.error)}</span>` : '')
      + (state.recentError ? ` <span class="err">直近窓エラー: ${esc(state.recentError)}</span>` : '');

    let rows = buildRows();
    if (filterText) rows = rows.filter((r) => (r.name + r.fn + r.lastFn + r.id + r.recent).includes(filterText));
    const now = Date.now();
    document.getElementById('fram-tbl').innerHTML = `
      <table><thead><tr>
        <th>状態</th><th>名前</th><th>推定作業</th><th>直近${CFG.RECENT_MIN}分（件数 時間(JPH)）</th><th>ΔJobs</th><th>ΔHours</th><th>区間JPH</th><th>最終実績</th>
      </tr></thead><tbody>
      ${rows.map((r) => `<tr>
        <td class="${ST[r.status].cls}">${ST[r.status].label}</td>
        <td title="${esc(r.id)}">${esc(r.name)}</td>
        <td>${esc(r.fn || '-')}</td>
        <td>${esc(r.recent)}</td>
        <td class="n">${r.dJ || ''}</td>
        <td class="n">${r.dH ? r.dH.toFixed(2) : ''}</td>
        <td class="n">${r.jph != null ? r.jph.toFixed(1) : ''}</td>
        <td>${r.lastT ? `${esc(r.lastFn)} ${hhmm(r.lastT)}（${Math.round((now - r.lastT) / 60000)}分前）` : '-'}</td>
      </tr>`).join('')}
      </tbody></table>`;
  }

  function exportCsv() {
    const rows = buildRows();
    const head = ['状態', 'ID', '名前', '推定作業', `直近${CFG.RECENT_MIN}分`, 'ΔJobs', 'ΔHours', '区間JPH', '最終実績作業', '最終実績時刻'];
    const lines = [head].concat(rows.map((r) => [
      ST[r.status].label, r.id, r.name, r.fn, r.recent, r.dJ, r.dH.toFixed(2),
      r.jph != null ? r.jph.toFixed(1) : '', r.lastFn, hhmm(r.lastT),
    ]));
    const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `作業変化_${today()}_${hhmm(Date.now()).replace(':', '')}.csv`;
    a.click();
  }


  // ===================== 実績（Process Path Rollup）：出荷（Outbound）・入荷（Total Inbound） =====================
  //  1時間ごとに PPR を読み、FC Summary の Outbound（出荷）と Total Inbound、Function Rollup（Receive-Support）の EachReceived を
  //  間接打刻管理の /api/progress/actual に送る（進捗の「処理数」とは別枠の実績）
  //  区切り：cut='0'＝D 0:00〜24:00（終わった日は Day）、cut='20'＝D-1 20:00〜D 20:00（Intraday）
  //  区切りが終わって1時間半たってから取った数を「確定」とし、それ以降は取り直さない
  const PPR_EVERY = 60 * 60000, PPR_FINAL_LAG = 90 * 60000, PPR_KEY = 'frActMon_ppr', RS_PID = '1003033';
  let pprSt = (() => { try { return JSON.parse(localStorage.getItem(PPR_KEY) || 'null') || {}; } catch (e) { return {}; } })();
  pprSt.final = pprSt.final || {};
  const pprSave = () => { try { localStorage.setItem(PPR_KEY, JSON.stringify(pprSt)); } catch (e) { /* ignore */ } };
  const J9 = 9 * 3600000;
  const jYmd = (t) => new Date(t + J9).toISOString().slice(0, 10);
  const jAdd = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const jParts = (t) => { const d = new Date(t + J9); return { ymd: d.toISOString().slice(0, 10).replace(/-/g, '/'), h: d.getUTCHours(), m: d.getUTCMinutes() }; };
  function pprWin(d, cut) {
    const base = Date.parse(d + 'T00:00:00+09:00'), H = 3600000;
    if (cut === '20') return { start: base - 4 * H, end: base + 20 * H };
    if (cut === 'day') return { start: base + 8 * H, end: base + 20 * H };      // 日勤 D 8:00〜20:00
    if (cut === 'night') return { start: base + 20 * H, end: base + 32 * H };   // 夜勤 D 20:00〜D+1 8:00
    return { start: base, end: base + 24 * H };
  }
  function pprUrl(path, extra, d, cut, endAt) {
    const wh = new URL(location.href).searchParams.get('warehouseId') || 'HFO1';
    const p = new URLSearchParams([['warehouseId', wh], ...extra]);
    const w = pprWin(d, cut);
    if (cut === '0' && endAt >= w.end) { p.set('spanType', 'Day'); p.set('startDateDay', d.replace(/-/g, '/')); }
    else {
      const a = jParts(w.start), b = jParts(Math.min(w.end, endAt));
      p.set('spanType', 'Intraday'); p.set('maxIntradayDays', '1');
      p.set('startDateIntraday', a.ymd); p.set('startHourIntraday', a.h); p.set('startMinuteIntraday', a.m);
      p.set('endDateIntraday', b.ymd); p.set('endHourIntraday', b.h); p.set('endMinuteIntraday', b.m);
    }
    return location.origin + path + '?' + p.toString();
  }
  const pNorm = (s) => String(s == null ? '' : s).replace(/ /g, ' ').replace(/[‐-―]/g, '-').replace(/\s+/g, ' ').trim();
  const pNum = (s) => { const v = parseFloat(pNorm(s).replace(/[,%\s]/g, '')); return isFinite(v) ? v : 0; };
  function pCsv(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  // HTML 版の表（rowspan・colspan を展開）
  function pGrid(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ts = [...doc.querySelectorAll('table')].filter((t) => /line\s*items?/i.test(t.textContent) && /throughput|total\s*inbound/i.test(t.textContent));
    if (!ts.length) return null;
    const tb = ts.filter((t) => !ts.some((o) => o !== t && t.contains(o)))[0] || ts[0], g = [];
    [...tb.rows].forEach((tr, r) => {
      g[r] = g[r] || []; let c = 0;
      [...tr.children].forEach((cell) => {
        if (!/^(td|th)$/i.test(cell.tagName)) return;
        while (g[r][c] !== undefined) c++;
        const rs = +cell.getAttribute('rowspan') || 1, cs = +cell.getAttribute('colspan') || 1, t = cell.textContent.replace(/\s+/g, ' ').trim();
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) { g[r + i] = g[r + i] || []; g[r + i][c + j] = j === 0 ? t : ''; }
        c += cs;
      });
    });
    return g.map((row) => Array.from({ length: row.length }, (_, k) => (row[k] === undefined ? '' : row[k])));
  }
  // PPR の行 → FC Summary の Outbound・Total Inbound（Actual の Vol・Hrs）
  function pPick(rows) {
    let hi = -1; for (let i = 0; i < Math.min(rows.length, 30); i++) if (rows[i].some((c) => /line[\s_]*item/i.test(c))) { hi = i; break; }
    const col = { name: -1, vol: -1, hrs: -1, secs: [] };
    if (hi >= 0) {
      const h = rows[hi].map((c) => pNorm(String(c).replace(/_/g, ' ')));
      h.forEach((c, k) => { if (/main|core|^report$/i.test(c)) col.secs.push(k); if (col.name < 0 && /line\s*item/i.test(c) && /name/i.test(c)) col.name = k; });
      if (col.name < 0) h.forEach((c, k) => { if (col.name < 0 && /line\s*item/i.test(c) && !/\bid\b/i.test(c)) col.name = k; });
      for (let j = col.name + 1; j < h.length; j++) { const c = h[j]; if (/plan|py|yoy|base|delta|Δ|%|\bcy\b/i.test(c)) continue; if (col.vol < 0 && /vol/i.test(c)) col.vol = j; else if (col.hrs < 0 && /hr|hour/i.test(c)) col.hrs = j; }
    }
    if (col.name < 0 || col.vol < 0) {
      for (let i = 0; i < rows.length && col.name < 0; i++) for (let j = 0; j < rows[i].length; j++) if (/^throughput$/i.test(pNorm(rows[i][j]))) { col.name = j; break; }
      if (col.name < 0) return null;
      col.vol = col.name + 2; col.hrs = col.name + 3;
    }
    const out = {}; let sec = '';
    for (let i = hi + 1; i < rows.length; i++) {
      const rw = rows[i], nm = pNorm(rw[col.name]); if (!nm || /line\s*item/i.test(nm)) continue;
      const pre = col.secs.map((x) => pNorm(rw[x])).concat(rw.slice(0, col.name).map(pNorm)).join(' ');
      if (/fc\s*summary/i.test(pre)) sec = 'FC'; else if (pre) sec = 'X';
      const it = { vol: pNum(rw[col.vol]), hrs: col.hrs >= 0 ? pNum(rw[col.hrs]) : 0, fc: sec === 'FC' };
      // ti＝FC Summary の Transfer-In（横持ち）。生産性CSV 一括DL の日別集計と同じ行
      for (const [k, re] of [['out', /^outbound$/i], ['inb', /^total\s*inbound$/i], ['ti', /^transfer\s*-?\s*in$/i]]) if (re.test(nm) && (!out[k] || (it.fc && !out[k].fc))) out[k] = it;
      // 横持ち（Transfer In）の行：入荷実績の内訳（通常入庫・横持ち）に使う。行名ごとにそのまま送る
      if (/transfer/i.test(nm) && it.vol) { out.tx = out.tx || []; if (!out.tx.some((x) => x.n === nm && x.fc === it.fc)) out.tx.push({ n: nm.slice(0, 60), vol: it.vol, fc: it.fc }); }
    }
    return out;
  }
  async function pGet(url) {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!r.ok) throw new Error('FCLM ' + r.status);
    return r.text();
  }
  async function pprRead(d, cut, endAt) {
    const base = [['maxIntradayDays', '1'], ['_adjustPlanHours', 'on'], ['_hideEmptyLineItems', 'on'], ['employmentType', 'AllEmployees']];
    let out = null;
    try { const t = await pGet(pprUrl('/reports/processPathRollup', base.concat([['reportFormat', 'CSV']]), d, cut, endAt)); if (!/<html|<!doctype/i.test(t.slice(0, 300))) out = pPick(pCsv(t.replace(/^﻿/, ''))); } catch (e) { /* HTML で試す */ }
    if (!out || !out.out) { const g = pGrid(await pGet(pprUrl('/reports/processPathRollup', base.concat([['reportFormat', 'HTML']]), d, cut, endAt))); out = g ? pPick(g) : null; }
    if (!out || (!out.out && !out.inb)) throw new Error('PPR の Outbound・Total Inbound が読めません');
    // Receive Support（Function Rollup）の EachReceived：PPR の Inbound に入らない受けた個数
    let rs = 0;
    try {
      const t = await pGet(pprUrl('/reports/functionRollup', [['processId', RS_PID], ['reportFormat', 'CSV']], d, cut, endAt));
      const rows = pCsv(t.replace(/^﻿/, '')).filter((r) => r.some((c) => pNorm(c)));
      if (rows.length > 1) {
        const h = rows[0].map((c) => pNorm(c).toLowerCase()), ci = (re) => h.findIndex((c) => re.test(c));
        const cJA = ci(/^job\s*action$/), cUT = ci(/^unit\s*type$/), cSz = ci(/^size$/), cU = ci(/^units$/);
        if ([cJA, cUT, cSz, cU].every((x) => x >= 0)) rows.slice(1).forEach((r) => { if (/^eachreceived$/i.test(pNorm(r[cJA])) && /^each$/i.test(pNorm(r[cUT])) && /^total$/i.test(pNorm(r[cSz]))) rs += pNum(r[cU]); });
      }
    } catch (e) { /* RS が取れなくても PPR の数は送る */ }
    return { out: out.out ? { vol: out.out.vol, hrs: out.out.hrs } : null, inb: out.inb ? { vol: out.inb.vol, hrs: out.inb.hrs } : null, rs, tx: (out.tx || []).slice(0, 20), ti: out.ti ? out.ti.vol : 0 };
  }
  // 1時間ごと（force＝今すぐ・back＝さかのぼる日数）
  async function pprTick(now, force, back) {
    const c = syncCfg(); if (!c.url || !c.key) return;
    if (!force && now - (pprSt.at || 0) < PPR_EVERY) return;
    pprSt.at = now; pprSt.err = '';
    const today = jYmd(now), days = [];
    for (let i = (back || 1); i >= -1; i--) days.push(jAdd(today, -i));
    // 15分の区切りにそろえる（FCLM の Intraday の選択肢）
    const endAt = Math.floor(now / 900000) * 900000;
    let n = 0;
    for (const d of days) for (const cut of ['0', '20', 'day', 'night']) {
      const w = pprWin(d, cut), k = d + ':' + cut;
      if (w.start >= endAt - 900000 || (pprSt.final[k] && !back)) continue;
      try {
        const v = await pprRead(d, cut, endAt);
        const fin = now >= w.end + PPR_FINAL_LAG;
        // 本番と確認用（-stg）の両方へ送る（確認用で見え方を確かめてから本番に出すため。どちらかに届けばよい）
        const base = c.url.replace(/\/+$/, ''), stg = base.replace(/(indirect-relay-hfo1)(?!-stg)/, '$1-stg'), errs = [];
        let okN = 0;
        for (const u of [...new Set([base, stg])]) {
          try { const r = await post(u + '/api/progress/actual', c.key, { date: d, cut, ...v, partial: !fin, from: w.start, to: Math.min(w.end, endAt) });
            if (r.status !== 200 || !r.json.ok) throw new Error(r.json.error || 'HTTP ' + r.status); okN++; } catch (e) { errs.push((u === stg && u !== base ? '確認用 ' : '') + e.message); }
        }
        if (!okN) throw new Error(errs.join(' / '));
        if (fin) pprSt.final[k] = 1;
        if (cut === '0' || cut === '20') pprSt.last = { d, cut, out: v.out && v.out.vol, at: now };
        n++;
      } catch (e) { pprSt.err = d + ' ' + (cut === '20' ? '20:00〜' : '0:00〜') + '：' + e.message; }
    }
    // 古い「確定」の印は消す
    Object.keys(pprSt.final).forEach((k) => { if (k.slice(0, 10) < jAdd(today, -40)) delete pprSt.final[k]; });
    pprSt.n = n; pprSave(); render();
  }

  // ===================== 起動 =====================
  injectStyle();
  buildPanel();
  render();
  setTimeout(() => poll(false), 1000);
  // 区間の終わり＋反映遅れの時刻（:10 :25 :40 :55）にそろえて確認する
  function nextTick(now) {
    const g = CFG.POLL_MIN * 60000, off = CFG.BACKFILL_LAG_MIN * 60000 + 20000;
    return Math.floor((now - off) / g) * g + off + g;
  }
  (function loop() {
    setTimeout(() => { poll(false); loop(); }, Math.max(5000, nextTick(Date.now()) - Date.now()));
  })();
})();