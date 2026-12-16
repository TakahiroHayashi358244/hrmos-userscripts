// XJK1 CPT別 未Pick・進捗送信 本体（読み込み用スクリプトが GitHub から読んで動かす。Tampermonkey に直接入れない）
// 画面を開くたびに読み込まれるので、ここを直せば全部の PC に入る（xjk1-cptbar.js＝最新、xjk1-cptbar.stable.js＝フロア用の安定版）
// v5.0：これ1本で表示と送信の両方を行います。「XJK1 進捗送信」（v3・v4）は削除してください。
(function () {
  'use strict';
  // 古い版（名前の違う同じスクリプト）が同じ画面に出していたら外して、この版だけにする
  if (/^fclm-portal[\w.-]*\.amazon\.com$/.test(location.host)) return;   // v5.4：FCLM の画面ではバーは出さない（送信だけ動かす）
  document.querySelectorAll('#xjk1-cptbar').forEach((e) => e.remove());
  const VER = '5.12.0';
  const FC = 'XJK1';
  const EVERY_SEC = 120;   // Rodeo の明細（CSV）を読む間隔
  const BACK_H = 36, AHEAD_H = 24 * 7;   // 読む CPT の範囲（今から36時間前〜7日先）

  const host = document.createElement('div');
  host.id = 'xjk1-cptbar';
  document.documentElement.appendChild(host);
  setInterval(() => { if (!host.isConnected) { document.documentElement.appendChild(host); apply(); } }, 2000);   // 画面の作り直しで外されたら付け直す
  const ROOT = host.attachShadow({ mode: 'open' });
  const $ = (id) => ROOT.getElementById(id);
  ROOT.innerHTML = `<style>
:host{all:initial}
*{box-sizing:border-box}
.bar{position:fixed;top:var(--top,80px);left:var(--left,12px);width:var(--w,800px);height:var(--h,38px);z-index:2147483000;display:flex;align-items:stretch;gap:6px;
  font-family:"Hiragino Sans","Noto Sans JP","Yu Gothic UI","Meiryo",sans-serif;color:#1e293b;font-size:11px;line-height:1.15;pointer-events:none;background:#f8f8f8;padding:0 4px;border-radius:6px}
.bar>*{pointer-events:auto}
.mv{width:10px;flex:none;cursor:ew-resize;border-radius:4px;background:repeating-linear-gradient(90deg,#cbd5e1 0 2px,transparent 2px 4px);opacity:.7}
.mv:hover{opacity:1}
.sel{flex:none;display:flex;align-items:stretch;gap:4px}
select{height:100%;font-size:13px;font-weight:800;font-family:inherit;padding:0 4px;border:1.5px solid #1d2430;border-radius:6px;background:#fff;color:#1e293b;cursor:pointer}
.tot{flex:none;min-width:52px;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;gap:1px;padding:0 2px 0 8px;color:#64748b;font-size:10px;font-weight:700;white-space:nowrap;line-height:1.1}.tot b{font-size:15px;color:#1e293b;font-variant-numeric:tabular-nums}
.cp{flex:1;min-width:0;display:flex;gap:4px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;align-items:stretch}
.cp::-webkit-scrollbar{display:none}
.nv{flex:none;display:flex;align-items:stretch;gap:3px}
.nv button{width:24px;padding:0;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#1e293b;font:inherit;font-size:14px;font-weight:900;cursor:pointer}.nv button:hover:not(:disabled){border-color:#64748b}.nv button:disabled{opacity:.35;cursor:default}
.c{flex:none;display:flex;align-items:center;flex-direction:column;justify-content:center;gap:1px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;padding:0 7px;cursor:pointer;font:inherit;color:inherit}.c:hover{border-color:#64748b}.c.on{box-shadow:0 0 0 2px #1d2430}
.c .h{font-size:10px;font-weight:800;color:#475569;white-space:nowrap;line-height:1.05;text-align:center}.c .h small{display:block;font-size:9px;line-height:1;font-weight:700;color:#94a3b8}
.c .r{display:flex;align-items:baseline;gap:5px}.c .v{font-size:15px;font-weight:900;font-variant-numeric:tabular-nums;line-height:1}
.c .d{font-size:9.5px;font-weight:800;color:#64748b}
.c .a{font-size:10px;font-weight:700;color:#475569;white-space:nowrap;font-variant-numeric:tabular-nums}.c .a b{color:#1e293b}
.c.past{border-color:#dc2626;background:#fef2f2}.c.past .h{color:#dc2626}
.c.soon{border-color:#f59e0b;background:#fffbeb}
.c.tm{background:#f8fafc}
.c.z .v{color:#cbd5e1}
.c.on{background:#2563eb;border-color:#2563eb;box-shadow:none;color:#fff}.c.on .h,.c.on .h small,.c.on .d,.c.on .v{color:#fff}
.pop{position:fixed;z-index:2147483001;background:#fff;border:1px solid #94a3b8;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.25);padding:8px 10px;font-family:"Hiragino Sans","Noto Sans JP","Yu Gothic UI","Meiryo",sans-serif;color:#1e293b;font-size:12px}
.pop .ph{display:flex;align-items:baseline;gap:8px;margin-bottom:6px;font-weight:800}.pop .ph b{font-size:16px}.pop .ph small{color:#64748b;font-weight:700}.pop .ph .x{margin-left:auto;cursor:pointer;color:#64748b;font-size:14px;padding:0 4px}
.pop table{border-collapse:collapse;font-variant-numeric:tabular-nums}
.pop th,.pop td{padding:3px 8px;text-align:right;border-bottom:1px solid #eef2f7}.pop th{font-size:11px;color:#64748b;font-weight:800}
.pop td.f{text-align:left;font-weight:900;color:#fff;border-radius:4px}.pop td.t{font-weight:900;border-left:1px solid #e2e8f0}
.pop td.z{color:#cbd5e1}.pop tr.on td{background:#fef9c3;font-size:15px;font-weight:900;color:#1e293b;padding-top:5px;padding-bottom:5px}.pop tr.on td.z{color:#94a3b8}.pop tr.on td.f{background:inherit}
.pop .nt{margin-top:5px;font-size:10px;color:#94a3b8}
.st{flex:none;align-self:center;font-size:9px;line-height:1.1;color:#94a3b8;white-space:nowrap;text-align:right}.st .old{color:#dc2626;font-weight:800}
</style>
<div class="bar" id="bar">
  <div class="mv" id="mv" title="ドラッグで位置を変える（ダブルクリックで元の位置）"></div>
  <div class="sel"><select id="fsel"><option value="all">全体</option><option>4F</option><option>3F</option><option>2F</option><option>1F</option></select><span class="tot" id="tot"></span></div>
  <div class="cp" id="cp"><span class="st">読み込み中…</span></div>
  <div class="nv"><button id="pl" title="左へ">←</button><button id="pr" title="右へ">→</button></div>
  <div class="st" id="st"></div>
  <div class="mv" id="mv2" title="左右にドラッグして幅を変える"></div>
</div>
<div class="pop" id="pop" hidden></div>`;

  /* ----- 置き場所：ヘッダー2段目（AFT-X Menu の行）の左の空き。ずらした分はこのPCに保存 ----- */
  const RODEO = /rodeo/i.test(location.host);   // Rodeo の画面（表の下に出す・ポップアップは上に出す）
  const PKEY = RODEO ? 'bar2r' : 'bar2';
  let LAST = [], popK = '', popEl = null;
  const pos = Object.assign({ dx: 0, dy: 0, dw: 0, f: 'all' }, GM_getValue(PKEY, {}));
  const save = () => GM_setValue(PKEY, pos);
  // Rodeo：いちばん大きい表（Work Pool by ExSD など）
  const bigTable = () => { let best = null, ba = 0; document.querySelectorAll('table').forEach((t) => { if (host.contains(t)) return; const r = t.getBoundingClientRect(), a = r.width * r.height; if (a > ba) { ba = a; best = r; } }); return ba > 20000 ? best : null; };
  // 置き場所の目印：旧サイト（fc-eligibility-website）は「AFT-X Menu」の行に重ねる。新サイト（fc-picking-eligibility）はメニューの帯のすぐ下の空きに置く
  const anchor = () => {
    for (const e of document.querySelectorAll('a, span, div, p, li')) { if (e.children.length || !/^\s*AFT-X Menu\s*$/.test(e.textContent)) continue; const r = e.getBoundingClientRect(); if (r.width > 0 && r.height > 0) return { r, mode: 'mid' }; }
    for (const e of document.querySelectorAll('a, span, div, b, strong')) { if (e.children.length || !/^\s*FCEligibilityWebsite\s*$/.test(e.textContent)) continue;
      const bar = e.closest('nav, header, .navbar') || e.parentElement, r = (bar || e).getBoundingClientRect(); if (r.width > 0 && r.height > 0) return { r, mode: 'below' }; }
    return null; };
  // ヘッダーは画面に固定なので、このバーも画面に固定（スクロールしても動かない）
  const apply = () => { const b = $('bar');
    if (RODEO) {   // Rodeo：表のすぐ下の空き（ページと一緒にスクロールする）
      const t = bigTable();
      if (!t) { b.style.position = 'fixed'; b.style.setProperty('--left', '12px'); b.style.setProperty('--top', (innerHeight - 50) + 'px'); b.style.setProperty('--w', (document.documentElement.clientWidth - 24) + 'px'); return; }
      const left = Math.max(4, t.left + scrollX + pos.dx), right = document.documentElement.clientWidth + scrollX - 12;
      b.style.position = 'absolute'; b.style.setProperty('--left', left + 'px'); b.style.setProperty('--top', (t.bottom + scrollY + 12 + pos.dy) + 'px'); b.style.setProperty('--w', Math.max(360, right - left + pos.dw) + 'px');
      if (popK) drawPop(); return;
    }
    const a = anchor(), r = a && a.r;
    const top = r ? Math.max(0, a.mode === 'below' ? r.bottom + 8 : r.top + r.height / 2 - 19) : 80, right = document.documentElement.clientWidth - 12;
    const left = 12 + pos.dx;
    b.style.setProperty('--left', left + 'px'); b.style.setProperty('--top', (top + pos.dy) + 'px'); b.style.setProperty('--w', Math.max(240, right - left + pos.dw) + 'px'); };
  apply();
  addEventListener('resize', apply);
  addEventListener('scroll', () => { if (popK) drawPop(); clearTimeout(apply.s); apply.s = setTimeout(apply, 100); }, { passive: true });
  new MutationObserver(() => { clearTimeout(apply.t); apply.t = setTimeout(apply, 300); }).observe(document.body, { childList: true, subtree: true });
  const drag = (el, fn) => el.addEventListener('mousedown', (e) => { const sx = e.clientX, sy = e.clientY, o = Object.assign({}, pos);
    const mv = (ev) => { fn(o, ev.clientX - sx, ev.clientY - sy); apply(); }; const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); save(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up); e.preventDefault(); });
  drag($('mv'), (o, dx, dy) => { pos.dx = o.dx + dx; pos.dy = o.dy + dy; pos.dw = o.dw - dx; });
  drag($('mv2'), (o, dx) => { pos.dw = o.dw + dx; });
  $('mv').ondblclick = $('mv2').ondblclick = () => { pos.dx = pos.dy = pos.dw = 0; save(); apply(); };
  $('fsel').value = pos.f;
  $('fsel').onchange = () => { pos.f = $('fsel').value; save(); render(); };


  /* ----- 小さな道具 ----- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v) => Math.round(v || 0).toLocaleString();
  const p2 = (n) => String(n).padStart(2, '0');
  const HR = 3600000;
  const dkey = (t) => { const d = new Date(t); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); };
  const hm = (t) => { const d = new Date(t); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
  const BOARD_FCOL = { '4F': '#7c3aed', '3F': '#b45309', '2F': '#059669', '1F': '#0284c7' };

  /* ----- 数：Rodeo の PickingNotYetPicked の明細（CSV）を直接読む。1行＝1ケース
     ・Rodeo の画面ではそのまま読み、Picker Eligibilities の画面ではこのPCの Rodeo のログインで読む
     ・読んだ結果はこのPCの中だけで両方の画面に渡す（片方が読めば、もう片方は読まない） ----- */
  let DATA = GM_getValue('nypData', null), err = '';
  try { GM_addValueChangeListener('nypData', (k, o, v) => { DATA = v; err = ''; status(); render(); }); } catch (e) { /* なくても動く */ }
  try { ['rodeo', 'pick', 'fclm'].forEach((k) => GM_addValueChangeListener('sendSt_' + k, () => { clearTimeout(status.t); status.t = setTimeout(status, 500); })); } catch (e) { /* なくても動く */ }
  if (RODEO) GM_setValue('rodeoOrigin', location.origin);
  const rodeoBase = () => (RODEO ? location.origin : GM_getValue('rodeoOrigin', 'https://rodeo.fe.aftx.amazonoperations.app')) + '/' + FC;
  function csvUrl(type, s, e) {
    const q = new URLSearchParams();
    q.append('_enabledColumns', 'on'); q.append('WorkPool', 'PickingNotYetPicked');
    ['LAST_EXSD', 'OUTER_OUTER_SCANNABLE_ID', 'OUTER_SCANNABLE_ID', 'SORT_CODE', 'SSP_STATE'].forEach((c) => q.append('enabledColumns', c));
    q.append('ExSDRange.RangeStartMillis', String(s)); q.append('ExSDRange.RangeEndMillis', String(e));
    q.append('shipmentType', type);
    return `${rodeoBase()}/ItemListCSV?${q}`;
  }
  function getText(url) {
    if (RODEO) return fetch(url, { credentials: 'include', cache: 'no-store' }).then(async (r) => { const t = await r.text(); if (!r.ok) throw new Error('Rodeo HTTP ' + r.status); return t; });
    return new Promise((res, rej) => GM_xmlhttpRequest({ method: 'GET', url, timeout: 60000, anonymous: false,
      onload: (r) => (r.status >= 200 && r.status < 300 ? res(r.responseText) : rej(new Error('Rodeo HTTP ' + r.status))),
      onerror: () => rej(new Error('Rodeo に接続できません')), ontimeout: () => rej(new Error('Rodeo の応答がありません')) }));
  }
  function csvParse(text) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    const out = rows.filter((r) => r.some((c) => c.trim() !== ''));
    const head = (out.shift() || []).map((h) => h.trim());
    return out.map((r) => { const o = {}; head.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; }); return o; });
  }
  // 1行＝1ケースを、CPT×移送先ごとのケース数とエリア（R-4-D… → r4-d）の内訳にまとめる
  function summarize(rows) {
    const cp = {}, seen = {};
    rows.forEach((r) => {
      const sid = r['Scannable ID']; if (!sid || seen[sid]) return; seen[sid] = 1;
      const m = String(r['Need To Ship By Date'] || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/); if (!m) return;
      const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime(), dst = String(r['Destination Warehouse'] || '?').trim() || '?';
      const lm = String(r['Outer Scannable ID'] || '').trim().match(/^R-(\d+)-([A-Za-z])/i), a = lm ? 'r' + lm[1] + '-' + lm[2].toLowerCase() : '他';
      const k = `${m[1]}-${m[2]}-${m[3]}_${m[4]}${m[5]}|${dst}`, o = cp[k] || (cp[k] = { k: k.split('|')[0], t, dst, rem: 0, ar: {} });
      o.rem++; o.ar[a] = (o.ar[a] || 0) + 1;
    });
    return Object.values(cp).sort((x, y) => x.t - y.t || (x.dst < y.dst ? -1 : 1));
  }
  async function readRodeo(force) {
    const now = Date.now();
    if (!force && DATA && now - (DATA.at || 0) < (EVERY_SEC - 10) * 1000) return;   // もう片方の画面が読んだばかり
    if (!force && now - (GM_getValue('nypLock', 0) || 0) < 90000) return;          // もう片方の画面が読んでいる最中
    GM_setValue('nypLock', now);
    try {
      const s = now - BACK_H * HR, e = now + AHEAD_H * HR, rows = [];
      for (const type of GM_getValue('shipTypes', ['TRANSSHIPMENTS'])) {
        const t = await getText(csvUrl(type, s, e));
        if (/^\s*</.test(t) || !/Scannable ID/i.test(t.slice(0, 800))) throw new Error('Rodeo にログインしてください（このPCのブラウザで Rodeo を一度開く）');
        rows.push(...csvParse(t));
      }
      DATA = { at: Date.now(), list: summarize(rows) }; err = '';
      GM_setValue('nypData', DATA);
    } catch (e) { err = e.message; }
    finally { GM_setValue('nypLock', 0); }
    status(); render();
  }
  function cpts(now) { return ((DATA && DATA.list) || []).filter((c) => c.rem > 0 && c.t > now - 6 * HR); }
  // CPT をクリック：フロア×エリアの Not yet を下に出す
  function drawPop() {
    const pp = $('pop'), c = LAST.find((x) => x.k + '|' + x.dst === popK);
    if (!c) { pp.hidden = true; pp.style.display = 'none'; popK = ''; return; }
    const el = [...$('cp').querySelectorAll('.c')].find((b) => LAST[+b.dataset.i] === c) || popEl;
    const ar = c.ar || {}, cols = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
    Object.keys(ar).forEach((a) => { const m = a.match(/^r\d+-([a-z])$/i); if (m) cols.add(m[1].toLowerCase()); });
    const L = [...cols].sort(), other = Object.entries(ar).filter(([a]) => !/^r\d+-[a-z]$/i.test(a)).reduce((s2, [, v]) => s2 + (+v || 0), 0);
    const FL = ['4F', '3F', '2F', '1F'], ord = FL;
    const fsum = pos.f !== 'all' ? L.reduce((s2, z) => s2 + (+ar['r' + pos.f[0] + '-' + z] || 0), 0) : 0;
    const rows = ord.map((f) => { const vs = L.map((z) => +ar['r' + f[0] + '-' + z] || 0), t = vs.reduce((a, b) => a + b, 0);
      return `<tr class="${pos.f === f ? 'on' : ''}"><td class="f" style="background:${BOARD_FCOL[f]}">${f}</td>${vs.map((v) => `<td class="${v ? '' : 'z'}">${v ? nf(v) : '·'}</td>`).join('')}<td class="t">${nf(t)}</td></tr>`; }).join('');
    const sum = Object.values(ar).reduce((a, b) => a + (+b || 0), 0);
    pp.innerHTML = `<div class="ph"><small>${(new Date(c.t).getMonth() + 1) + '/' + new Date(c.t).getDate() + ' '}</small><b>${hm(c.t)}</b><span>${esc(c.dst || '')}</span><small>Not yet ${pos.f !== 'all' ? pos.f + ' <b style="font-size:14px;color:#1e293b">' + nf(fsum) + '</b> / 全体 ' : ''}${nf(c.rem)}</small><span class="x" id="px">×</span></div>
      <table><tr><th></th>${L.map((z) => `<th>${z.toUpperCase()}</th>`).join('')}<th>計</th></tr>${rows}</table>
      ${other ? `<div class="nt">エリア不明 ${nf(other)}</div>` : ''}`;
    pp.hidden = false; pp.style.display = 'block';
    $('px').onclick = () => { popK = ''; render(); };
    if (el) { const r = el.getBoundingClientRect(), w = pp.offsetWidth, vw = document.documentElement.clientWidth;
      pp.style.top = (RODEO ? Math.max(4, r.top - pp.offsetHeight - 4) : r.bottom + 4) + 'px'; pp.style.left = Math.max(4, Math.min(r.left, vw - w - 8)) + 'px'; }
  }
  document.addEventListener('click', (e) => { if (popK && !e.composedPath().includes(host)) { popK = ''; render(); } });
  $('cp').addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('.c'); if (!b) return; e.stopPropagation(); const c = LAST[+b.dataset.i]; if (!c) return; const k = c.k + '|' + c.dst; popK = popK === k ? '' : k; popEl = b; render(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && popK) { popK = ''; render(); } });
  // スクロールバーの代わりに ← → で左右に送る
  const navUpd = () => { const c = $('cp'), mx = c.scrollWidth - c.clientWidth; $('pl').disabled = c.scrollLeft <= 1; $('pr').disabled = c.scrollLeft >= mx - 1; };
  const step = (d) => { const c = $('cp'); c.scrollBy({ left: d * Math.max(80, c.clientWidth * 0.7), behavior: 'smooth' }); };
  $('pl').onclick = (e) => { e.stopPropagation(); step(-1); };
  $('pr').onclick = (e) => { e.stopPropagation(); step(1); };
  $('cp').addEventListener('scroll', () => { navUpd(); if (popK) drawPop(); });
  addEventListener('resize', navUpd);
  function render() {
    try {
      const now = Date.now();
      if (!DATA) return;
      const F = pos.f, fn = F === 'all' ? '' : F[0];
      const C = cpts(now).map((c) => {
        if (!fn) return Object.assign(c, { v: c.rem, sub: [] });
        const sub = Object.entries(c.ar || {}).map(([a, v]) => { const m = a.match(/^r(\d+)-([a-z])$/i); return m && m[1] === fn && +v > 0 ? [m[2].toUpperCase(), +v] : null; }).filter(Boolean).sort();
        return Object.assign(c, { v: sub.reduce((s, x) => s + x[1], 0), sub });
      });
      const tot = C.reduce((s, c) => s + c.v, 0);
      $('tot').innerHTML = `<span>${F === 'all' ? '全体' : F} 計</span><b>${nf(tot)}</b>`;
      LAST = C;
      $('cp').innerHTML = C.length ? C.map((c, i) => {
        const md = `<small>${new Date(c.t).getMonth() + 1}/${new Date(c.t).getDate()}</small>`;
        const cls = [c.t <= now ? 'past' : c.t - now <= 2 * HR ? 'soon' : '', dkey(c.t) !== dkey(now) ? 'tm' : '', c.v ? '' : 'z'].join(' ');
        const sub = c.sub.length ? `<span class="a">${c.sub.map(([z, v]) => `${z}<b>${v}</b>`).join(' ')}</span>` : '';
        return `<button class="c ${cls} ${popK === c.k + '|' + c.dst ? 'on' : ''}" data-i="${i}" title="クリックでエリア別の数"><span class="h">${md}${hm(c.t)} <span class="d">${esc(c.dst || '')}</span></span><span class="v">${nf(c.v)}</span></button>`;
      }).join('') : '<span class="st">Not yet のある CPT はありません</span>';
      drawPop(); navUpd();
    } catch (e) { console.error('[XJK1 CPT別 未Pick]', e); $('cp').innerHTML = `<span class="st"><span class="old">表示エラー：${esc(e.message)}</span></span>`; }
  }


  function status() {
    const now = Date.now(), t = DATA && DATA.at;
    // 送信の状態（このPCが送信役のときだけ「送信」。失敗していれば赤）
    const ss = ['rodeo', 'pick', 'fclm'].map((k) => GM_getValue('sendSt_' + k, null)).filter((x) => x && now - x.at < 10 * 60000);
    const mine = ss.some((x) => /送信|CSV|ExSD/.test(x.t) && !/別のPC|待って/.test(x.t)), bad = ss.filter((x) => x.err);
    const tip = ss.map((x) => x.t).join('\n');
    const snd = bad.length ? `<span class="old" title="${esc(tip)}">送信×</span>` : mine ? `<span title="${esc(tip)}">送信</span>` : '';
    $('st').innerHTML = err ? `<span class="old" title="${esc(err)}">読めません<br>${esc(err.slice(0, 24))}</span>` : `Rodeo <span class="${!t || now - t > 6 * 60000 ? 'old' : ''}">${t ? hm(t) : '—'}</span><br>${snd ? snd + '・' : ''}v${VER}`;
  }
  status(); render();
  readRodeo(false);
  setInterval(() => readRodeo(false), 15000);   // 15秒ごとに見て、前に読んでから2分たっていれば読む
  setInterval(() => { status(); render(); }, 60000);
})();

