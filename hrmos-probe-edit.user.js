// ==UserScript==
// @name         HRMOS勤怠 修正画面の調査（読み取りのみ）
// @namespace    https://gworker.jp/
// @version      1.7.0
// @description  一括承認画面から修正画面の作りを調べて書き出す。「テスト送信」だけは、HRMOSが必ず断る値を1回送る
// @match        https://p.ieyasu.co/*bulk_approvals*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hrmos-probe-edit.user.js
// @downloadURL  https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/hrmos-probe-edit.user.js
// ==/UserScript==

// 「画面」「区分変更」「夜勤」「申請待ち」は読み取りのみ。HRMOSには保存しない。
// 「テスト送信」だけは、休憩2を「終わりが始まりより前」にした値を1回送り、HRMOSがどう断るかを見る。
(function () {
  'use strict';
  if (!/\/bulk_approvals(\/|$)/.test(location.pathname)) return;

  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const rows = () => [...document.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName') && tr.querySelector('td.cellDate a[href*="/edit/"]'));
  const empNo = (tr) => (tr.querySelector('td.cellName')?.childNodes[0]?.textContent || '').trim();
  const editUrl = (tr) => new URL(tr.querySelector('td.cellDate a[href*="/edit/"]').getAttribute('href'), location.origin).href;
  const workId = (tr) => (editUrl(tr).match(/\/edit\/(\d+)/) || [])[1];
  const cell = (tr, c, k) => txt(tr.querySelector(`td.${c} .${k}`));
  const toMin = (s) => (/^\d{1,2}:\d{2}$/.test(s) ? s.split(':').reduce((h, m) => h * 60 + +m, 0) : null);

  // ---- 画面右下の操作欄 ----
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483646;display:flex;gap:6px;flex-wrap:wrap;max-width:60vw';
  const mk = (label, fn, warn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label;
    b.style.cssText = `padding:7px 12px;border:1px solid ${warn ? '#e5484d' : '#94a3b8'};border-radius:6px;background:#fff;color:${warn ? '#b42318' : '#222'};font-size:13px;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.12)`;
    b.onclick = async () => {
      b.disabled = true; const t = b.textContent; b.textContent = '調べています…';
      const out = [];
      try { await fn(out); } catch (e) { out.push('失敗：' + e.message); }
      b.disabled = false; b.textContent = t;
      if (out.length) show(label, out.join('\n'));
    };
    bar.appendChild(b);
  };
  document.body.appendChild(bar);

  const pickRow = (msg) => {
    const rs = rows();
    if (!rs.length) { alert('一覧の鉛筆アイコンが見つかりません'); return null; }
    const no = (prompt(msg, '') || '').trim();
    if (!no) return rs[0];
    const hit = rs.find((tr) => empNo(tr) === no);
    if (!hit) alert(`社員番号 ${no} の行が見つかりません`);
    return hit || null;
  };
  async function getForm(tr) {
    const res = await fetch(editUrl(tr), { credentials: 'include' });
    const doc = parse(await res.text());
    return { res, doc, form: doc.getElementById('work_form') || doc.querySelector('form[action*="/works/"]') };
  }
  function dumpForm(form, out, only) {
    form.querySelectorAll('input, select, textarea').forEach((el) => {
      if (only && !only.test(el.name || '')) return;
      const a = [el.tagName.toLowerCase(), el.type ? `type=${el.type}` : '', el.name ? `name=${el.name}` : '', el.id ? `id=${el.id}` : ''];
      if (el.tagName === 'SELECT') a.push(`選択=${el.value}（${txt(el.selectedOptions[0])}）`);
      else if (el.type === 'checkbox' || el.type === 'radio') a.push(`value=${el.value}`, el.checked ? 'checked' : '未チェック');
      else if (el.name !== 'authenticity_token') a.push(`value=${JSON.stringify(el.value)}`);
      if (el.disabled) a.push('disabled');
      out.push(a.filter(Boolean).join('  '));
    });
    const btns = [...form.querySelectorAll('input[type=submit], button')].map((b) => `${b.name || ''}:${b.value || txt(b)}`);
    out.push('ボタン：' + [...new Set(btns)].join(' / '));
  }

  // 1) 1人分の修正画面（前の版と同じ）
  mk('画面', async (out) => {
    const tr = pickRow('調べる人の社員番号（空なら一覧の最初の人）'); if (!tr) return;
    const { res, form } = await getForm(tr);
    out.push(`社員番号 ${empNo(tr)}　HTTP ${res.status}`, '');
    if (!form) { out.push('修正フォームが見つかりません'); return; }
    dumpForm(form, out);
  });

  // 2) 勤務区分を変えたときにHRMOSが裏で返す内容（読み取りのみ）
  mk('区分変更', async (out) => {
    const tr = pickRow('調べる人の社員番号（空なら一覧の最初の人）'); if (!tr) return;
    const { form } = await getForm(tr);
    const sel = form && form.querySelector('#work_segment_id');
    if (!sel) { out.push('勤務区分の選択欄が見つかりません'); return; }
    const id = workId(tr);
    for (const o of [...sel.options].filter((x) => x.value)) {
      const res = await fetch(`/works/default_segment?id=${id}&sid=${o.value}`, {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/javascript, application/javascript, */*; q=0.01' },
      });
      const t = await res.text();
      out.push(`== ${o.value}:${txt(o)}　HTTP ${res.status}　${t.length}文字 ==`, t.slice(0, 2500), '');
    }
  });

  // 3) 夜勤（日またぎ）の人の「翌日」まわり（読み取りのみ）
  mk('夜勤', async (out) => {
    // 2ページ目以降も、このスクリプトで直接読み込んで調べる（読み取りのみ）
    const pageUrl = (p) => { const u = new URL(location.href); u.searchParams.set('page', String(p)); return u.toString(); };
    const all = [];
    let maxPage = 1;
    for (let p = 1; p <= maxPage && p <= 20; p++) {
      const doc = parse(await (await fetch(pageUrl(p), { credentials: 'include' })).text());
      doc.querySelectorAll('a[href*="page="]').forEach((a) => { const n = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (n > maxPage && n < 100) maxPage = n; });
      const trs = [...doc.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName'));
      trs.forEach((tr) => all.push({ tr, p }));
      if (!trs.length) break;
    }
    const t1 = (r) => txt(r.querySelector('td.cellTime01')), t2 = (r) => txt(r.querySelector('td.cellTime02'));
    const hours = (t) => (t.match(/(\d{1,2}):\d{2}/g) || []).map((x) => +x.split(':')[0]);
    const isN = (r) => {
      if (/翌/.test(t2(r))) return true;
      if (hours(t2(r)).some((h) => h >= 24)) return true;
      const s = toMin(cell(r, 'cellTime01', 'item01') || cell(r, 'cellTime01', 'item02'));
      const e = toMin((cell(r, 'cellTime02', 'item01') || cell(r, 'cellTime02', 'item02')).replace(/^翌\s*/, ''));
      return (s !== null && e !== null && e <= s) || (s !== null && s >= 17 * 60);
    };
    const night = all.filter(({ tr }) => isN(tr));
    out.push(`全${maxPage}ページ・${all.length}行のうち、夜勤らしい行 ${night.length} 件`);
    const sh = all.map(({ tr }) => hours(t1(tr))[0]).filter((h) => h !== undefined);
    const eh = all.map(({ tr }) => Math.max(-1, ...hours(t2(tr)))).filter((h) => h >= 0);
    out.push(`出勤の時（最小〜最大）：${sh.length ? Math.min(...sh) + '〜' + Math.max(...sh) : 'なし'}　退勤の時（最小〜最大）：${eh.length ? Math.min(...eh) + '〜' + Math.max(...eh) : 'なし'}`, '');
    // 夜勤かもしれない人（出勤が14時以降・退勤が9時以前・「翌」付き・勤務区分に夜の字）を一覧にする
    const k1 = (tr) => txt(tr.querySelector('td.cellKubun .item01')), k2 = (tr) => txt(tr.querySelector('td.cellKubun .item02'));
    const maybe = all.filter(({ tr }) => {
      const sh0 = hours(t1(tr))[0], eh0 = hours(t2(tr));
      return isN(tr) || (sh0 !== undefined && sh0 >= 14) || eh0.some((h) => h <= 9) || /夜/.test(k1(tr) + k2(tr));
    });
    out.push(`== 夜勤かもしれない人 ${maybe.length}人（○＝本体が夜勤と判定）==`);
    maybe.slice(0, 80).forEach(({ tr, p }) => out.push(`${isN(tr) ? '○' : '×'} ${p}P ${empNo(tr)}  区分「${k1(tr)}／${k2(tr)}」 出勤「${t1(tr)}」 退勤「${t2(tr)}」`));
    out.push('');
    night.slice(0, 5).forEach(({ tr, p }) => {
      out.push(`${p}ページ目　社員番号 ${empNo(tr)}　鉛筆 ${tr.querySelector('td.cellDate a[href*="/edit/"]') ? 'あり' : 'なし'}　申請承認欄「${txt(tr.querySelector('td.cellBtn')).slice(0, 20)}」`);
      out.push('  出勤欄 ' + (tr.querySelector('td.cellTime01')?.innerHTML || '').replace(/\s+/g, ' ').trim().slice(0, 300));
      out.push('  退勤欄 ' + (tr.querySelector('td.cellTime02')?.innerHTML || '').replace(/\s+/g, ' ').trim().slice(0, 300));
    });
    if (!night.length) {
      out.push('夜勤らしい行が見つからないため、退勤の時刻が遅い順に3件書き出します：');
      all.filter(({ tr }) => hours(t2(tr)).length).sort((a, b) => Math.max(...hours(t2(b.tr))) - Math.max(...hours(t2(a.tr)))).slice(0, 3)
        .forEach(({ tr, p }) => out.push(`  ${p}P ${empNo(tr)}  出勤「${t1(tr)}」 退勤「${t2(tr)}」`));
      return;
    }
    // 「翌」付きの退勤がある人を優先して修正画面を読む（翌日にチェックが入った状態を見るため）
    const withPen = night.filter(({ tr }) => tr.querySelector('td.cellDate a[href*="/edit/"]'));
    const hit = withPen.find(({ tr }) => /翌/.test(t2(tr))) || withPen[0];
    if (!hit) { out.push('', '夜勤の行に鉛筆アイコンがないため、修正画面は読めませんでした。'); return; }
    const url = new URL(hit.tr.querySelector('td.cellDate a[href*="/edit/"]').getAttribute('href'), location.origin).href;
    const doc = parse(await (await fetch(url, { credentials: 'include' })).text());
    const form = doc.getElementById('work_form');
    out.push('', `== 修正画面（社員番号 ${empNo(hit.tr)}）==`);
    if (!form) { out.push('修正フォームが見つかりません'); return; }
    dumpForm(form, out, /next_day|_at_str|segment|status/);
  });

  // 読込確認：HRMOSの全ページの人と、今の画面に並んでいる人を比べる（読み取りのみ）
  mk('読込確認', async (out) => {
    const pageUrl = (p) => { const u = new URL(location.href); u.searchParams.set('page', String(p)); return u.toString(); };
    const idOf = (tr) => (tr.querySelector('[id^="work_edit_"]')?.id || '').replace('work_edit_', '') || ((tr.querySelector('a[href*="/edit/"]')?.getAttribute('href') || '').match(/\/edit\/(\d+)/) || [])[1] || '';
    const src = new Map();
    let maxPage = 1, totalText = '';
    for (let p = 1; p <= maxPage && p <= 50; p++) {
      const doc = parse(await (await fetch(pageUrl(p), { credentials: 'include' })).text());
      doc.querySelectorAll('a[href*="page="]').forEach((a) => { const n = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (n > maxPage && n < 100) maxPage = n; });
      if (!totalText) { const m = (doc.body.textContent || '').match(/(全\s*[\d,]+\s*件|[\d,]+\s*件中)/); if (m) totalText = m[1]; }
      const trs = [...doc.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName'));
      out.push(`${p}ページ目：${trs.length}人`);
      trs.forEach((tr) => src.set(idOf(tr) || `?${p}-${empNo(tr)}`, { p, no: empNo(tr) }));
      if (!trs.length) break;
    }
    const screen = [...document.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName'));
    const scrIds = screen.map(idOf);
    const dup = scrIds.filter((id, i) => id && scrIds.indexOf(id) !== i);
    const missing = [...src.entries()].filter(([id]) => !scrIds.includes(id));
    const extra = scrIds.filter((id) => id && !src.has(id));
    out.push('', `HRMOS：全${maxPage}ページ・${src.size}人${totalText ? `（画面の表記：${totalText}）` : ''}`);
    out.push(`今の画面に並んでいる人：${screen.length}人`);
    out.push(`画面にいない人：${missing.length}人${missing.length ? '　' + missing.slice(0, 30).map(([, v]) => `${v.p}P ${v.no}`).join('、') : ''}`);
    out.push(`画面に2回出ている人：${dup.length}人${dup.length ? '　' + dup.slice(0, 30).join('、') : ''}`);
    out.push(`HRMOSにいないのに画面にいる人：${extra.length}人`);
  });

  // 近道：1ページの人数を増やせるか、申請状況で絞って読めるかを調べる（読み取りのみ）
  mk('近道', async (out) => {
    const countOf = async (mod) => {
      const u = new URL(location.href); u.searchParams.delete('page'); mod(u);
      const t0 = Date.now();
      const doc = parse(await (await fetch(u.toString(), { credentials: 'include' })).text());
      const n = [...doc.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName')).length;
      let maxPage = 1;
      doc.querySelectorAll('a[href*="page="]').forEach((a) => { const k = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (k > maxPage && k < 1000) maxPage = k; });
      return { n, maxPage, ms: Date.now() - t0, url: u.search };
    };
    out.push('== 1ページの人数（per）を増やせるか ==');
    for (const per of [50, 100, 200, 500]) {
      const r = await countOf((u) => u.searchParams.set('per', String(per)));
      out.push(`per=${per}：1ページ目 ${r.n}人・全${r.maxPage}ページ・${r.ms}ms`);
    }
    out.push('', '== 申請状況の選択肢 ==');
    const sels = [...document.querySelectorAll('select')].filter((s) => /status|申請/.test((s.name || '') + (s.id || '') + txt(s.options[0])));
    sels.forEach((s) => out.push(`select name=${s.name} id=${s.id}　選択肢：${[...s.options].map((o) => `${o.value}:${txt(o)}`).join(' | ')}`));
    const st = sels.find((s) => /works_status/.test(s.name || s.id)) || sels[0];
    if (st) {
      out.push('', '== 申請状況で絞ったときの人数 ==');
      for (const o of [...st.options]) {
        const r = await countOf((u) => { u.searchParams.set(st.name, o.value); });
        out.push(`${o.value || '(空)'}:${txt(o)}　1ページ目 ${r.n}人・全${r.maxPage}ページ・${r.ms}ms`);
      }
    }
    out.push('', `今の画面のURLの条件：${location.search}`);
  });

  // 条件：裏で別の条件で読むと、HRMOSがその条件を覚えるかを調べる（最後に元の条件で読み直して戻す）
  mk('条件', async (out) => {
    const load = async (mod) => {
      const u = new URL(location.href); u.searchParams.delete('page'); mod(u);
      const doc = parse(await (await fetch(u.toString(), { credentials: 'include' })).text());
      const n = [...doc.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName')).length;
      let maxPage = 1;
      doc.querySelectorAll('a[href*="page="]').forEach((a) => { const k = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (k > maxPage && k < 100000) maxPage = k; });
      const sel = (nm) => { const s = doc.querySelector(`select[name="${nm}"]`); return s ? `${s.value}:${txt(s.selectedOptions[0])}` : '(なし)'; };
      return { n, maxPage, lod: sel('lodgment'), st: sel('works_status'), url: u.search };
    };
    const fmt = (r) => `1ページ目 ${r.n}人・全${r.maxPage}ページ・拠点 ${r.lod}・申請状況 ${r.st}`;
    out.push(`今のURLの条件：${location.search}`, '');
    out.push('== 検索欄（画面の今の値） ==');
    document.querySelectorAll('form select, form input[type="text"], form input[type="hidden"]').forEach((el) => { if (el.name && !/token|utf8/.test(el.name)) out.push(`${el.tagName.toLowerCase()} name=${el.name} 値=${el.value}${el.tagName === 'SELECT' ? '（' + txt(el.selectedOptions[0]) + '）' : ''}`); });
    const per0 = new URL(location.href).searchParams.get('per');
    out.push('', '== 表示件数を覚えるか ==');
    const a = await load((u) => u.searchParams.delete('per'));
    out.push(`1) URLに表示件数なし：${fmt(a)}`);
    const b = await load((u) => u.searchParams.set('per', '7'));
    out.push(`2) 表示件数=7で読む：${fmt(b)}`);
    const c = await load((u) => u.searchParams.delete('per'));
    out.push(`3) もう一度URLに表示件数なし：${fmt(c)}　→ ${c.n === 7 ? 'HRMOSは表示件数を覚える' : '覚えない'}`);
    const d = await load((u) => { u.searchParams.delete('per'); u.searchParams.delete('search'); });
    out.push(`4) 表示件数なし・search=1もなし：${fmt(d)}`);
    out.push('', '== 拠点を覚えるか ==');
    const ls = document.querySelector('select[name="lodgment"]');
    const lod0 = new URL(location.href).searchParams.get('lodgment');
    if (ls) {
      const other = [...ls.options].find((o) => o.value && o.value !== (lod0 || ls.value));
      if (other) {
        const e = await load((u) => u.searchParams.set('lodgment', other.value));
        out.push(`5) 拠点=${other.value}:${txt(other)} で読む：${fmt(e)}`);
        const f = await load((u) => u.searchParams.delete('lodgment'));
        out.push(`6) URLに拠点なし：${fmt(f)}　→ ${f.lod.startsWith(other.value + ':') ? 'HRMOSは拠点を覚える' : '覚えない'}`);
      }
    } else out.push('拠点の選択欄（name=lodgment）が見つかりません');
    // 元に戻す：今のURLの条件に、表示件数を付けて読み直す
    const back = await load((u) => { if (!per0) u.searchParams.set('per', String(a.n >= 20 ? a.n : 50)); });
    out.push('', `== 元に戻した ==`, `${fmt(back)}（${back.url}）`);
  });

  // サマリ：一括アシストが保存しているサマリの中身（日ごと・拠点ごと）と、サマリ画面の大きさを見る（読み取りのみ）
  mk('サマリ', async (out) => {
    const J = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
    out.push(`画面の大きさ：${innerWidth}×${innerHeight}px　ページの縮小：${localStorage.getItem('hba_zoom') || '1'}`);
    const pn = document.getElementById('hba-panel');
    if (pn) { const r = pn.getBoundingClientRect(); out.push(`サマリの枠：幅${Math.round(r.width)}px・高さ${Math.round(r.height)}px・${pn.classList.contains('open') ? '開いている' : '閉じている'}`); }
    const tb = pn && pn.querySelector('.sm-tbl');
    if (tb) out.push(`サマリの表：幅${Math.round(tb.getBoundingClientRect().width)}px・行${tb.querySelectorAll('tbody tr').length}・見出し ${[...tb.querySelectorAll('thead th')].map((th) => txt(th)).join(' | ')}`);
    const LOC = J('hba_locmap_v1');
    out.push('', '== 拠点 ==');
    if (LOC) {
      const cnt = {}; Object.values(LOC.map || {}).forEach((v) => (cnt[v] = (cnt[v] || 0) + 1));
      out.push(`確認日 ${LOC.at}　社員番号の数 ${Object.keys(LOC.map || {}).length}`);
      Object.entries(LOC.names || {}).forEach(([v, n]) => out.push(`${v}:${n}　${cnt[v] || 0}人`));
    } else out.push('拠点の情報はまだありません');
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('hba_pend_'));
    for (const k of keys) {
      const P = J(k); if (!P || !P.days) continue;
      out.push('', `== ${k}（読んだ時刻 ${P.at ? new Date(P.at).toLocaleString() : '-'}） ==`);
      out.push('日付　①休み ②出勤 ③休憩 ④退勤 ⑤未承認 承認済　拠点ごと');
      Object.keys(P.days).sort().reverse().forEach((ds) => {
        const c = P.days[ds];
        const locs = c.loc ? Object.entries(c.loc).filter(([, o]) => o.n || o.off || o.start || o.brk || o.end)
          .map(([v, o]) => `${v === '?' ? '不明' : ((LOC && LOC.names && LOC.names[v]) || v)}(${o.off}/${o.start}/${o.brk}/${o.end}/${o.n})`).join(' ') : '(なし)';
        out.push(`${ds}　${c.off} ${c.start} ${c.brk} ${c.end} ${c.n} ${c.done ?? '-'}　${locs}`);
      });
    }
    out.push('', '拠点ごとの( )は ①/②/③/④/⑤未承認 の順です');
  });

  // 区分番号：全ページの人の修正画面を読み、勤務区分の番号（日勤102・夜勤103など）を並べる（読み取りのみ）
  mk('区分番号', async (out) => {
    const pageUrl = (p) => { const u = new URL(location.href); u.searchParams.set('page', String(p)); return u.toString(); };
    const all = []; let maxPage = 1;
    for (let p = 1; p <= maxPage && p <= 30; p++) {
      const doc = parse(await (await fetch(pageUrl(p), { credentials: 'include' })).text());
      doc.querySelectorAll('a[href*="page="]').forEach((a) => { const n = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (n > maxPage && n < 100) maxPage = n; });
      const trs = [...doc.querySelectorAll('#editGraphTable tr')].filter((tr) => tr.querySelector('td.cellName') && tr.querySelector('td.cellDate a[href*="/edit/"]'));
      trs.forEach((tr) => all.push(tr));
      if (!trs.length) break;
    }
    const t = (tr, c) => txt(tr.querySelector(`td.${c}`));
    const opts = new Map(); const bySeg = {}; const lines = [];
    for (let i = 0; i < all.length; i++) {
      const tr = all[i];
      const b0 = document.querySelector('#hba-probe-prog') || (() => { const d = document.createElement('div'); d.id = 'hba-probe-prog'; d.style.cssText = 'position:fixed;left:12px;bottom:56px;z-index:2147483646;background:#fff;border:1px solid #94a3b8;border-radius:6px;padding:4px 8px;font-size:12px'; document.body.appendChild(d); return d; })();
      b0.textContent = `修正画面を読んでいます ${i + 1}/${all.length}`;
      try {
        const doc = parse(await (await fetch(new URL(tr.querySelector('td.cellDate a[href*="/edit/"]').getAttribute('href'), location.origin).href, { credentials: 'include' })).text());
        const sel = doc.querySelector('#work_segment_id');
        if (sel) [...sel.options].forEach((o) => { if (o.value) opts.set(o.value, txt(o)); });
        const seg = sel ? sel.value : '?';
        const st = t(tr, 'cellTime01'), en = t(tr, 'cellTime02');
        const night = /翌/.test(en) || (parseInt((st.match(/(\d{1,2}):/) || [])[1] || '0', 10) >= 17);
        const noPunch = !/\d/.test(st + en);
        (bySeg[seg] = bySeg[seg] || { n: 0, night: 0, day: 0, none: 0 }).n++;
        if (noPunch) bySeg[seg].none++; else if (night) bySeg[seg].night++; else bySeg[seg].day++;
        lines.push(`${seg}　${empNo(tr)}　区分「${txt(tr.querySelector('td.cellKubun .item01'))}／${txt(tr.querySelector('td.cellKubun .item02'))}」 出勤「${st}」 退勤「${en}」${noPunch ? '　←打刻なし' : night ? '　←夜勤らしい' : ''}`);
      } catch (e) { lines.push(`?　${empNo(tr)}　読めませんでした：${e.message}`); }
      await new Promise((r) => setTimeout(r, 200));
    }
    document.getElementById('hba-probe-prog')?.remove();
    out.push(`今の画面の条件：${location.search}`, `全${maxPage}ページ・${all.length}人`, '');
    out.push('== 勤務区分の選択肢（番号:名前） ==', [...opts.entries()].map(([v, n]) => `${v}:${n}`).join(' | '), '');
    out.push('== 区分番号ごとの人数（日勤らしい／夜勤らしい／打刻なし） ==');
    Object.entries(bySeg).forEach(([k, v]) => out.push(`${k}（${opts.get(k) || '?'}）：${v.n}人　日勤 ${v.day}／夜勤 ${v.night}／打刻なし ${v.none}`));
    out.push('', '== 一人ずつ（区分番号・社員番号） ==', ...lines);
  });

  // 表の作り：見出しの列と、1行目のセルの幅・属性（勤怠グラフをどう細くできるかを調べる。読み取りのみ）
  mk('表の作り', async (out) => {
    const T = document.getElementById('editGraphTable');
    if (!T) { out.push('表が見つかりません'); return; }
    const cs = (el) => getComputedStyle(el);
    const w = (el) => Math.round(el.getBoundingClientRect().width);
    out.push(`画面 ${innerWidth}px　表 ${w(T)}px　table-layout:${cs(T).tableLayout}　style="${T.getAttribute('style') || ''}"`);
    let p = T.parentElement; for (let i = 0; i < 4 && p; i++, p = p.parentElement) out.push(`親${i + 1}：<${p.tagName.toLowerCase()} class="${p.className}"> 幅${w(p)}px overflow-x:${cs(p).overflowX} style="${p.getAttribute('style') || ''}"`);
    out.push('', `colgroup：${T.querySelectorAll('col').length}個 ${[...T.querySelectorAll('col')].slice(0, 40).map((c) => c.getAttribute('style') || c.getAttribute('width') || '-').join(' | ')}`);
    T.querySelectorAll('thead tr, tr:has(th)').forEach((tr, i) => { if (i > 2) return; out.push('', `== 見出し${i + 1}行目 ==`); tr.querySelectorAll('th').forEach((th) => out.push(`th「${txt(th).slice(0, 12)}」 class="${th.className}" colspan=${th.colSpan} 幅${w(th)}px css幅${cs(th).width} style="${(th.getAttribute('style') || '').slice(0, 80)}"`)); });
    const tr = [...T.querySelectorAll('tr')].find((r) => r.querySelector('td.cellName'));
    if (tr) {
      out.push('', '== 1行目のセル ==');
      tr.querySelectorAll(':scope > td').forEach((td) => {
        const c = td.firstElementChild;
        out.push(`td class="${td.className}" colspan=${td.colSpan} 幅${w(td)}px overflow:${cs(td).overflow} style="${(td.getAttribute('style') || '').slice(0, 60)}"　中：${c ? `<${c.tagName.toLowerCase()} class="${c.className}"> 幅${w(c)}px css幅${cs(c).width} position:${cs(c).position} style="${(c.getAttribute('style') || '').slice(0, 80)}"` : '-'}`);
      });
      const g = tr.querySelector('td[colspan]') || [...tr.children].find((td) => w(td) > 400);
      if (g) out.push('', '== グラフらしいセルの中身（先頭600字） ==', g.innerHTML.replace(/\s+/g, ' ').slice(0, 600));
    }
  });

  // 4) 申請待ちの人の画面（読み取りのみ）
  mk('申請待ち', async (out) => {
    const tr = rows().find((r) => /申請待ち/.test(txt(r.querySelector('td.cellBtn'))) && !r.querySelector('td.cellBtn a.btnApproval'));
    if (!tr) { out.push('この日の一覧に、申請待ちの人が見つかりませんでした。'); return; }
    const { form } = await getForm(tr);
    out.push(`社員番号 ${empNo(tr)}`, '');
    if (!form) { out.push('修正フォームが見つかりません'); return; }
    dumpForm(form, out, /status|manager|segment|approvals|_at_str/);
  });

  // 5) テスト送信：休憩2を「終わりが始まりより前」にして1回送る（HRMOSが断るはずの値）
  mk('テスト送信', async (out) => {
    const tr = pickRow('テスト送信する人の社員番号（空なら一覧の最初の人）'); if (!tr) return;
    const { form } = await getForm(tr);
    if (!form) { out.push('修正フォームが見つかりません'); return; }
    const s2 = form.querySelector('[name="work[break_2_start_at_str]"]'), e2 = form.querySelector('[name="work[break_2_end_at_str]"]');
    if (!s2 || !e2) { out.push('休憩2の欄が見つかりません'); return; }
    if (s2.value || e2.value) { out.push(`この人は休憩2に値が入っているため、テスト送信をやめました（${s2.value}〜${e2.value}）。休憩2が空の人で試してください。`); return; }
    if (!confirm(`社員番号 ${empNo(tr)} に、休憩2「13:00〜12:00」（終わりが始まりより前）を送ります。\nHRMOSが断るはずの値ですが、もし保存された場合は、修正画面で休憩2を空に戻してください。\n送りますか？`)) return;
    const fd = new FormData(form);
    fd.set('work[break_2_start_at_str]', '13:00');
    fd.set('work[break_2_end_at_str]', '12:00');
    const sub = form.querySelector('#submit_button');
    if (sub) fd.append(sub.name, sub.value);
    const res = await fetch(new URL(form.getAttribute('action'), location.origin), { method: 'POST', body: fd, credentials: 'include' });
    const html = await res.text();
    const doc = parse(html);
    out.push(`社員番号 ${empNo(tr)}`, `HTTP ${res.status}　リダイレクト ${res.redirected ? 'あり' : 'なし'}　最終URL ${res.url}`);
    out.push(`返ってきた画面に修正フォーム：${doc.getElementById('work_form') ? 'あり' : 'なし'}`, '');
    out.push('== エラーらしき場所 ==');
    doc.querySelectorAll('#error_explanation, .errorExplanation, .alert, .flash, #flash, .notice, [class*="error"], [class*="alert"], [class*="message"], .field_with_errors').forEach((e) => {
      out.push(`${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${[...e.classList].join('.')}  「${txt(e).slice(0, 200)}」`);
    });
    out.push('', '== エラーらしき文言 ==');
    [...doc.body.querySelectorAll('*')].filter((e) => !e.children.length && /(してください|できません|エラー|不正|必須|範囲|重複|超え|入力|正しく|より前|より後)/.test(e.textContent || '') && !e.closest('script,style,option,select')).slice(0, 15)
      .forEach((e) => out.push(`${e.tagName.toLowerCase()}.${[...e.classList].join('.')}  「${txt(e).slice(0, 200)}」`));
    // 保存されたかの確認
    const after = await getForm(tr);
    const a2 = after.form && after.form.querySelector('[name="work[break_2_start_at_str]"]');
    const b2 = after.form && after.form.querySelector('[name="work[break_2_end_at_str]"]');
    out.push('', `送ったあとの休憩2：「${a2 ? a2.value : '?'}〜${b2 ? b2.value : '?'}」　${a2 && a2.value ? '※保存されています。修正画面で休憩2を空に戻してください' : '保存されていません（想定どおり）'}`);
  }, true);

  function show(title, text) {
    document.getElementById('hba-probe')?.remove();
    const box = document.createElement('div');
    box.id = 'hba-probe';
    box.style.cssText = 'position:fixed;inset:40px;z-index:2147483647;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.2);display:flex;flex-direction:column;padding:12px;gap:8px';
    box.innerHTML = '<div style="display:flex;gap:8px;align-items:center"><b style="flex:1"></b><button type="button" class="cp">コピー</button><button type="button" class="x">閉じる</button></div><textarea style="flex:1;width:100%;font:12px monospace;white-space:pre" readonly></textarea>';
    box.querySelector('b').textContent = `調査結果：${title}`;
    box.querySelector('textarea').value = text;
    box.querySelector('.cp').onclick = async () => { try { await navigator.clipboard.writeText(text); box.querySelector('.cp').textContent = 'コピーしました'; } catch (e) { box.querySelector('textarea').select(); document.execCommand('copy'); } };
    box.querySelector('.x').onclick = () => box.remove();
    document.body.appendChild(box);
  }
})();