/* ======================================================================
   v5.0：進捗の送信（旧「XJK1 進捗送信」v4.1 を組み込み。画面には出さない）
   ====================================================================== */
// 旧版（2.x）は削除してから、これ1本だけを入れてください。
// Rodeo と Picking Console は「送信PC」1台だけが送ります（Pick 数を前回との差で数えるため）。
// v4.0：マスタPCがなくても、各フロアの Picker Eligibilities（または Rodeo）の画面を開いている PC のうち1台が自動で送信役になります。
//       Rodeo・Picking Console・FCLM の画面を開かなくても、このPCのログインのまま裏で読みます（v4.1：FCLM も）。送信役のPCが止まったら（3分）、別のPCが引き継ぎます。
(function () {
  'use strict';
  const VER = '5.12.0';
  function fclmMain() {
  'use strict';
  const REMOTE = !/^fclm-portal[\w.-]*\.amazon\.com$/.test(location.host);   // v4.1：FCLM を開いていない画面から裏で読む
  // v5.5：FCLM のアドレス（fclm-portal.amazon.com・fclm-portal-nrt.nrt.proxy.amazon.com）。開いた FCLM のアドレスを覚えて、裏で読むときもそこを使う
  if (!REMOTE) GM_setValue('fclmOrigin', location.origin);
  const FCLM = REMOTE ? GM_getValue('fclmOrigin', 'https://fclm-portal.amazon.com') : location.origin;
  const ftext = async (path) => { const r = await xfetch(FCLM + path); return r.text(); };
  /* ===== 設定 ===== */
  const WAREHOUSE = 'XJK1';
  const SITE_ID = 'site2';                      // 配置ダッシュボードの拠点ID（haichi-newsite の ?site=）
  const FB_DB = 'https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app';
  const FB_KEY = 'AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM';
  const ROOT = `sites/${SITE_ID}/progress`;
  const EVERY_MIN = 15;                         // 送信の間隔（分）
  const UOM = 'case';                           // 実績の単位（XJK1 はケース。見出しに Case を含む列を優先）
  // 工程の振り分け（HFO1 と同じ：Function 名に含まれる語で判定。上から順に当てる）
  const RULES = [
    ['Stow', /stow/i],
    ['Pick', /pick/i],
    ['Pack', /pack/i],
    ['Receive', /receiv|rcv|decant/i],
  ];
  const DEF_CFG = { day: { s: 8, e: 20 }, night: { s: 20, e: 8 } };

  /* ===== 小道具 ===== */
  const p2 = (n) => String(n).padStart(2, '0');
  const HR = 3600000;
  const dkey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const slash = (t) => { const d = new Date(t); return `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())}`; };
  const hm = (t) => { const d = new Date(t); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const fbSafe = (s) => String(s).replace(/[.#$\[\]\/]/g, '_').slice(0, 120) || '_';
  const catOf = (fn) => { for (const [c, re] of RULES) if (re.test(fn)) return c; return null; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function gm(method, url, body) {
    return new Promise((res, rej) => GM_xmlhttpRequest({
      method, url, data: body == null ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' }, timeout: 30000,
      onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (e) { /* ignore */ } (r.status >= 200 && r.status < 300) ? res(j) : rej(new Error(`HTTP ${r.status} ${(j && (j.error && (j.error.message || j.error))) || ''}`)); },
      onerror: () => rej(new Error('通信エラー')), ontimeout: () => rej(new Error('タイムアウト')),
    }));
  }
  /* ===== Firebase（匿名ログイン → REST） ===== */
  let tok = GM_getValue('fbTok', null);
  async function token() {
    if (tok && tok.exp > Date.now() + 60000) return tok.id;
    let j;
    if (tok && tok.rf) {
      try { j = await gm('POST', `https://securetoken.googleapis.com/v1/token?key=${FB_KEY}`, { grant_type: 'refresh_token', refresh_token: tok.rf }); tok = { id: j.id_token, rf: j.refresh_token, exp: Date.now() + (+j.expires_in) * 1000 }; }
      catch (e) { tok = null; }
    }
    if (!tok) { j = await gm('POST', `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FB_KEY}`, { returnSecureToken: true }); tok = { id: j.idToken, rf: j.refreshToken, exp: Date.now() + (+j.expiresIn) * 1000 }; }
    GM_setValue('fbTok', tok);
    return tok.id;
  }
  const fbGet = async (p) => gm('GET', `${FB_DB}/${p}.json?auth=${await token()}`);
  const fbPut = async (p, v) => gm('PUT', `${FB_DB}/${p}.json?auth=${await token()}`, v);
  const fbPatch = async (p, v) => gm('PATCH', `${FB_DB}/${p}.json?auth=${await token()}`, v);

  const DIAG = {};   // Process ごとの見出し（進捗ページ側で列を確認するため Firebase にも送る）
  /* ===== FCLM ===== */
  // 監視する Process の一覧（Function Rollup のプルダウン）。設定で絞り込める
  async function processList() {
    let sel = REMOTE ? null : document.querySelector('select[name="processId"], select#processId');
    if (!sel || sel.options.length < 2) {
      const h = await ftext(`/reports/functionRollup?warehouseId=${WAREHOUSE}`);
      sel = new DOMParser().parseFromString(h, 'text/html').querySelector('select[name="processId"], select#processId');
    }
    if (!sel) throw new Error('Function Rollup の Process 一覧が読めません（FCLM にログインしているか確認）');
    const all = [...sel.options].map((o) => ({ id: o.value, name: o.textContent.trim() })).filter((o) => /^\d+$/.test(o.id));
    const pick = GM_getValue('procs', null);   // null＝全件
    return pick ? all.filter((o) => pick.includes(o.id)) : all;
  }
  function rollupUrl(pid, s, e, fmt) {
    const a = new Date(s), b = new Date(e);
    const q = new URLSearchParams({
      reportFormat: fmt, warehouseId: WAREHOUSE, processId: pid, spanType: 'Intraday', maxIntradayDays: '1',
      startDateIntraday: slash(s), startHourIntraday: String(a.getHours()), startMinuteIntraday: String(a.getMinutes()),
      endDateIntraday: slash(e), endHourIntraday: String(b.getHours()), endMinuteIntraday: String(b.getMinutes()),
    });
    return `/reports/functionRollup?${q}`;
  }
  // CSV（1行目が見出し）
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }
  const num = (s) => { const v = parseFloat(String(s == null ? '' : s).replace(/,/g, '')); return Number.isFinite(v) ? v : 0; };
  // 見出しから列を決める（設定で上書きできる）
  function pickCols(head) {
    const H = head.map((h) => String(h).trim());
    const find = (re, not) => H.findIndex((h) => re.test(h) && !(not && not.test(h)));
    const ovU = GM_getValue('colUnit', ''), ovH = GM_getValue('colHour', '');
    const fn = find(/function/i, /hours|paid/i);
    const id = find(/employee\s*id|emp.*id|^id$|login|badge/i);
    let hr = ovH ? find(new RegExp(ovH, 'i')) : -1;
    if (hr < 0) hr = find(/paid\s*hours\s*-?\s*total\s*\(\s*function/i);   // Paid Hours-Total(function,employee)
    if (hr < 0) hr = find(/paid\s*hours.*function/i);
    if (hr < 0) hr = find(/hours/i, /employee\)|total\(employee/i);
    let un = ovU ? find(new RegExp(ovU, 'i')) : -1;
    // 個数の候補（実際の数で一番大きい列を後で選ぶ）。第1候補＝Unit・EACH・Item・数量、第2候補＝Jobs・Case
    const NOT = /uph|jph|per\s*hour|rate|hour|time|type|uom|name|manager|badge|login|%/i;
    const cand1 = [], cand2 = [];
    H.forEach((h, i) => { if (i === fn || i === id || i === hr || NOT.test(h)) return; if (/unit|each|item|qty|quantity|volume|total/i.test(h)) cand1.push(i); else if (/jobs?|case|count/i.test(h)) cand2.push(i); });
    return { fn, id, hr, un, H, cand1, cand2, fixed: un >= 0 };
  }
  // 候補の列から、行の合計が一番大きい列を個数の列にする
  function chooseUnit(c, rows) {
    if (c.fixed) return c.un;
    const sum = (i) => rows.reduce((a, r) => a + num(r[i]), 0);
    // XJK1 はケースで管理：見出しに Case を含む列（UPH・時間などは除く）があれば最優先
    if (UOM === 'case') {
      const jb = c.H.findIndex((h) => /^jobs$/i.test(String(h).trim()));
      if (jb >= 0 && sum(jb) > 0) return jb;
      let best = -1, bv = 0;
      c.H.forEach((h, i) => { if (i === c.fn || i === c.id || i === c.hr || !/case|ケース/i.test(h) || /uph|jph|per\s*hour|rate|hour|time|%/i.test(h)) return; const v = sum(i); if (v > bv) { bv = v; best = i; } });
      if (best >= 0) return best;
    }
    for (const list of [c.cand1, c.cand2]) {
      let best = -1, bv = 0;
      list.forEach((i) => { const v = sum(i); if (v > bv) { bv = v; best = i; } });
      if (best >= 0) return best;
    }
    // 見出しで決められないとき：時間・人以外で、数字の入った列のうち合計が一番大きい列
    let best = -1, bv = 0;
    c.H.forEach((h, i) => { if (i === c.fn || i === c.id || i === c.hr || /uph|jph|rate|hour|%|id/i.test(h)) return; const v = sum(i); if (v > bv) { bv = v; best = i; } });
    return best >= 0 ? best : (c.cand1[0] ?? c.cand2[0] ?? -1);
  }
  // 1つの Process・1時間帯 → 行 [{fn, id, u, h}]
  async function readRollup(pid, pname, s, e) {
    const text = await ftext(rollupUrl(pid, s, e, 'CSV'));
    const out = [];
    if (!/^\s*</.test(text)) {
      const rows = parseCsv(text); if (rows.length < 2) return { rows: out, cols: null };
      const c = pickCols(rows[0]);
      c.un = chooseUnit(c, rows.slice(1));
      c.raw = rows[1] || null;
      if (c.un < 0 || c.hr < 0) return { rows: out, cols: c, error: '個数・時間の列が見つかりません' };
      // 1人・1 Function の行が、Job Action やサイズ（Small・Medium…）ごとに分かれて並ぶ。
      // 時間（Paid Hours-Total）は人×Function で1回、Jobs は人×Function×Job Action で1回だけ数える（Units はサイズごとなので足す）
      const ja = c.H.findIndex((h) => /job\s*action/i.test(h)), isJobs = /^jobs$/i.test(String(c.H[c.un] || '').trim());
      const seenH = {}, seenJ = {};
      rows.slice(1).forEach((r) => {
        const fn = c.fn >= 0 ? r[c.fn] : pname, id = c.id >= 0 ? r[c.id] : '';
        if (!fn || /total|合計/i.test(id) || /^total$/i.test(fn)) return;
        const kH = fn + '|' + id, kJ = kH + '|' + (ja >= 0 ? r[ja] : '');
        const h = seenH[kH] ? 0 : num(r[c.hr]); seenH[kH] = 1;
        let u = num(r[c.un]); if (isJobs) { u = seenJ[kJ] ? 0 : u; seenJ[kJ] = 1; }
        out.push({ fn: fn.trim(), id: String(id).trim(), u, h });
      });
      return { rows: out, cols: c };
    }
    // CSV が返らないとき：HTML の表を読む（表の前の見出しを Function 名にする）
    const doc = new DOMParser().parseFromString(text, 'text/html');
    let cols = null;
    doc.querySelectorAll('table').forEach((tb) => {
      const hr = tb.querySelector('thead tr') || tb.querySelector('tr'); if (!hr) return;
      const head = [...hr.children].map((x) => x.textContent.trim()); const c = pickCols(head);
      const trows = [...tb.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent.trim()));
      c.un = chooseUnit(c, trows); c.raw = trows[0] || null;
      if (c.un < 0 || c.hr < 0) return; cols = c;
      let fname = tb.querySelector('caption') && tb.querySelector('caption').textContent.trim();
      if (!fname) { let p = tb.previousElementSibling; while (p && !p.textContent.trim()) p = p.previousElementSibling; fname = p ? p.textContent.trim().slice(0, 80) : pname; }
      [...tb.querySelectorAll('tbody tr')].forEach((tr) => {
        const td = [...tr.children].map((x) => x.textContent.trim()); if (td.length < head.length - 1) return;
        const fn = c.fn >= 0 ? td[c.fn] : fname, id = c.id >= 0 ? td[c.id] : '';
        if (/total|合計/i.test(td[0])) return;
        out.push({ fn, id, u: num(td[c.un]), h: num(td[c.hr]) });
      });
    });
    if (!cols && !doc.querySelector('table')) throw new Error('FCLM が表を返しませんでした');   // v5.12：ログイン画面・混雑時のページを「0件」と数えない
    return { rows: out, cols, html: true };
  }
  // 1時間帯ぶんを集計して送る
  async function sendSlot(s, procs, log) {
    const e = Math.min(s + HR, Date.now());
    const C = {}, F = {}, ids = {};
    let lastCols = null, nErr = 0;
    // v5.9：Process は1つずつ読む（同時に読むと FCLM が空で返すことがあった）。行のあった Process は覚えておく
    const one = async (p) => {
      try {
        const r = await readRollup(p.id, p.name, s, e);
        if (r.rows.length) { const hit = GM_getValue('procHit', {}); hit[p.id] = Date.now(); GM_setValue('procHit', hit); }
        if (r.cols) { lastCols = r.cols; DIAG[fbSafe(p.name)] = { fmt: r.html ? 'html' : 'csv', H: r.cols.H, un: r.cols.un, hr: r.cols.hr, raw: (r.cols.raw || []).slice(0, 40), rows: r.rows.length }; }
        r.rows.forEach((x) => {
          const c = catOf(x.fn); const k = fbSafe(x.fn);
          const f = F[k] || (F[k] = { u: 0, h: 0, n: 0, c: c || '' }); f.u += x.u; f.h += x.h;
          const pk = k + '|' + x.id; if (x.id && !ids[pk]) { ids[pk] = 1; f.n++; }
          if (!c) return;
          const o = C[c] || (C[c] = { u: 0, h: 0, n: 0, _: {} }); o.u += x.u; o.h += x.h;
          if (x.id && !o._[x.id]) { o._[x.id] = 1; o.n++; }
        });
      } catch (err) { nErr++; log(`${p.name}：${err.message}`); }
    };
    for (const p of procs) { await one(p); await sleep(150); }
    { const all = GM_getValue('procAllN', 0); const hh = new Date(s).getHours(); if (procs.length >= all && hh >= 9 && hh < 18) GM_setValue('procHitFull', Date.now()); }   // 昼の時間帯を全部読んだ印
    Object.values(C).forEach((o) => { delete o._; o.u = Math.round(o.u); o.h = Math.round(o.h * 100) / 100; });
    Object.values(F).forEach((o) => { o.u = Math.round(o.u); o.h = Math.round(o.h * 100) / 100; });
    // v5.12：読めた量が、すでに送ってある量より少ないときは上書きしない（FCLM が空や途中までしか返さなかったときに、正しい記録を消さないため）
    const path = `${ROOT}/fclm/${dkey(s)}/${p2(new Date(s).getHours())}`;
    const tot = (o) => Object.values((o && o.f) || {}).reduce((a, x) => a + (+x.u || 0), 0);
    const nowTot = tot({ f: F });
    let old = null; try { old = await fbGet(path); } catch (x) { /* 読めなければ比べない */ }
    const oldTot = tot(old);
    if (nErr > procs.length / 2) { log(`${p2(new Date(s).getHours())}時：読めない Process が多いので送りません`); C._skip = 'err'; return C; }
    if (oldTot > 0 && nowTot < oldTot * 0.9) { log(`${p2(new Date(s).getHours())}時：前に送った量（${oldTot}）より少ない（${nowTot}）ので上書きしません`); C._skip = 'less'; return C; }
    await fbPut(path, { at: Date.now(), to: e, c: C, f: F, uom: UOM, v: VER });   // uom＝ケース（Jobs）で数えた印
    GM_setValue('lastCols', lastCols ? lastCols.H : null);
    // v5.10：時間帯を1つ送るたびに FCLM の送信役の印を新しくする（取り直しが長くかかっても、ほかの PC が二重に始めないように）
    fb3.put('senderF', { id: pcId(), name: pcName(), at: Date.now(), ver: VER }).catch(() => {});
    return C;
  }
  // 配置ダッシュボードの FCST（日付を持たない）を、今のシフトの値として記録する
  async function snapFcst() {
    const cfg = Object.assign({}, DEF_CFG, (await fbGet(`${ROOT}/cfg`)) || {});
    const t = Date.now(), today = dkey(t), y = dkey(t - 24 * HR);
    const at = (d, h) => { const [a, b, c] = d.split('-').map(Number); return new Date(a, b - 1, c, h).getTime(); };
    for (const d of [today, y]) for (const sh of ['day', 'night']) {
      const c = cfg[sh] || DEF_CFG[sh], st = at(d, c.s); let en = at(d, c.e); if (en <= st) en += 24 * HR;
      if (t >= st && t < en) {
        const f = (await fbGet(`sites/${SITE_ID}/targetFcst/${sh === 'night' ? '夜勤' : '日勤'}`)) || {};
        await fbPatch(`${ROOT}/fcst/${d}/${sh}`, { out: +f.out || 0, in: +f.in || 0, at: t });
        return;
      }
    }
  }

  /* ===== 実行 ===== */
  let busy = false, sentOk = false;
  async function run(hoursBack) {
    if (busy) return; busy = true; sentOk = false;
    const msgs = []; const log = (m) => msgs.push(m);
    try {
      if (REMOTE) {   // v5.1：FCLM は Rodeo・Picking Console とは別に送信役を決める（FCLM にログインできている PC が受け持つ）
        { const l = GM_getValue('lead', null); if (l && l.t > Date.now() - 90000) { setSt('FCLM の画面から送っています'); busy = false; return; } }   // このPCで FCLM の画面を開いていれば、そちらに任せる
        const sd = await fb3.get('senderF').catch(() => null);
        if (sd && sd.id && sd.id !== pcId() && sd.at > Date.now() - 20 * 60000) { setSt(`FCLM は別のPC（${sd.name}）が送信中`); busy = false; return; }
      }
      setSt('送信中…');
      const procs = await processList(); GM_setValue('procAllN', procs.length);
      const now = Date.now(), cur = new Date(now); cur.setMinutes(0, 0, 0);
      const n = hoursBack || (cur.getTime() > now - 20 * 60000 ? 2 : 1);   // 正時すぎは前の時間帯も仕上げる
      let last = null;
      // v5.9：取り直し（今と1つ前の時間帯より前）は、この7日間に行のあった Process だけを読んで速くする（今の時間帯は全部読む）
      //   v5.11：全部の Process を読んだ時間帯が、昼の時間帯で1回以上あるときだけ絞る（夜の時間帯だけで覚えると、昼の Process が抜けるため）
      //   新しい時間帯から順に送る（今の時間帯を全部読んでから、古い時間帯を絞って読む）
      const hitList = () => { const hit = GM_getValue('procHit', {}), fullOk = Date.now() - (GM_getValue('procHitFull', 0) || 0) < 7 * 86400000;
        return fullOk ? procs.filter((p) => hit[p.id] && Date.now() - hit[p.id] < 7 * 86400000) : []; };
      let skips = 0;
      for (let i = 0; i < n; i++) { const hp = i >= 2 ? hitList() : []; const C0 = await sendSlot(cur.getTime() - i * HR, hp.length ? hp : procs, log); if (i === 0) last = C0;
        // v5.12：続けて2つの時間帯が読めなかったら、FCLM が返してくれていないとみて取り直しをやめる（次の回にまた試す）
        if (C0._skip) { if (++skips >= 2 && i < n - 1) { throw new Error('FCLM が数を返さないので取り直しを中断しました'); } } else skips = 0; }
      if (last) delete last._skip;
      await fbPut(`${ROOT}/fclmAt`, Date.now());
      try { await fbPut(`${ROOT}/diag/fclm`, { at: Date.now(), ver: VER, p: DIAG }); } catch (e) { /* 診断は送れなくてもよい */ }
      try { await snapFcst(); } catch (e) { log('FCST の記録：' + e.message); }
      const sum = last ? ['Pick', 'Pack', 'Receive', 'Stow'].map((c) => `${c} ${last[c] ? last[c].u.toLocaleString() : 0}`).join('・') : '';
      sessMark('fclm', true); sentOk = true;
      await fb3.put('senderF', { id: pcId(), name: pcName(), at: Date.now(), ver: VER }).catch(() => {});   // FCLM の送信役の印（FCLM の画面から送ったときも）
      setSt(`${hm(Date.now())} 送信（${procs.length} Process・${n}時間帯）${sum ? '　今の時間帯：' + sum : ''}${msgs.length ? '　注意 ' + msgs.length + '件' : ''}`, msgs);
    } catch (e) {
      if (REMOTE) { try { const sd = await fb3.get('senderF'); if (sd && sd.id === pcId()) await fb3.put('senderF', Object.assign({}, sd, { at: 0 })); } catch (x) { /* ignore */ } }   // 読めなかったら FCLM の送信役を手放す
      const m = REMOTE && /Process 一覧|ログイン/.test(e.message) ? 'FCLM にログインしてください（このPCのブラウザで FCLM を一度開く）' : e.message; setSt('失敗：' + m, msgs, true); sessMark('fclm', false, /ログイン|Process 一覧/.test(m) ? 'FCLM のログインが切れました' : m); }
    busy = false;
  }

  /* ===== 画面右下の小さいパネル ===== */
  const box = document.createElement('div');
  { const nth = document.querySelectorAll('[data-xjk1panel]').length; box.setAttribute('data-xjk1panel', 'fclm');
    box.style.cssText = `position:fixed;right:10px;bottom:${10 + nth * 96}px;z-index:2147483647;background:#111827;color:#fff;font:12px/1.5 sans-serif;border-radius:8px;padding:6px 10px;max-width:460px;box-shadow:0 2px 8px rgba(0,0,0,.3)`; }
  box.innerHTML = `<b>XJK1 進捗送信（FCLM）</b> <small>v${VER}</small> <span id="xpS" style="color:#cbd5e1"></span>
    <div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">
      <button id="xpNow">今すぐ送る</button><button id="xpBack">シフトの最初から取り直す</button><button id="xpCfg">Process を選ぶ</button><button id="xpDiag">見出しの確認</button><button id="xpRe">今入り直した</button><button id="xpLen">切れる時間</button><button id="xpMin">−</button></div>
    <div id="xpSs" style="font-size:11px"></div>
    <div id="xpL" style="max-height:120px;overflow:auto;color:#fca5a5;font-size:11px"></div>`;
  // v5.0：画面には出さない（状態は CPT のバーの右端に小さく出す）
  box.querySelectorAll('button').forEach((b) => (b.style.cssText = 'font:11px sans-serif;padding:1px 6px;border-radius:4px;border:0;cursor:pointer'));
  const setSt = (t, list, err) => { try { GM_setValue('sendSt_fclm', { at: Date.now(), t: String(t), err: !!err }); } catch (x) { /* ignore */ } box.querySelector('#xpS').textContent = t; box.querySelector('#xpS').style.color = err ? '#fca5a5' : '#cbd5e1'; box.querySelector('#xpL').textContent = (list || []).join(' / '); GM_setValue('lastSt', t); };
  setSt(GM_getValue('lastSt', '待機中'));
  box.querySelector('#xpNow').onclick = () => run();
  const ssEl = box.querySelector('#xpSs');
  box.querySelector('#xpRe').onclick = () => { sessLogin(); sessTick(ssEl); };
  box.querySelector('#xpLen').onclick = () => { sessSetLen(); sessTick(ssEl); };
  sessTick(ssEl); setInterval(() => sessTick(ssEl, ''), 30000);   // v5.0：ログイン切れでも画面を読み直さない
  // 3分ごとに、この画面を読み直せるか（ログインが切れていないか）だけを確かめる（送信は15分ごとのため）
  setInterval(async () => {
    if (!started || busy || REMOTE) return;   // 裏で読むときは、送信のときに確かめる
    try {
      const r = await fetch(location.href, { method: 'HEAD', credentials: 'include', redirect: 'manual', cache: 'no-store' });
      if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) sessMark('fclm', false, 'FCLM のログインが切れました');
      else if (r.ok) sessMark('fclm', true);
    } catch (e) { /* 通信の一時的な失敗はログイン切れに数えない */ }
  }, 3 * 60000);
  box.querySelector('#xpBack').onclick = () => {
    const h = prompt('何時間さかのぼって取り直しますか（今の時間帯を含む）', '12'); const n = Math.max(1, Math.min(24, parseInt(h, 10) || 0)); if (h != null) run(n);
  };
  box.querySelector('#xpMin').onclick = () => { const l = box.querySelectorAll('div'); const hide = l[0].style.display !== 'none'; l.forEach((x) => (x.style.display = hide ? 'none' : '')); };
  box.querySelector('#xpCfg').onclick = async () => {
    try {
      const sel = GM_getValue('procs', null); GM_setValue('procs', null);
      const all = await processList(); GM_setValue('procs', sel);
      const cur = sel || all.map((p) => p.id);
      const t = prompt('送る Process の ID をカンマ区切りで（空欄＝全件）\n\n' + all.map((p) => `${p.id} ${p.name}${cur.includes(p.id) ? ' ○' : ''}`).join('\n'), sel ? sel.join(',') : '');
      if (t == null) return;
      const ids = t.split(/[,\s]+/).filter((x) => /^\d+$/.test(x));
      GM_setValue('procs', ids.length ? ids : null); alert(ids.length ? ids.length + '件にしました' : '全件にしました');
    } catch (e) { alert(e.message); }
  };
  box.querySelector('#xpDiag').onclick = async () => {
    try {
      const procs = await processList(); const p = procs.find((x) => /pick/i.test(x.name)) || procs[0];
      const now = Date.now(), s = new Date(now); s.setMinutes(0, 0, 0);
      const r = await readRollup(p.id, p.name, s.getTime() - HR, s.getTime());
      const c = r.cols;
      const msg = c ? `Process：${p.name}（${r.html ? 'HTML' : 'CSV'}）\n見出し：\n${c.H.map((h, i) => `${i}: ${h}${i === c.un ? '  ← 個数' : ''}${i === c.hr ? '  ← 時間' : ''}${i === c.fn ? '  ← Function' : ''}${i === c.id ? '  ← 人' : ''}`).join('\n')}\n\n読めた行：${r.rows.length}件${r.rows[0] ? `\n例：${r.rows[0].fn} / ${r.rows[0].id} / 個数 ${r.rows[0].u} / 時間 ${r.rows[0].h}` : ''}`
        : `Process：${p.name}　見出しが読めませんでした`;
      const ov = prompt(msg + '\n\n個数の列を変えるときは、見出しに含まれる語を入力（例：EACH-Total）。空欄＝自動', GM_getValue('colUnit', ''));
      if (ov != null) GM_setValue('colUnit', ov.trim());
    } catch (e) { alert(e.message); }
  };

  // 15分ごと（:01・:16・:31・:46）に送る
  function tick() {
    const d = new Date(), m = d.getMinutes();
    const next = new Date(d); next.setSeconds(30, 0); next.setMinutes(m - ((m - 1 + 60) % EVERY_MIN) + EVERY_MIN);
    setTimeout(() => { const today = dkey(Date.now()), first = GM_getValue('backfillVer', '') !== VER || GM_getValue('backfillDay', '') !== today;
      run(first ? new Date().getHours() + 1 : 0).then(() => { if (first && sentOk) { GM_setValue('backfillVer', VER); GM_setValue('backfillDay', today); } }); tick(); }, Math.max(5000, next - d));
  }
  // 同じ PC で FCLM のタブが複数あっても1つだけ動かす
  const me = Math.random().toString(36).slice(2);
  // v5.6：FCLM の画面のタブと、裏で読むタブ（Picker Eligibilities・Rodeo）は別々に1つずつ動かす（同じ印を取り合って FCLM の画面が止まっていた）
  const LKEY = REMOTE ? 'leadFr' : 'lead';
  const lead = () => { const l = GM_getValue(LKEY, null); if (!l || l.t < Date.now() - 90000 || l.id === me) { GM_setValue(LKEY, { id: me, t: Date.now() }); return true; } return false; };
  let started = false;
  const start = () => {
    if (started || !lead()) return; started = true; tick();
    // 版が変わって最初の1回は、今日の 0時台から今までを取り直す（前の版の Unit の記録をケースで上書き）
    // 版が変わったとき、または今日まだ取り直していないときは、今日の 0時台から今までを取り直す（本日の Pick 数を 0:00〜 で出すため）
    const today = dkey(Date.now());
    const first = GM_getValue('backfillVer', '') !== VER || GM_getValue('backfillDay', '') !== today;
    setTimeout(async () => { await run(first ? new Date().getHours() + 1 : 0); if (first && sentOk) { GM_setValue('backfillVer', VER); GM_setValue('backfillDay', today); } }, 3000);
  };
  setInterval(() => { if (started) lead(); else start(); }, 30000);
  if (REMOTE) setInterval(async () => {   // v5.1：FCLM の送信役が空いている（20分以上送られていない）ときは、3分ごとに引き受けを試す
    if (!started || busy) return;
    const sd = await fb3.get('senderF').catch(() => null);
    if (!sd || !sd.id || sd.at < Date.now() - 20 * 60000) run();
  }, 3 * 60000);
  start();
  if (!started) setSt('別のタブで動いています（そのタブを閉じると、こちらが引き継ぎます）');
  }

  /* ======================================================================
     共通（Rodeo・Picking Console で使う）
     ====================================================================== */
  const C3 = {
    SITE_ID: 'site2',                       // 配置ダッシュボードの拠点ID（haichi-newsite の ?site=）
    FB_DB: 'https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app',
    FB_KEY: 'AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM',
    FC: 'XJK1',
    SENDER_TTL: 3 * 60000,                  // 送信PCの印がこれより古ければ、別のPCが引き継げる（v4.0：フロアのPCで引き継ぐため3分）
  };
  const ROOT3 = `sites/${C3.SITE_ID}/progress/v3`;
  const P2 = (n) => String(n).padStart(2, '0');
  const DKEY = (t) => { const d = new Date(t); return `${d.getFullYear()}-${P2(d.getMonth() + 1)}-${P2(d.getDate())}`; };
  const HM = (t) => { const d = new Date(t); return `${P2(d.getHours())}:${P2(d.getMinutes())}`; };
  const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

  function gmReq(method, url, body) {
    return new Promise((res, rej) => GM_xmlhttpRequest({
      method, url, data: body == null ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' }, timeout: 30000,
      onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (e) { /* ignore */ } (r.status >= 200 && r.status < 300) ? res(j) : rej(new Error('Firebase HTTP ' + r.status)); },
      onerror: () => rej(new Error('Firebase 通信エラー')), ontimeout: () => rej(new Error('Firebase タイムアウト')),
    }));
  }
  let fbTok3 = GM_getValue('fbTok', null);
  async function fbToken3() {
    if (fbTok3 && fbTok3.exp > Date.now() + 60000) return fbTok3.id;
    if (fbTok3 && fbTok3.rf) {
      try { const j = await gmReq('POST', `https://securetoken.googleapis.com/v1/token?key=${C3.FB_KEY}`, { grant_type: 'refresh_token', refresh_token: fbTok3.rf }); fbTok3 = { id: j.id_token, rf: j.refresh_token, exp: Date.now() + (+j.expires_in) * 1000 }; }
      catch (e) { fbTok3 = null; }
    }
    if (!fbTok3) { const j = await gmReq('POST', `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${C3.FB_KEY}`, { returnSecureToken: true }); fbTok3 = { id: j.idToken, rf: j.refreshToken, exp: Date.now() + (+j.expiresIn) * 1000 }; }
    GM_setValue('fbTok', fbTok3); return fbTok3.id;
  }
  const fb3 = {
    get: async (p) => gmReq('GET', `${C3.FB_DB}/${ROOT3}/${p}.json?auth=${await fbToken3()}`),
    put: async (p, v) => gmReq('PUT', `${C3.FB_DB}/${ROOT3}/${p}.json?auth=${await fbToken3()}`, v),
    patch: async (p, v) => gmReq('PATCH', `${C3.FB_DB}/${ROOT3}/${p}.json?auth=${await fbToken3()}`, v),
  };

  /* ----- このPC（Tampermonkey の保存領域は Rodeo と Picking Console で共通） ----- */
  function pcId() { let id = GM_getValue('pcId', ''); if (!id) { id = Math.random().toString(36).slice(2, 10); GM_setValue('pcId', id); } return id; }
  const pcName = () => GM_getValue('pcName', '') || ('PC-' + pcId().slice(0, 4));

  // v5.2：送信役は情報ごと（Rodeo＝sender・Picking Console＝senderP・FCLM＝senderF）に決める。
  //   A の PC で読めない情報は B の PC、B でも読めなければ C の PC … と、読める PC が受け持つ
  const SKEY = { R: 'sender', P: 'senderP' };
  async function senderCheck(force, kind) {
    const key = SKEY[kind || 'R'], s = await fb3.get(key).catch(() => null);
    const now = Date.now(), failed = now < (GM_getValue('failUntil_' + key, 0) || 0);
    if (!force && s && s.id && s.id !== pcId() && s.at > now - C3.SENDER_TTL) return { ok: false, other: s };
    // ログインが切れて手放したばかりの PC は、ほかの PC が15分以内に送っていれば引き受けない
    if (!force && failed && s && s.id && s.id !== pcId() && s.at > now - 15 * 60000) return { ok: false, other: s };
    await fb3.put(key, { id: pcId(), name: pcName(), at: now, ver: VER });
    return { ok: true };
  }
  // 読めなかった送信役は役を手放す（ほかのフロアの PC がすぐ引き継げるように）。10分は引き受けを控える
  async function senderRelease(kind) {
    const key = SKEY[kind || 'R']; GM_setValue('failUntil_' + key, Date.now() + 10 * 60000);
    try { const s = await fb3.get(key); if (s && s.id === pcId()) await fb3.put(key, Object.assign({}, s, { at: 0 })); } catch (e) { /* ignore */ }
  }
  /* ----- v4.0：開いていないサイトも、このPCのログインのまま読む（同じサイトなら fetch、ほかのサイトなら GM_xmlhttpRequest） ----- */
  const RODEO_ORIGIN = () => (/rodeo/.test(location.host) ? location.origin : GM_getValue('rodeoOrigin', 'https://rodeo.fe.aftx.amazonoperations.app'));
  const PC_ORIGIN = 'https://picking-console.fe.aftx.amazonoperations.app';
  if (/rodeo/.test(location.host)) GM_setValue('rodeoOrigin', location.origin);
  function xfetch(url) {
    const u = new URL(url, location.href);
    if (u.origin === location.origin) return fetch(u.href, { credentials: 'include', cache: 'no-store', redirect: 'manual' });
    return new Promise((res, rej) => GM_xmlhttpRequest({ method: 'GET', url: u.href, timeout: 60000, anonymous: false, headers: { Accept: '*/*' },
      onload: (r) => { const fin = r.finalUrl ? new URL(r.finalUrl, u.href) : u, moved = fin.origin !== u.origin;   // ログイン画面に飛ばされた
        res({ ok: r.status >= 200 && r.status < 300 && !moved, status: moved ? 401 : r.status, type: moved ? 'opaqueredirect' : 'basic', text: async () => r.responseText, json: async () => JSON.parse(r.responseText) }); },
      onerror: () => rej(new Error('通信エラー（' + u.host + '）')), ontimeout: () => rej(new Error('応答なし（' + u.host + '）')) }));
  }
  async function putStatus(kind, ok, msg) { try { await fb3.put('status/' + kind, { at: Date.now(), ok, msg: String(msg || '').slice(0, 200), pc: pcName(), ver: VER }); } catch (e) { /* ignore */ } }

  // 同じPCで同じサイトのタブが複数あっても1つだけ動かす
  function tabLeader(kind) {
    const me = Math.random().toString(36).slice(2), key = 'lead_' + kind;
    return () => { const l = GM_getValue(key, null); if (!l || l.t < Date.now() - 90000 || l.id === me) { GM_setValue(key, { id: me, t: Date.now() }); return true; } return false; };
  }

  // 画面を消さない（PCのスリープ防止は Windows の電源設定「スリープ：なし」と併用）
  let wakeLock = null, wakeState = '未使用';
  async function keepAwake() {
    if (!('wakeLock' in navigator)) { wakeState = 'このブラウザは非対応'; return; }
    try {
      if (document.visibilityState !== 'visible') { wakeState = 'タブが裏にあるため停止中'; return; }
      if (wakeLock && !wakeLock.released) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeState = '画面を消さない設定 ON';
      wakeLock.addEventListener('release', () => { wakeState = '解除（タブを表に戻すと再開）'; });
    } catch (e) { wakeState = '使えません（' + e.name + '）'; }
  }
  document.addEventListener('visibilitychange', keepAwake);

  /* ----- ログイン切れの予想（PCごと）。前回「入り直してから切れるまで」の長さで、次に切れる時刻を予想する
     同じPCの Rodeo・Picking Console・FCLM は同時に入り直す前提で、最初に切れたものの長さを覚える。知らせるのは予想の10分前に1回だけ ----- */
  const SESS_WARN = 10 * 60000, SESS_MIN = 60 * 60000;
  const isLoginErr = (m) => /ログイン/.test(String(m || ''));
  const sessGet = () => Object.assign({ down: {} }, GM_getValue('sess', null) || {});
  const sessSet = (s) => GM_setValue('sess', s);
  const sessExp = (s) => (s.loginAt && s.len ? s.loginAt + s.len : 0);
  let sessSig = '', sessPutAt = 0;
  async function sessPut(force) {
    const s = sessGet(), out = Object.keys(s.down).length > 0;
    const v = { name: pcName(), loginAt: s.loginAt || 0, expectAt: sessExp(s), len: s.len || 0, out, outAt: out ? s.outAt || 0 : 0, sys: Object.keys(s.down).join(','), at: Date.now(), ver: VER };
    const sig = JSON.stringify([v.loginAt, v.expectAt, v.out, v.sys]);
    if (!force && sig === sessSig && Date.now() - sessPutAt < 10 * 60000) return;
    try { await fb3.put('sess/' + pcId(), v); sessSig = sig; sessPutAt = Date.now(); } catch (e) { /* ignore */ }
  }
  // 各サイトの読み込み結果を伝える（kind：rodeo / pick / fclm）
  function sessMark(kind, ok, msg) {
    const s = sessGet(), now = Date.now();
    if (!ok) {
      if (!isLoginErr(msg) || s.down[kind]) return sessPut();
      if (!Object.keys(s.down).length) {
        s.outAt = now;
        // 入り直した時刻が分かっているときだけ、切れるまでの長さを覚える
        if (s.loginAt && !s.guess && now - s.loginAt >= SESS_MIN) s.len = now - s.loginAt;
      }
      s.down[kind] = now;
    } else {
      if (s.down[kind]) {
        delete s.down[kind];
        if (!s.loginAt || s.loginAt < (s.outAt || 0)) { s.loginAt = now; s.guess = false; s.warned = false; }
        if (!Object.keys(s.down).length) s.outAt = 0;
      } else if (!s.loginAt) { s.loginAt = now; s.guess = true; s.warned = false; }   // 入れたばかりで、入った時刻は分からない
      else return sessPut();
    }
    sessSet(s); sessPut(true);
  }
  function sessLogin() { const s = sessGet(); s.loginAt = Date.now(); s.guess = false; s.warned = false; s.down = {}; s.outAt = 0; sessSet(s); sessPut(true); }
  function sessSetLen() {
    const s = sessGet(), cur = s.len ? (s.len / 3600000).toFixed(1) : '';
    const v = prompt('ログインしてから切れるまでの時間（時間。例：10）\n空欄で、次に切れたときに自動で覚えます', cur);
    if (v == null) return;
    const h = parseFloat(v); s.len = h > 0 ? Math.round(h * 3600000) : 0; sessSet(s); sessPut(true);
  }
  function beep() {
    try {
      const a = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.5, 1].forEach((d) => { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = 880; g.gain.value = 0.2; o.connect(g); g.connect(a.destination); o.start(a.currentTime + d); o.stop(a.currentTime + d + 0.3); });
    } catch (e) { /* ignore */ }
  }
  // 30秒ごと：パネルの表示と、10分前のお知らせ（このPCで1回だけ）。切れたタブは10分おきに読み直す
  function sessTick(el, kind) {
    const s = sessGet(), now = Date.now(), exp = sessExp(s), out = Object.keys(s.down).length > 0;
    let t = '', bg = '';
    if (out) { t = `ログイン切れ（${Object.keys(s.down).join('・')}）${HM(s.outAt || now)}〜　入り直してください`; bg = '#7f1d1d'; }
    else if (exp) {
      const left = Math.round((exp - now) / 60000);
      t = `ログイン切れ予想 ${HM(exp)}（${left > 0 ? 'あと ' + (left >= 60 ? Math.floor(left / 60) + '時間' : '') + (left % 60) + '分' : '予想時刻を過ぎました'}）`;
      if (now >= exp - SESS_WARN) {
        bg = '#a16207';
        if (!s.warned) {
          s.warned = true; sessSet(s); sessPut(true);   // v5.0：音は鳴らさない
          try { GM_notification({ title: 'XJK1 進捗送信', text: `${HM(exp)}ごろ Rodeo・Picking Console・FCLM のログインが切れそうです。入り直してください（${pcName()}）`, timeout: 0 }); } catch (e) { /* ignore */ }
        }
      }
    } else if (s.loginAt) t = `ログイン ${HM(s.loginAt)}${s.guess ? '以前' : ''}〜（切れるまでの長さは、次に切れたときに覚えます）`;
    if (el) { el.textContent = t; el.style.background = bg; el.style.padding = bg ? '0 4px' : ''; el.style.borderRadius = '4px'; el.style.color = bg ? '#fff' : '#fde68a'; }
    if (kind && s.down[kind] && now - s.down[kind] > 60000 && now - (GM_getValue('reloadAt_' + kind, 0) || 0) > 10 * 60000) { GM_setValue('reloadAt_' + kind, now); location.reload(); }
  }

  // CSV → 見出し付きの行
  function csvParse(text) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    const out = rows.filter((r) => r.some((c) => c.trim() !== ''));
    const head = (out.shift() || []).map((h) => h.trim());
    return { head, rows: out.map((r) => { const o = {}; head.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; }); return o; }) };
  }

  // 右下の小さいパネル
  function panel(title, buttons, kind) {
    const box = document.createElement('div');
    const nth = document.querySelectorAll('[data-xjk1panel]').length; box.setAttribute('data-xjk1panel', kind || '');
    box.style.cssText = `position:fixed;right:10px;bottom:${10 + nth * 96}px;z-index:2147483647;background:#111827;color:#fff;font:12px/1.5 sans-serif;border-radius:8px;padding:6px 10px;max-width:480px;box-shadow:0 2px 8px rgba(0,0,0,.3)`;
    box.innerHTML = `<div><b>${title}</b> <small>v${VER}</small> <small data-pc style="color:#93c5fd"></small></div><div data-st style="color:#cbd5e1"></div><div data-sub style="color:#9ca3af;font-size:11px"></div><div data-ss style="font-size:11px"></div><div data-btn style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap"></div>`;
    // v5.0：画面には出さない
    const bw = box.querySelector('[data-btn]');
    const add = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'font:11px sans-serif;padding:1px 6px;border-radius:4px;border:0;cursor:pointer'; b.onclick = fn; bw.appendChild(b); return b; };
    (buttons || []).forEach(([l, f]) => add(l, f));
    add('今入り直した', () => { sessLogin(); sessTick(box.querySelector('[data-ss]')); });
    add('切れる時間', () => { sessSetLen(); sessTick(box.querySelector('[data-ss]')); });
    add('PC名', () => { const v = prompt('このPCの名前（進捗画面の「送信PC」に出ます）', pcName()); if (v != null) { GM_setValue('pcName', v.trim()); draw(); } });
    add('−', () => { const h = bw.style.display !== 'none'; [bw, box.querySelector('[data-sub]')].forEach((x) => (x.style.display = h ? 'none' : '')); });
    const draw = () => { box.querySelector('[data-pc]').textContent = pcName(); };
    // v4.0：Picker Eligibilities の画面では、最初は小さくたたんでおく（押すと広がる）
    if (/fc-eligibility/.test(location.host)) [bw, box.querySelector('[data-sub]')].forEach((x) => (x.style.display = 'none'));
    draw();
    const ss = box.querySelector('[data-ss]');
    sessTick(ss); setInterval(() => sessTick(ss, ''), 30000);   // v5.0：ログイン切れでも画面を読み直さない
    return {
      st: (t, err) => { const e = box.querySelector('[data-st]'); e.textContent = t; e.style.color = err ? '#fca5a5' : '#cbd5e1'; try { GM_setValue('sendSt_' + kind, { at: Date.now(), t: String(t), err: !!err }); } catch (x) { /* ignore */ } },
      sub: (t) => { box.querySelector('[data-sub]').textContent = t; },
      add,
    };
  }

  /* ======================================================================
     Rodeo（v3.7）：
       ・1分ごと：ExSD 画面（Work Pool × CPT の件数表。ユニット）を読み、CSV で求めた「1ケースあたりのユニット数」でケースに直して
         progress/v3/live に CPT ごとの [残・Pick済み・Palletized・Loaded] を送る（軽い）。15分ごとに hist にも残す
       ・CSV（明細）は 7:00〜9:30 は15分ごと、9:30〜19:00 は毎時0分。19:00〜翌7:00 は読まない
         → progress/v3/now（フロア・エリア・宛先の内訳）と hour（時間ごとのフロア別 Pick）
     Rodeo：明細の CSV → progress/v3/now・hour・hist
       未Pick（PickingNotYetPicked。v4.0 から ReadyToPick は含めない）…CPT別・フロア別・エリア別のケース数と、ケースID（前回との差を取るため PC に保存）
       PickingPicked・Palletized・Loaded …CPT別のケース数（Pick 済みの確認にも使う）
     ====================================================================== */
  // ロケーション「R-4-D093A531」→ フロア 4F・エリア r4-d（Picking Console の Pick Area と同じ書き方）
  function locInfo(loc) {
    const m = String(loc || '').trim().match(/^R-(\d+)-([A-Za-z])/i);
    return m ? { f: m[1] + 'F', a: 'r' + m[1] + '-' + m[2].toLowerCase() } : { f: '他', a: '他' };
  }
  // 「2026-12-03 14:30:00」→「2026-12-03_1430」（Firebase のキー）と時刻
  function cptKey(s) {
    const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) return null;
    return { k: `${m[1]}-${m[2]}-${m[3]}_${m[4]}${m[5]}`, t: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() };
  }
  const REM_POOLS = ['PickingNotYetPicked'];   // v4.0：ReadyToPick は未Pick に含めない
  const DONE_POOLS = { PickingPicked: 'pk', Palletized: 'pal', Loaded: 'ld' };
  // 集計（画面やネットに触らない純粋な処理。prev は前回の未Pick { sid: "cpt|フロア|エリア" }）
  function rodeoSummarize(pools, prev, known) {
    const cpts = {}, ids = {}, done = {};
    const get = (c) => cpts[c.k] || (cpts[c.k] = { t: c.t, d: {}, ds: {}, rem: 0, remU: 0, u: 0, pk: 0, pal: 0, ld: 0, fl: {}, ar: {} });
    // 移送先ごとの内訳（同じ CPT に移送先が2つ以上あるとき、画面で分けて出す）
    const dsOf = (o, dst) => o.ds[dst] || (o.ds[dst] = { rem: 0, pk: 0, pal: 0, ld: 0, fl: {}, ar: {} });
    const seen = {};
    REM_POOLS.forEach((p) => (pools[p] || []).forEach((r) => {
      const sid = r['Scannable ID']; const c = cptKey(r['Need To Ship By Date']); if (!c || !sid || seen[sid]) return; seen[sid] = 1;
      const o = get(c), L = locInfo(r['Outer Scannable ID']), dst = (r['Destination Warehouse'] || '?').replace(/[.#$\[\]\/]/g, '_');
      o.rem++; { const q = parseInt(r['Quantity'], 10) || 0; o.remU += q; o.u += q; } o.d[dst] = (o.d[dst] || 0) + 1;
      o.fl[L.f] = (o.fl[L.f] || 0) + 1; o.ar[L.a] = (o.ar[L.a] || 0) + 1;
      { const x = dsOf(o, dst); x.rem++; x.fl[L.f] = (x.fl[L.f] || 0) + 1; x.ar[L.a] = (x.ar[L.a] || 0) + 1; }
      ids[sid] = `${c.k}|${L.f}|${L.a}`;
    }));
    Object.entries(DONE_POOLS).forEach(([p, f]) => (pools[p] || []).forEach((r) => {
      const sid = r['Scannable ID']; const c = cptKey(r['Need To Ship By Date']); if (!c || !sid || seen[sid]) return; seen[sid] = 1;
      const o = get(c), dst = (r['Destination Warehouse'] || '?').replace(/[.#$\[\]\/]/g, '_');
      o[f]++; o.u += parseInt(r['Quantity'], 10) || 0; o.d[dst] = (o.d[dst] || 0) + 1; done[sid] = f; dsOf(o, dst)[f]++;
    }));
    // 前回は未Pickで、今回は Pick 済み（PickingPicked・Palletized・Loaded）にあるケース＝この間に Pick されたケース
    const ev = { c: 0, fl: {}, ar: {}, cp: {}, x: 0 };
    if (prev) Object.entries(prev).forEach(([sid, v]) => {
      if (ids[sid]) return;
      if (!done[sid]) { ev.x++; return; }    // 消えたが Pick 済みにもない（キャンセル・範囲外など）は数えない
      const [k, f, a] = v.split('|');
      ev.c++; ev.fl[f] = (ev.fl[f] || 0) + 1; ev.ar[a] = (ev.ar[a] || 0) + 1; ev.cp[k] = (ev.cp[k] || 0) + 1;
    });
    // エリア×CPT の進み（未Pick のときに見えたエリアを覚えておき、Pick 済み・Palletized になっても同じエリアで数える）
    //   arc[エリア][CPT] = [残り, Pick済み（未Palletize）, Palletized以降]。覚え始める前に Pick されたケースは入らない
    const kn = {}, arc = {};
    const add = (a, k, i) => { const o = (arc[a] = arc[a] || {}); const v = (o[k] = o[k] || [0, 0, 0]); v[i]++; };
    Object.entries(ids).forEach(([sid, v]) => { kn[sid] = v; const [k, , a] = v.split('|'); add(a, k, 0); });
    Object.entries(Object.assign({}, prev || {}, known || {})).forEach(([sid, v]) => {
      if (ids[sid] || !done[sid]) return;
      kn[sid] = v; const [k, , a] = v.split('|'); add(a, k, done[sid] === 'pk' ? 1 : 2);
    });
    return { cpts, ids, ev, known: kn, arc };
  }
  function addEv(acc, ev) {
    acc.c = (acc.c || 0) + ev.c; acc.x = (acc.x || 0) + ev.x;
    ['fl', 'ar', 'cp'].forEach((k) => { acc[k] = acc[k] || {}; Object.entries(ev[k]).forEach(([n, v]) => { acc[k][n] = (acc[k][n] || 0) + v; }); });
    return acc;
  }


  /* ----- 「他」のケースの元の棚を FCリサーチのコンテナ履歴から調べる ----- */
  //   パレット（paX1…）やリザーブに載っているケースは、ロケーションからフロアが分からない。
  //   コンテナ履歴を新しい順に見て、最初に出てくる R-<フロア>- の棚をそのケースの棚とする（例：R-2-B033A511 → paX1… の Pick 完了）
  const FCR = 'https://qifcr.fe.aftx.amazonoperations.app/' + C3.FC + '/results/container-history';
  function fcrHistory(sid) {
    return new Promise((res, rej) => GM_xmlhttpRequest({
      method: 'POST', url: FCR, data: 's=' + encodeURIComponent(sid), timeout: 20000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      onload: (r) => (r.status >= 200 && r.status < 300 ? res(r.responseText) : rej(new Error('FCリサーチ HTTP ' + r.status))),
      onerror: () => rej(new Error('FCリサーチ 通信エラー')), ontimeout: () => rej(new Error('FCリサーチ タイムアウト')),
    }));
  }
  function binFromHistory(html) {
    if (!/コンテナ履歴|container-history|移動日/i.test(html)) throw new Error('FCリサーチにログインし直してください');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const tr of doc.querySelectorAll('tbody tr')) {   // 新しい順に並んでいる
      const td = [...tr.children].map((c) => c.textContent.trim());
      if (td.length < 5) continue;
      const hit = [td[3], td[4]].find((v) => /^R-\d+-[A-Z]/i.test(v));
      if (hit) return hit;
    }
    return '';
  }

  /* ----- ExSD 画面（Work Pool × CPT の件数表）を読む：数字のリンク先（明細）の WorkPool と CPT の時刻から拾う ----- */
  const EXSD_POOL = { PickingNotYetPicked: 'rem', PickingPicked: 'pk', Palletized: 'pal', Loaded: 'ld' };
  function snapKey(t) {
    let best = null, bd = 3 * 60000 + 1;
    Object.keys(GM_getValue('ratio', {})).forEach((k) => { const m = k.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})$/); if (!m) return;
      const tk = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime(), d = Math.abs(tk - t); if (d < bd) { bd = d; best = k; } });
    return best || (DKEY(t) + '_' + HM(t).replace(':', ''));
  }
  function exsdParse(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html'), mx = {};
    doc.querySelectorAll('a[href]').forEach((a) => {
      let u; try { u = new URL(a.getAttribute('href'), location.origin + '/'); } catch (e) { return; }
      const wp = u.searchParams.get('WorkPool') || u.searchParams.get('workPool'); if (!EXSD_POOL[wp]) return;
      let st = null, en = null; u.searchParams.forEach((v, key) => { if (/RangeStartMillis$/i.test(key)) st = +v; if (/RangeEndMillis$/i.test(key)) en = +v; });
      if (!st || !en || en - st > 30 * 60000) return;   // 「合計」「Earlier」「Later」の列は使わない
      const v = parseInt(a.textContent.replace(/[^\d]/g, ''), 10); if (!Number.isFinite(v)) return;
      // リンクの範囲は「CPT の1分前〜CPT」のようになっているので、終わりの時刻を CPT とする。CSV で分かっている CPT に近ければそちらに合わせる
      const t = Math.round((en - st <= 2 * 60000 ? en : st) / 60000) * 60000;
      const k = snapKey(t), id = wp + '|' + k;
      mx[id] = Math.max(mx[id] || 0, v);   // 同じセルのリンクが重なっても二重に数えない
    });
    const out = {};
    Object.entries(mx).forEach(([id, v]) => { const [wp, k] = id.split('|'); const o = (out[k] = out[k] || { rem: 0, pk: 0, pal: 0, ld: 0 }); o[EXSD_POOL[wp]] += v; });
    return Object.keys(out).length ? out : null;
  }
  // CSV を読む時間帯：7:00〜9:30 は15分ごと、9:30〜19:00 は毎時0分。それ以外（19:00〜翌7:00）は読まない
  const CSV_FROM = 7, CSV_TO = 19;
  function csvSlot(now) {
    const d = new Date(now), h = d.getHours(), m = d.getMinutes();
    if (h < CSV_FROM || h >= CSV_TO) return '';
    return DKEY(now) + ' ' + P2(h) + (h < 9 || (h === 9 && m < 30) ? P2(m - (m % 15)) : '00');
  }

  function rodeoMain() {
    const ONSITE = /rodeo/.test(location.host);
    if (ONSITE && !new RegExp('/' + C3.FC + '(/|$)', 'i').test(location.pathname)) return;
    const EVERY_MIN = 1;                         // ExSD 画面を読む間隔（分）
    const BACK_H = 36, AHEAD_H = 24 * 7;         // 読む CPT の範囲（今から36時間前〜7日先。先の CPT も当日に取ることがあるため）
    const POOLS = [...REM_POOLS, ...Object.keys(DONE_POOLS)];
    const COLS = ['LAST_EXSD', 'OUTER_OUTER_SCANNABLE_ID', 'OUTER_SCANNABLE_ID', 'SORT_CODE', 'SSP_STATE'];
    const shipTypes = () => GM_getValue('shipTypes', ['TRANSSHIPMENTS']);
    const base = RODEO_ORIGIN() + '/' + C3.FC;
    if (ONSITE && /\/ExSD/i.test(location.pathname)) GM_setValue('exsdUrl', location.href.replace(/[?&]_=\d+/, ''));   // 開いている ExSD 画面の条件をそのまま使う

    function csvUrl(pool, type, s, e) {
      const q = new URLSearchParams();
      q.append('_enabledColumns', 'on'); q.append('WorkPool', pool);
      COLS.forEach((c) => q.append('enabledColumns', c));
      q.append('ExSDRange.RangeStartMillis', String(s)); q.append('ExSDRange.RangeEndMillis', String(e));
      q.append('shipmentType', type);
      return `${base}/ItemListCSV?${q}`;
    }
    async function getCsv(url) {
      const r = await xfetch(url);
      const t = await r.text();
      if (!r.ok) throw new Error('Rodeo HTTP ' + r.status);
      if (/^\s*</.test(t) || !/Scannable ID/i.test(t.slice(0, 600))) throw new Error('Rodeo にログインし直してください（CSV の代わりに画面が返りました）');
      return t;
    }

    /* ----- 未Pick の CSV を1時間に1回、このPCに2日分だけ保存（あとで詳細を見たくなったとき用） ----- */
    const idb = () => new Promise((res, rej) => { const q = indexedDB.open('xjk1prog', 1); q.onupgradeneeded = () => q.result.createObjectStore('csv'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    async function saveCsv(key, text) {
      try {
        const db = await idb(); const tx = db.transaction('csv', 'readwrite'); const st = tx.objectStore('csv');
        st.put(text, key);
        const old = DKEY(Date.now() - 2 * 86400000) + ' ' + HM(Date.now()).slice(0, 2);
        st.getAllKeys().onsuccess = (e) => e.target.result.forEach((k) => { if (k < old) st.delete(k); });
      } catch (e) { /* 保存できなくても送信は続ける */ }
    }
    async function listCsv() { const db = await idb(); return new Promise((res) => { db.transaction('csv').objectStore('csv').getAllKeys().onsuccess = (e) => res(e.target.result); }); }
    async function loadCsv(k) { const db = await idb(); return new Promise((res) => { db.transaction('csv').objectStore('csv').get(k).onsuccess = (e) => res(e.target.result); }); }

    let busy = false, blocked = null, liteBusy = false, liveSig = '', liveAt = 0, liteOk = null, liteStAt = 0;
    /* ----- 1分ごと：ExSD 画面を読んで CPT ごとの数を送る（CSV より軽い） ----- */
    async function lite() {
      if (busy || liteBusy) return; liteBusy = true;
      try {
        keepAwake();   // 1分ごとにも画面を消さない設定を確かめる（外れていたらかけ直す）
        const sc = await senderCheck(false);
        if (!sc.ok) { ui.st(`別のPC（${sc.other.name}）が送信中のため、このPCは送りません`, true); return; }
        const url = GM_getValue('exsdUrl', '') || `${base}/ExSD?yAxis=WORK_POOL&zAxis=NONE&shipmentTypes=ALL`;
        const r = await xfetch(url);
        if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) throw new Error('Rodeo にログインし直してください（ログイン画面に移りました）');
        const html = await r.text();
        if (!r.ok) throw new Error('ExSD HTTP ' + r.status);
        const U = exsdParse(html);
        if (!U) throw new Error('ExSD 画面の表を読めません（Rodeo にログインし直すか、ExSD 画面を一度開いてください）');
        const ratio = GM_getValue('ratio', { _all: 8 }), now = Date.now(), cpts = {};
        // v4.0：未Pick（PickingNotYetPicked）は明細 CSV の行数（＝ケース数）で数える。2分ごとに読み直す
        let nyc = GM_getValue('nypCount', null);
        { const bd = GM_getValue('nypData', null);   // v5.0：CPT のバーが読んだ未Pick（2分以内）があればそれを使う（同じ CSV を二重に読まない）
          if (bd && bd.list && now - (bd.at || 0) < 130000) { const cnt = {}; bd.list.forEach((c) => { cnt[c.k] = (cnt[c.k] || 0) + c.rem; }); nyc = { at: bd.at, cnt }; } }
        if (!nyc || now - nyc.at > 130000) {
          try {
            const cnt = {}, seen = {}, s0 = now - BACK_H * 3600000, e0 = now + AHEAD_H * 3600000;
            for (const t of shipTypes()) csvParse(await getCsv(csvUrl('PickingNotYetPicked', t, s0, e0))).rows.forEach((r) => {
              const sid = r['Scannable ID'], c = cptKey(r['Need To Ship By Date']); if (!sid || !c || seen[sid]) return; seen[sid] = 1; cnt[c.k] = (cnt[c.k] || 0) + 1; });
            nyc = { at: now, cnt }; GM_setValue('nypCount', nyc);
          } catch (e) { if (isLoginErr(e.message)) throw e; nyc = null; }
        }
        const qOf = (k, w) => { const r = ratio[k]; if (r && typeof r === 'object') return (w === 'r' ? r.r : r.d) || r.r || r.d || ratio._all || 8; return r || ratio._all || 8; };
        const snap = (k) => (U[k] ? k : snapKey(new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10), +k.slice(11, 13), +k.slice(13, 15)).getTime()));
        if (nyc) Object.keys(nyc.cnt).forEach((k) => { const k2 = snap(k); if (!U[k2]) U[k2] = { rem: 0, pk: 0, pal: 0, ld: 0 }; });
        let rem = 0; Object.entries(U).forEach(([k, u]) => {
          let r0 = nyc ? 0 : Math.round(u.rem / qOf(k, 'r'));
          if (nyc) Object.entries(nyc.cnt).forEach(([k3, v]) => { if (snap(k3) === k) r0 += v; });
          cpts[k] = [r0, Math.round(u.pk / qOf(k, 'd')), Math.round(u.pal / qOf(k, 'd')), Math.round(u.ld / qOf(k, 'd'))]; rem += r0; });
        const sig = JSON.stringify(cpts);
        if (sig !== liveSig || now - liveAt > 10 * 60000) { await fb3.put('live', { at: now, est: true, csvAt: GM_getValue('csvAt', 0), cpts }); liveSig = sig; liveAt = now; }
        const m = new Date(now).getMinutes(), slot = `${DKEY(now)}/${P2(new Date(now).getHours())}${P2(m - (m % 15))}`;
        if (GM_getValue('histSlot', '') !== slot) { await fb3.put(`hist/${slot}`, cpts); GM_setValue('histSlot', slot); }
        sessMark('rodeo', true); GM_setValue('failUntil_sender', 0);
        if (liteOk !== true || now - liteStAt > 10 * 60000) { await putStatus('rodeo', true, `ExSD 1分ごと・未Pick 約${rem}ケース`); liteOk = true; liteStAt = now; }
        const ca = GM_getValue('csvAt', 0), nx = nextCsv(now);
        ui.st(`${HM(now)} ExSD　未Pick 約${rem.toLocaleString()}ケース・CPT ${Object.keys(cpts).length}本`);
        ui.sub(`CSV 最終 ${ca ? HM(ca) : '—'}・次 ${nx}　${wakeState}`);
      } catch (err) {
        ui.st('ExSD：' + err.message, true);
        sessMark('rodeo', false, err.message); senderRelease('R');
        if (liteOk !== false) { await putStatus('rodeo', false, err.message); liteOk = false; liteStAt = Date.now(); }
      } finally { liteBusy = false; }
    }
    function nextCsv(now) { for (let i = 1; i <= 24 * 60; i++) { const t = now + i * 60000, sl = csvSlot(t); if (sl && sl !== GM_getValue('csvSlot', '') && sl !== csvSlot(t - 60000)) return HM(t); } return '—'; }
    async function run(force) {
      if (busy) return; busy = true;
      try {
        keepAwake();
        const sc = await senderCheck(force);
        if (!sc.ok) { blocked = sc.other; ui.st(`別のPC（${sc.other.name}）が送信中のため、このPCは送りません`, true); ui.sub('このPCで送るときは「このPCで送る」を押してください'); return; }
        blocked = null;
        ui.st('CSV を読み込み中…');
        const now = Date.now(), s = now - BACK_H * 3600000, e = now + AHEAD_H * 3600000;
        const pools = {}; let bytes = 0, nyp = '';
        for (const p of POOLS) {
          pools[p] = [];
          for (const t of shipTypes()) {
            const text = await getCsv(csvUrl(p, t, s, e)); bytes += text.length;
            if (p === 'PickingNotYetPicked') nyp += text;
            pools[p].push(...csvParse(text).rows);
          }
          await SLEEP(300);
        }
        // 「他」（棚以外に載っている未Pick）の元の棚を調べる。一度調べたケースは覚えておく
        const binOf = GM_getValue('binOf', {}), others = [];
        [...REM_POOLS].forEach((p) => (pools[p] || []).forEach((r) => { const sid = r['Scannable ID']; if (sid && !/^R-\d+-/i.test(r['Outer Scannable ID'] || '') && !(sid in binOf)) others.push(sid); }));
        let looked = 0, fcrErr = '';
        // FCリサーチは短時間に問い合わせすぎると HTTP 429（回数制限）になる。1件ずつ間を空け、429 が出たら15分休む
        const todo = [...new Set(others)].slice(0, 25);
        if ((GM_getValue('fcrWait', 0) || 0) > now) fcrErr = '回数制限のため ' + HM(GM_getValue('fcrWait', 0)) + ' まで休み中';
        else for (const sid of todo) {
          try { binOf[sid] = binFromHistory(await fcrHistory(sid)); looked++; }
          catch (e) { fcrErr = e.message; if (/429/.test(e.message)) GM_setValue('fcrWait', now + 15 * 60000); break; }
          await SLEEP(600);
        }
        // 今どのプールにもないケースは忘れる
        const alive = new Set(); POOLS.forEach((p) => (pools[p] || []).forEach((r) => alive.add(r['Scannable ID'])));
        Object.keys(binOf).forEach((k) => { if (!alive.has(k)) delete binOf[k]; });
        GM_setValue('binOf', binOf);
        // 分かった棚をロケーションとして使う（フロア・エリアの判定用。元の CSV の値は変えない）
        let fixed = 0;
        REM_POOLS.forEach((p) => (pools[p] || []).forEach((r) => { const b = binOf[r['Scannable ID']]; if (b && !/^R-\d+-/i.test(r['Outer Scannable ID'] || '')) { r['Outer Scannable ID'] = b; fixed++; } }));
        const pending = Math.max(0, [...new Set(others)].length - looked);
        const prevRaw = GM_getValue('prevIds', null);
        const prev = prevRaw && prevRaw.at > now - 3 * 3600000 ? prevRaw.ids : null;   // 3時間より古い記録とは比べない
        const R = rodeoSummarize(pools, prev, GM_getValue('known', null));
        GM_setValue('prevIds', { at: now, ids: R.ids });
        GM_setValue('known', R.known);

        // 時間ごとの Pick 数（このPCで足し込み、今の時間帯だけ送る）
        const tEv = now - 5 * 60000;   // 毎時0分の CSV で見つかった Pick は、その前の1時間のもの
        const hk = DKEY(tEv) + '|' + P2(new Date(tEv).getHours());
        const acc = GM_getValue('hourAcc', {});
        acc[hk] = addEv(acc[hk] || {}, R.ev);
        Object.keys(acc).forEach((k) => { if (k < DKEY(now - 2 * 86400000)) delete acc[k]; });
        GM_setValue('hourAcc', acc);

        const tot = { rem: 0, pk: 0, pal: 0, ld: 0 };
        Object.values(R.cpts).forEach((o) => { tot.rem += o.rem; tot.pk += o.pk; tot.pal += o.pal; tot.ld += o.ld; });
        await fb3.put('now', { at: now, pc: pcName(), cpts: R.cpts, arc: R.arc, tot, kb: Math.round(bytes / 1024) });
        // 1ケースあたりのユニット数（ExSD 画面のユニットをケースに直すため）。CSV の時点の数をそのまま live にも送る
        { const ratio = {}; let U = 0, C = 0; const lv = {};
          // v4.0：1ケースあたりの個数を「未Pick」と「Pick 済み」で分けて持つ
          Object.entries(R.cpts).forEach(([k, o]) => { const c = o.rem + o.pk + o.pal + o.ld, dn = o.pk + o.pal + o.ld; lv[k] = [o.rem, o.pk, o.pal, o.ld];
            if (c && o.u) { ratio[k] = { r: o.rem && o.remU ? o.remU / o.rem : o.u / c, d: dn && o.u - o.remU > 0 ? (o.u - o.remU) / dn : o.u / c }; U += o.u; C += c; } });
          ratio._all = C ? U / C : (GM_getValue('ratio', {})._all || 8); GM_setValue('ratio', ratio);
          await fb3.put('live', { at: now, csv: true, cpts: lv }); liveSig = JSON.stringify(lv); liveAt = now; }
        await fb3.put(`hour/${DKEY(tEv)}/${P2(new Date(tEv).getHours())}`, Object.assign({ at: now }, acc[hk]));
        // 15分ごとに CPT ごとの数を記録（積み上げグラフ・振り返り用）
        const m = new Date(now).getMinutes();
        { const slot = `${DKEY(now)}/${P2(new Date(now).getHours())}${P2(m - (m % 15))}`;
          if (GM_getValue('histSlot', '') !== slot) { const h = {}; Object.entries(R.cpts).forEach(([k, o]) => { h[k] = [o.rem, o.pk, o.pal, o.ld]; }); await fb3.put(`hist/${slot}`, h); GM_setValue('histSlot', slot); } }
        const hh = HM(now).slice(0, 2);
        if (GM_getValue('csvSaved', '') !== DKEY(now) + ' ' + hh) { await saveCsv(DKEY(now) + ' ' + hh, nyp); GM_setValue('csvSaved', DKEY(now) + ' ' + hh); }
        await putStatus('rodeo', true, `CPT ${Object.keys(R.cpts).length}本・未Pick ${tot.rem}ケース`);
        GM_setValue('csvSlot', csvSlot(now) || GM_getValue('csvSlot', ''));
        GM_setValue('csvAt', now);
        ui.st(`${HM(now)} CSV　未Pick ${tot.rem.toLocaleString()}ケース・CPT ${Object.keys(R.cpts).length}本・前回からのPick ${R.ev.c}ケース`);
        ui.sub(`読み込み ${Math.round(bytes / 1024)}KB　${wakeState}${prev ? '' : '　（初回のため Pick 数は次回から）'}　他→棚 ${fixed}件${pending ? '・未確認 ' + pending : ''}${fcrErr ? '　FCリサーチ：' + fcrErr : ''}`);
      } catch (err) {
        ui.st('CSV 失敗：' + err.message, true);
        sessMark('rodeo', false, err.message); senderRelease('R');
        GM_setValue('csvFailAt', Date.now());
        await putStatus('rodeo', false, 'CSV：' + err.message); liteOk = false; liteStAt = Date.now();
      } finally { busy = false; }
    }

    const ui = panel('XJK1 進捗送信（Rodeo）', [
      ['今すぐCSV', () => run()],
      ['このPCで送る', () => { if (confirm('このPCを送信PCにします。別のPCで送っている場合、そちらは止まります。よろしいですか？')) run(true); }],
      ['保存したCSV', async () => {
        try {
          const ks = (await listCsv()).sort().reverse();
          if (!ks.length) { alert('まだ保存されていません'); return; }
          const k = prompt('取り出す時刻を入力してください（未Pick の CSV）\n\n' + ks.join('\n'), ks[0]); if (!k) return;
          const t = await loadCsv(k.trim()); if (!t) { alert('見つかりません'); return; }
          const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'text/csv' })); a.download = `XJK1_未Pick_${k.trim().replace(/[ :]/g, '_')}.csv`; a.click();
        } catch (e) { alert(e.message); }
      }],
    ], 'rodeo');
    ui.st('待機中');

    // 1分ごと（毎分20秒）：CSV の時間（7:00〜9:30 は15分ごと・9:30〜19:00 は毎時0分）ならまだ読んでいなければ CSV、それ以外は ExSD 画面だけ
    async function step() {
      const now = Date.now(), sl = csvSlot(now);
      // CSV に失敗したら5分は ExSD だけにする（ログイン切れなどで毎分 CSV を取りに行かないように）
      if (sl && GM_getValue('csvSlot', '') !== sl && now - (GM_getValue('csvFailAt', 0) || 0) > 5 * 60000) await run(); else await lite();
    }
    function tick() {
      const d = new Date(), next = new Date(d);
      next.setSeconds(20, 0); next.setMinutes(d.getMinutes() + 1);
      setTimeout(() => { if (lead()) step(); tick(); }, Math.max(5000, next - d));
    }
    const lead = tabLeader('rodeo');
    if (lead()) { keepAwake(); setTimeout(() => step(), 3000); }
    else ui.st('別のタブで動いています（そのタブを閉じると、こちらが引き継ぎます）');
    setInterval(lead, 30000);
    tick();
  }

  /* ======================================================================
     Picking Console：Pick Workforce（/api/fcs/XJK1/workforce）→ progress/v3/pickers
       誰が（ログイン・名前）、どの宛先（Process Path）、どのエリア（Pick Area）、今どこ（ロケーション）、どのCPT（バッチの最も早い ExSD）
     ====================================================================== */
  function pickerRow(p) {
    const loc = String(p.location || ''), area = String(p.pickArea || '');
    const m = loc.match(/^R-(\d+)-([A-Za-z])/i) || area.match(/^r(\d+)-([a-z])/i);
    const s = (v) => (v == null ? '' : String(v));
    return {
      u: s(p.userId), n: s(p.name), pp: s(p.processPath), a: area, l: loc,
      fl: m ? m[1] + 'F' : '', la: m ? 'r' + m[1] + '-' + m[2].toLowerCase() : '',
      act: !!p.active, t: p.lastActivityTime ? Math.round(p.lastActivityTime * 1000) : 0,
      cpt: p.batchEarlierExSD ? p.batchEarlierExSD * 1000 : 0, b: s(p.batchId), c: s(p.lastContainerId),
    };
  }
  function pickMain() {
    const EVERY_SEC = 30;   // Picking Console を読む間隔（秒）。軽いデータなので30秒ごと
    let busy = false;
    async function run(force) {
      if (busy) return; busy = true;
      try {
        keepAwake();
        const sc = await senderCheck(force, 'P');
        if (!sc.ok) { ui.st(`別のPC（${sc.other.name}）が送信中のため、このPCは送りません`, true); return; }
        const r = await xfetch(`${PC_ORIGIN}/api/fcs/${C3.FC}/workforce`);
        const t = await r.text(); let j = null;
        try { j = JSON.parse(t); } catch (e) { /* ignore */ }
        if (!r.ok || !j || !Array.isArray(j.pickerStatusList)) throw new Error(r.status === 401 || r.status === 403 || !j ? 'Picking Console にログインし直してください' : 'Picking Console HTTP ' + r.status);
        const list = j.pickerStatusList.map(pickerRow);
        // スキャナー内（HFO1 と同じ /process-paths/inScanner）：人ごとの付与の残り。k＝件数（行の数）、q＝数量の合計
        let scn = null;
        try {
          const r2 = await xfetch(`${PC_ORIGIN}/api/fcs/${C3.FC}/process-paths/inScanner`);
          const j2 = r2.ok ? await r2.json() : null, L = (j2 && j2.inScannerPickList) || [];
          // XJK1 は pickerLogin が空なので、バッチ ID（Pick Workforce の batchId と同じ）で人とつなぐ
          const by = {}, byB = {};
          L.forEach((x) => { const q = Number(x.pickQuantity) || 0, u = String(x.pickerLogin || '').trim(), b = String(x.batchId || '').trim();
            if (u) { const o = (by[u] = by[u] || { k: 0, q: 0 }); o.k += 1; o.q += q; }
            if (b) { const o = (byB[b] = byB[b] || { k: 0, q: 0 }); o.k += 1; o.q += q; } });
          let mU = 0;
          list.forEach((x) => { const o = by[x.u] || (x.b ? byB[x.b] : null); x.k = o ? o.k : 0; x.q = o ? o.q : 0; if (o) mU++; });
          scn = { ok: !!j2, n: L.length, u: mU, b: Object.keys(byB).length };
          // 人ごとの進み（HFO1 と同じ考え方）：付与の残り（件数）が減った分を Pick 済み、増えた分を付与に足す。
          //   残りが0になったあとに新しく付与されたとき、または30分以上記録が途切れたときは数え直す
          const nowP = Date.now(), pg = GM_getValue('pgAcc', {}), nx = {};
          list.forEach((x) => {
            const cur = x.k || 0, o = pg[x.u];
            let r;
            if (!o || nowP - (o.at || 0) > 30 * 60000 || (!(o.left > 0) && cur > 0) || (x.b && o.b && o.b !== x.b && cur > 0)) r = cur ? { s: nowP, t: cur, d: 0 } : (o && nowP - (o.at || 0) < 2 * 3600000 ? { s: o.s, t: o.t, d: o.d } : null);
            else { r = { s: o.s, t: o.t, d: o.d }; if (cur < o.left) r.d += o.left - cur; else if (cur > o.left) r.t += cur - o.left; }
            if (!r) return;
            r.left = cur; r.b = x.b || (o && o.b) || ''; r.at = cur || !o ? nowP : (o.left > 0 ? nowP : o.at); nx[x.u] = r;
            x.gt = r.t; x.gd = r.d; x.gs = r.s;
          });
          GM_setValue('pgAcc', nx);
          // ---- 付与の行が消えた＝取れた：エリア・CPT・宛先ごとに数える（マスの残数と、直近60分の速さに使う） ----
          const rowsNow = {}, uOfB = {};
          list.forEach((x) => { if (x.b) uOfB[x.b] = x.u; });
          L.forEach((x) => { const id = String(x.demandId || '') + '|' + String(x.scannableId || '');
            rowsNow[id] = [String(x.pickArea || '').toLowerCase(), x.expectedShipmentDate ? Math.round(x.expectedShipmentDate / 60) * 60000 : 0, String(x.processPath || '').replace(/^PPTrans/, ''), String(x.batchId || '')]; });
          const prevRows = GM_getValue('scRows', null), prevAt = GM_getValue('scRowsAt', 0), gap = nowP - prevAt > 10 * 60000;
          const ev = []; if (prevRows && !gap) Object.entries(prevRows).forEach(([id, v]) => { if (!rowsNow[id]) ev.push(v); });
          GM_setValue('scRows', rowsNow); GM_setValue('scRowsAt', nowP);
          const csvAt = GM_getValue('csvAt', 0);
          let pa = GM_getValue('pcAcc', { since: 0, a: {} }); if (pa.since !== csvAt) pa = { since: csvAt, a: {} };   // CSV を読み直したら数え直す
          let lg = GM_getValue('pcLog', []).filter((e) => nowP - e[0] < 60 * 60000), st = GM_getValue('pcStart', 0);
          if (gap || !st) st = nowP;
          ev.forEach(([ar, t, dst, b]) => { if (!ar || !t) return; const k = DKEY(t) + '_' + HM(t).replace(':', '') + '|' + dst;
            (pa.a[ar] = pa.a[ar] || {})[k] = (pa.a[ar][k] || 0) + 1; lg.push([nowP, ar, uOfB[b] || '']); });
          GM_setValue('pcAcc', pa); GM_setValue('pcLog', lg); GM_setValue('pcStart', st);
          // v4.0：人ごとの Pick 数（ケース）を時間ごとに残す → progress/v3/pu/<日付>/<時>
          if (ev.length) { const hk2 = DKEY(nowP) + '|' + P2(new Date(nowP).getHours()), pu = GM_getValue('puAcc', {}), o2 = (pu[hk2] = pu[hk2] || {});
            ev.forEach(([ar, , , b]) => { const u = uOfB[b] || '?'; o2[u] = (o2[u] || 0) + 1; });
            Object.keys(pu).forEach((k) => { if (k < DKEY(nowP - 2 * 86400000)) delete pu[k]; }); GM_setValue('puAcc', pu);
            await fb3.put(`pu/${DKEY(nowP)}/${P2(new Date(nowP).getHours())}`, Object.assign({ at: nowP }, o2)); }
          const r60 = { ar: {}, fl: {}, u: {}, c: lg.length, win: Math.round(Math.min(60, (nowP - st) / 60000)) };
          lg.forEach(([, ar, u]) => { r60.ar[ar] = (r60.ar[ar] || 0) + 1; const f = (ar.match(/^r(\d+)/) || [])[1]; if (f) r60.fl[f + 'F'] = (r60.fl[f + 'F'] || 0) + 1; if (u) r60.u[u] = (r60.u[u] || 0) + 1; });
          await fb3.put('pc', { at: nowP, since: pa.since, acc: pa.a, r60 });
          scn.ev = ev.length;
        } catch (e) { scn = { ok: false, err: e.message }; }
        const now = Date.now();
        await fb3.put('pickers', { at: now, pc: pcName(), list, sc: scn });
        // 時間ごとのピッカーの延べ時間（作業中の人×2分）。1人あたりの CPH に使う
        const hk = DKEY(now) + '|' + P2(new Date(now).getHours());
        const acc = GM_getValue('hcAcc', {}), h = (acc[hk] = acc[hk] || { u: {} });
        list.forEach((x) => { if (x.act || (x.t && now - x.t < 10 * 60000)) h.u[x.u] = (h.u[x.u] || 0) + EVERY_SEC / 60; });
        Object.keys(acc).forEach((k) => { if (k < DKEY(now - 2 * 86400000)) delete acc[k]; });
        GM_setValue('hcAcc', acc);
        const mins = Object.values(h.u).reduce((a, b) => a + b, 0);
        await fb3.put(`hc/${DKEY(now)}/${P2(new Date(now).getHours())}`, { n: Object.keys(h.u).length, m: Math.round(mins), at: now });
        sessMark('pick', true); GM_setValue('failUntil_senderP', 0);
        await putStatus('pick', true, `ピッカー ${list.length}人`);
        ui.st(`${HM(now)} 送信　ピッカー ${list.length}人（作業中 ${list.filter((x) => x.act).length}人）　スキャナー内 ${scn && scn.ok ? scn.n + "件・" + scn.u + "人（バッチ " + scn.b + "）・今回の Pick " + (scn.ev || 0) : "読めず"}`);
        ui.sub(wakeState);
      } catch (err) {
        ui.st('失敗：' + err.message, true);
        sessMark('pick', false, err.message); senderRelease('P');
        await putStatus('pick', false, err.message);
      } finally { busy = false; }
    }
    const ui = panel('XJK1 進捗送信（Picking Console）', [['今すぐ送る', () => run()]], 'pick');
    const lead = tabLeader('pick');
    if (lead()) { ui.st('待機中'); setTimeout(() => run(), 3000); }
    else ui.st('別のタブで動いています（そのタブを閉じると、こちらが引き継ぎます）');
    setInterval(() => { if (lead()) run(); }, EVERY_SEC * 1000);
  }

  /* ===== 開いているサイトで処理を分ける（片方でエラーが出ても、ほかには影響しない） ===== */
  const host = location.host;
  // v5.7：どの PC のどの画面で本体が動いたかを残す（動いていないのか、読めていないのかを見分けるため）
  fb3.put('seen/' + pcId() + '/' + host.replace(/[.#$\[\]\/]/g, '_'), { name: pcName(), at: Date.now(), ver: VER, url: location.pathname.slice(0, 80) }).catch(() => {});
  console.log('[XJK1] 本体 v' + VER + ' を動かしました（' + host + '）');
  try {
    if (/^fclm-portal[\w.-]*\.amazon\.com$/.test(host)) fclmMain();
    else {   // v4.0：Rodeo・Picking Console・Picker Eligibilities のどの画面でも、両方を動かす（同じPCでは種類ごとに1タブだけ）
      try { rodeoMain(); } catch (e) { console.error('[XJK1 進捗送信] Rodeo', e); }
      try { pickMain(); } catch (e) { console.error('[XJK1 進捗送信] Picking Console', e); }
      try { fclmMain(); } catch (e) { console.error('[XJK1 進捗送信] FCLM', e); }   // v4.1：FCLM も裏で読む
    }
  } catch (e) { console.error('[XJK1 進捗送信]', e); }
})();
