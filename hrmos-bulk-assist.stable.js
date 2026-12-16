// HRMOS勤怠 一括アシスト 本体 v5.45.3（読み込み用スクリプトから実行される）

(function () {
  'use strict';
  // 一括承認の一覧の画面だけで動かす（鉛筆から移った修正画面など、URLの途中に bulk_approvals が付くだけの画面では何も出さない）
  if (!/\/bulk_approvals(\/|$)/.test(location.pathname) && !window.__HBA_PAGE_DATE) return;

  /* ================= 設定 ================= */
  const HBA_VER = '5.45.3'; // 本体の版（サマリの見出しに出す）
  const LS_SETTINGS = 'hba_settings_v3';
  const LS_LOG = 'hba_log_v3';
  const DEFAULTS = {
    penPopup: true,         // 鉛筆を押したら修正画面を小窓で開く
    waitAfterAction: 1500,  // 1件ごとの待ち時間(ms)
    timeoutMs: 60000,       // 1回の通信の最大待ち(ms)
    lateToleranceMin: 5,    // 予定より何分遅い打刻を「遅れ」とするか
    roundStartMin: 15,      // 出勤打刻の切り上げ単位(分)
    roundEndMin: 15,        // 退勤打刻の切り捨て単位(分)
    baseUnitMin: 30,        // 基準のない人：打刻をこの単位で切り上げて出勤時刻にする
    lateUnitMin: 15,        // 遅刻した人：打刻をこの単位で切り上げて出勤時刻にする
    learnDays: 14,          // 「過去から学習」でさかのぼる日数
    pendDays: 14,           // 「未承認の日」でさかのぼる日数
    showAll: true,
    fullSpanMin: 480,       // 出勤〜退勤がこの分数以上ならフルタイム（休憩1時間）
    shortSpanMax: 360,      // 出勤〜退勤がこの分数以下ならショートタイム（休憩なし）
    breakStart: '12:00',    // フルタイムの休憩開始（勤務時間に収まらないときは勤務の真ん中）
    nightBreakStart: '01:30', // 夜勤（日またぎ）のフルタイムの休憩開始（翌日の時刻）          // 2ページ目以降の行も今の表に付け足して全件を1画面に表示
    dryRun: !window.__HBA_DIST, // 試行モード：送信内容をログに出すだけ（配布版は最初から本番）
  };
  let S = (() => { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}')); } catch (e) { return Object.assign({}, DEFAULTS); } })();
  if (S.timeoutMs === 30000) S.timeoutMs = 60000;
  const saveSettings = () => localStorage.setItem(LS_SETTINGS, JSON.stringify(S));
  if (!S.penOn1) { S.penPopup = true; S.penOn1 = true; saveSettings(); } // 鉛筆ポップアップは初期値をオンにした（1回だけオンに）
  if (S.learnDays === 31 && !S.learn14) { S.learnDays = 14; S.learn14 = true; saveSettings(); } // 初期値を14日に戻した（31日のままの人は1回だけ14日に）
  // 学習とサマリの未承認は、同じ日数（さかのぼる日数）を使う
  S.pendDays = S.learnDays;

  /* ================= ユーティリティ ================= */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/\s+/g, '');
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const isTime = (s) => /^\d{1,2}:\d{2}$/.test(s || '');
  const toMin = (s) => { if (!isTime(s)) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const toHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const fixTime = (s) => { s = (s || '').trim().replace('：', ':'); if (/^\d{3,4}$/.test(s)) s = s.padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2'); return isTime(s) ? toHHMM(toMin(s)) : s; };
  const ceilTo = (m, u) => (u > 0 ? Math.ceil(m / u) * u : m);
  const floorTo = (m, u) => (u > 0 ? Math.floor(m / u) * u : m);
  // スクリプトのボタンは、HRMOSの一覧のフォームを送らない（ページが移るのを防ぐ）
  const fixButtons = (root) => root && root.querySelectorAll('button:not([type="button"])').forEach((b) => (b.type = 'button'));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const log = (msg) => {
    const t = new Date().toLocaleTimeString('ja-JP');
    const arr = JSON.parse(localStorage.getItem(LS_LOG) || '[]');
    arr.push(`[${t}] ${msg}`);
    const keep = arr.slice(-300);
    localStorage.setItem(LS_LOG, JSON.stringify(keep));
    const box = document.getElementById('hba-log');
    if (box) { box.textContent = keep.join('\n'); box.scrollTop = box.scrollHeight; }
  };

  // 日付はURLから。URLに日付がない（/bulk_approvals だけ＝当日）ときは、検索欄の日付から読む
  const pageDate = (location.pathname.match(/bulk_approvals\/(\d{4}-\d{2}-\d{2})/) || [])[1] || window.__HBA_PAGE_DATE || (() => {
    const v = (document.querySelector('input[name="date"]') || {}).value || '';
    const m = v.match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
  })();
  let isTodayPage = (() => {
    if (!pageDate) return false;
    const d = new Date();
    return pageDate === `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  /* ================= 表の読み取り ================= */
  const tm = (td, k) => txt(td?.querySelector(k)).replace(/^翌\s*/, '');
  /* ---- 対象外の人（雇用形態が管理監督者）---- */
  // 絞り込み欄の「雇用形態」で管理監督者を選んだ一覧を読み、その人たちの社員番号を覚えておく
  const LS_MGR = 'hba_mgr_v1';
  const MGR_SET = new Set((() => { try { return JSON.parse(localStorage.getItem(LS_MGR) || '[]'); } catch (e) { return []; } })());
  const isMgr = (no) => !!no && MGR_SET.has(no);
  let mgrTrs = [];             // 今の表にいる対象外の人の行
  const mgrFilter = () => {
    for (const sel of document.querySelectorAll('select')) {
      const o = [...sel.options].find((x) => /管理監督者/.test(x.textContent || ''));
      if (o && sel.name) return { [sel.name]: o.value };
    }
    return null;
  };
  function readRows(root = document, live = true, page = 1) {
    const table = root.getElementById('editGraphTable');
    if (!table) return [];
    const rows = [];
    if (live) mgrTrs = [];
    const headTr = [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('th') && /休憩時間/.test(tr.textContent));
    const restIdx = headTr ? [...headTr.children].findIndex((th) => norm(th.textContent).startsWith('休憩時間')) : -1;
    table.querySelectorAll('tr').forEach((tr) => {
      const dateTd = tr.querySelector('td.cellDate');
      const nameTd = tr.querySelector('td.cellName');
      if (!dateTd || !nameTd) return;
      const editA = dateTd.querySelector('a[href*="/edit/"]');
      const workId = (dateTd.querySelector('[id^="work_edit_"]')?.id || '').replace('work_edit_', '') ||
        ((editA?.getAttribute('href') || '').match(/\/edit\/(\d+)/) || [])[1] || '';
      const kub = tr.querySelector('td.cellKubun');
      const st = tr.querySelector('td.cellTime01');
      const en = tr.querySelector('td.cellTime02');
      const btnTd = tr.querySelector('td.cellBtn');
      const no = (nameTd.childNodes[0]?.textContent || '').trim();
      rows.push({
        mgr: isMgr(no),   // 管理監督者：直す・承認するのはほかの人と同じ。サマリの数には入れない
        tr: live ? tr : null, workId,
        empNo: (nameTd.childNodes[0]?.textContent || '').trim(),
        name: txt(nameTd.querySelector('a')),
        kubunActual: txt(kub?.querySelector('.item01')),
        kubunPlan: txt(kub?.querySelector('.item02')),
        // 日またぎの時刻は「翌 06:35」と出るので、「翌」を外して時刻だけにし、翌日かどうかは別に持つ
        startReg: tm(st, '.item01'), startPunch: tm(st, '.item02'),
        endReg: tm(en, '.item01'), endPunch: tm(en, '.item02'),
        endNext: /翌/.test(txt(en?.querySelector('.item01')) || txt(en?.querySelector('.item02'))),
        rest: restIdx >= 0 ? txt(tr.children[restIdx]) : '',
        memo: txt(tr.querySelector('td.cellMemo')),
        approveBtn: live ? (btnTd?.querySelector('a.btnApproval') || null) : null,
        approveHref: btnTd?.querySelector('a.btnApproval')?.getAttribute('href') || '',
        canApprove: !!btnTd?.querySelector('a.btnApproval'),
        live, page,
        approved: !!btnTd?.querySelector('a.typeCancel'),
        editUrl: editA ? new URL(editA.getAttribute('href'), location.origin).href : '',
      });
    });
    return rows.map(analyze);
  }

  /* ================= 2ページ目以降の読み込み ================= */
  let OTHER_ROWS = [];        // 2ページ目以降の行（裏で取得）
  let pagesInfo = { total: 1, loaded: false, loading: false };

  function pageCount(root = document) {
    // ページ送りのリンク（page=N）から最大ページ数を取る
    let max = 1;
    root.querySelectorAll('a[href*="page="]').forEach((a) => {
      const u = new URL(a.getAttribute('href'), location.origin);
      if (!u.pathname.includes('bulk_approvals')) return;
      const n = parseInt(u.searchParams.get('page'), 10);
      if (n > max && n < 100) max = n;
    });
    return max;
  }
  const curPage = () => parseInt(new URL(location.href).searchParams.get('page') || '1', 10);

  async function loadOtherPages() {
    if (pagesInfo.loading) return;
    pagesInfo.loading = true;
    const total = pageCount();
    pagesInfo.total = total;
    OTHER_ROWS = [];
    const fetchedTrs = [];   // 全ページの行（ページ順）
    let failed = false;
    for (let p = 1; p <= total; p++) {
      setStatus(`${p} / ${total} ページ目を読み込み中…`);
      try {
        const u = new URL(location.href);
        u.searchParams.set('page', String(p));
        const res = await fetch(u.toString(), { credentials: 'include' });
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        const rows = readRows(doc, false, p);
        OTHER_ROWS.push(...rows);
        doc.querySelectorAll('#editGraphTable tr').forEach((tr) => { if (tr.querySelector('td.cellName')) fetchedTrs.push({ tr, p }); });
      } catch (e) { failed = true; log(`${p}ページ目の読み込みに失敗：${e.message}`); }
      await sleep(300);
    }
    // 全件を1画面に：取得した行を今の表に並べ直す（HRMOSの承認ボタン・鉛筆もそのまま使える）
    if (S.showAll && total > 1 && !failed) mergeIntoTable(fetchedTrs);
    pagesInfo.loading = false;
    pagesInfo.loaded = true;
    setStatus(total > 1 ? `全${total}ページ読み込み済み` : '');
    if (total > 1) log(`全${total}ページを読み込みました（合計 ${OTHER_ROWS.length} 名${S.showAll && !failed ? '、1画面に表示' : ''}）`);
  }
  let merging = false;
  function mergeIntoTable(fetchedTrs) {
    const table = document.getElementById('editGraphTable');
    const first = table && [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('td.cellName'));
    if (!first) return;
    const body = first.parentNode;
    const idOf = (tr) => (tr.querySelector('[id^="work_edit_"]')?.id || '').replace('work_edit_', '');
    const live = {};
    table.querySelectorAll('tr').forEach((tr) => { const id = tr.querySelector('td.cellName') && idOf(tr); if (id) live[id] = tr; });
    merging = true;
    table.querySelectorAll('tr.hba-pagesep').forEach((x) => x.remove());
    const cols = first.children.length;
    let lastPage = 0;
    fetchedTrs.forEach(({ tr, p }) => {
      if (p !== lastPage) {
        lastPage = p;
        if (p > 1) {
          const sep = document.createElement('tr');
          sep.className = 'hba-pagesep';
          sep.innerHTML = `<td colspan="${cols}" style="background:#f3f4f6;color:#475569;font-size:13px;padding:6px 10px;text-align:left">${p}ページ目</td>`;
          body.appendChild(sep);
        }
      }
      const id = idOf(tr);
      const node = (id && live[id]) || document.importNode(tr, true);
      node.classList.add('hba-merged');
      body.appendChild(node); // ページ順に並べ直す
    });
    // 2ページ目以降の行も「今の表の行」として扱う
    OTHER_ROWS = [];
    setTimeout(() => { merging = false; }, 1000);
  }
  let statusText = '';
  const setStatus = (t) => {
    statusText = t;
    const el = document.getElementById('hba-pages'); if (el) el.textContent = t;
    const bs = document.getElementById('hba-barstat'); if (bs) bs.textContent = t;
  };
  let learning = false;
  async function runLearn() {
    if (learning) return;
    learning = true;
    try { renderBar(); await learnPast(); }
    catch (e) { log(`学習に失敗：${e.message}`); }
    finally { learning = false; setStatus(''); render(); }
  }
  const allRows = () => {
    const seen = new Set();
    const rows = [...readRows(document, true, curPage()), ...OTHER_ROWS].filter((r) => (seen.has(r.workId) ? false : seen.add(r.workId)));
    if (pageDate) learnFrom(rows, pageDate);
    return enrich(rows);
  };
  // 手順①〜⑤の判定（ほかの日の行にも使う）
  const enrich = (rows) => {
    rows.forEach((r) => {
      const pr = r.tab === 'done' ? null : proposeStart(r);
      r.startProp = pr;
      // 基準のない人で、すでに打刻と違う時刻が入っている（誰かが合わせ済み）場合は触らない
      const untouched = !r.startReg || r.startReg === r.startPunch;
      r.needStart = !!(pr && pr.time !== r.startReg && /出勤/.test(r.kubunActual) && (untouched || !pr.guess));
      // 出勤時刻を合わせる必要がある人は「すぐ承認できる」に入れない（①で合わせてから承認）
      if (r.needStart && r.tab === 'ok') r.tab = 'startfirst';
      // 予定は出勤なのに打刻が1つもない人 → ②休みの区分変更へ
      r.noShow = !r.approved && /出勤/.test(r.kubunActual) &&
        !r.startReg && !r.startPunch && !r.endReg && !r.endPunch;
      // 当日：まだ来ていない人を休みにしない。いつもの出勤時刻より前なら「出勤前」
      r.notYet = null; r.offUnsure = false;
      if (r.noShow && isTodayPage) {
        const b = baseOf(r.empNo);
        const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
        if (b && isTime(b.time)) { if (nm < toMin(b.time) + 30) { r.notYet = b.time; r.noShow = false; } }
        else r.offUnsure = true; // いつもの時刻が分からない人は、①にはするがチェックは付けない
      }
      if (r.noShow) r.tab = 'off';
      computeSteps(r);
      if (r.tab === 'ok' && !r.ready) r.tab = 'startfirst';
    });
    return rows;
  };

  /* ================= 出勤時刻の基準（人ごとの始業時刻）================= */
  // 承認済みの行で「打刻より後ろの時刻に合わせてある」ものを、その人の始業時刻として日付ごとに記録する
  const LS_BASE = 'hba_base_v1';
  let BASE = (() => { try { return JSON.parse(localStorage.getItem(LS_BASE) || '{}'); } catch (e) { return {}; } })();
  const saveBase = () => localStorage.setItem(LS_BASE, JSON.stringify(BASE));

  function learnFrom(rows, date) {
    let n = 0;
    rows.forEach((r) => {
      if (!r.approved || !r.empNo || !/出勤/.test(r.kubunActual)) return;
      if (!isTime(r.startReg) || !isTime(r.startPunch)) return;
      if (toMin(r.startReg) <= toMin(r.startPunch)) return; // 遅刻や打刻そのままは基準にしない
      const b = (BASE[r.empNo] = BASE[r.empNo] || { days: {} });
      if (b.days[date] !== r.startReg) { b.days[date] = r.startReg; n++; }
      // 古い記録は30件まで
      const ks = Object.keys(b.days).sort();
      ks.slice(0, Math.max(0, ks.length - 30)).forEach((k) => delete b.days[k]);
    });
    if (n) saveBase();
    return n;
  }

  // その人の基準時刻（手動登録 → 記録の中で一番多い時刻）
  function baseOf(empNo) {
    const b = BASE[empNo];
    if (!b) return null;
    if (b.manual) return { time: b.manual, why: '登録した基準' };
    const cnt = {};
    Object.values(b.days).forEach((t) => (cnt[t] = (cnt[t] || 0) + 1));
    const best = Object.entries(cnt).sort((a, b2) => b2[1] - a[1])[0];
    return best ? { time: best[0], why: `いつもの始業（${best[1]}日分）` } : null;
  }

  // 出勤時刻の提案
  function proposeStart(r) {
    if (!isTime(r.startPunch)) return null;
    const p = toMin(r.startPunch);
    const b = baseOf(r.empNo);
    if (b) {
      if (p <= toMin(b.time)) return { time: b.time, why: b.why };
      return { time: toHHMM(ceilTo(p, S.lateUnitMin)), why: `始業${b.time}より遅い打刻（${S.lateUnitMin}分切り上げ）`, late: true };
    }
    return { time: toHHMM(ceilTo(p, S.baseUnitMin)), why: `基準なし（${S.baseUnitMin}分切り上げ）`, guess: true };
  }

  // 過去の日をさかのぼって学習
  // 学習済みの日（事業所ごと）。直近2日は承認作業の途中かもしれないので記録しない
  const LS_LEARNED = 'hba_learned_' + (new URL(location.href).searchParams.get('lodgment') || 'all');
  const learnedDays = new Set((() => { try { return JSON.parse(localStorage.getItem(LS_LEARNED) || '[]'); } catch (e) { return []; } })());
  const saveLearned = () => localStorage.setItem(LS_LEARNED, JSON.stringify([...learnedDays].sort().slice(-60)));

  // 裏で別の条件（表示件数・拠点・申請状況）で読むと、HRMOSがその条件を覚えてしまう。終わったら開いているページの条件で読み直して戻す
  const ORIG_URL = location.href;
  const ORIG_PER = (() => {
    const u = new URL(ORIG_URL);
    if (u.searchParams.get('per')) return u.searchParams.get('per');
    const hasNext = !!document.querySelector('a[href*="page=2"]');
    const n = document.querySelectorAll('#editGraphTable tbody tr').length;
    return hasNext && n >= 20 ? String(n) : '50';
  })();
  async function restoreCond() {
    try {
      const u = new URL(ORIG_URL);
      if (!u.searchParams.get('per')) u.searchParams.set('per', ORIG_PER);
      await fetch(u.toString(), { credentials: 'include' });
    } catch (e) { /* 戻せなくても続ける */ }
  }
  async function learnPast() {
    if (!pageDate) return;
    let total = 0, read = 0, skipped = 0;
    const d0 = new Date(pageDate + 'T00:00:00');
    for (let i = 1; i <= S.learnDays; i++) {
      const d = new Date(d0); d.setDate(d.getDate() - i);
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (learnedDays.has(ds)) { skipped++; continue; }
      try {
        setStatus(`学習中 ${ds.slice(5).replace('-', '/')}（${i}/${S.learnDays}日）`);
        // 学習に使うのは承認済みの人だけなので、承認済みに絞って1ページ500人で読む
        total += learnFrom(await fetchDayRows(ds, { works_status: '3' }), ds);
        read++;
        if (i > 2) { learnedDays.add(ds); saveLearned(); }
      } catch (e) { log(`${ds} の読み込みに失敗：${e.message}`); }
      await sleep(300);
    }
    setStatus('');
    if (read) await restoreCond();
    log(`学習：${read}日分を読み込み、${skipped}日分は学習済みのため省略（記録 ${total} 件、基準がある人 ${Object.keys(BASE).length} 名）`);
  }


  /* ================= 未承認の日 ================= */
  // 過去の日をさかのぼり、承認されていない人が残っている日を数える（事業所ごとに保存）
  const LS_PEND = 'hba_pend_' + (new URL(location.href).searchParams.get('lodgment') || 'all');
  let PEND = (() => { try { return JSON.parse(localStorage.getItem(LS_PEND) || '{}'); } catch (e) { return {}; } })();
  const savePend = () => localStorage.setItem(LS_PEND, JSON.stringify(PEND));
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayUrl = (ds, page) => {
    const u = new URL(location.href);
    if (/bulk_approvals\/\d{4}-\d{2}-\d{2}/.test(u.pathname)) u.pathname = u.pathname.replace(/bulk_approvals\/\d{4}-\d{2}-\d{2}/, 'bulk_approvals/' + ds);
    else u.searchParams.set('hba_d', ds);
    u.searchParams.delete('page');
    if (page) u.searchParams.set('page', String(page));
    return u.toString();
  };
  // 一覧を条件付きで読む。失敗したら少し待って2回までやり直す
  // HRMOSは一覧の検索条件（表示件数・拠点・申請状況など）を覚えるため、裏で条件を変えて読んだあとは元の条件で読み直して戻す
  const ORIG_LIST_URL = (() => {
    const u = new URL(location.href);
    const fm = document.querySelector('select[name="lodgment"]')?.form;
    if (fm) [...fm.elements].forEach((el) => {
      if (!el.name || /^(utf8|authenticity_token|commit)$/.test(el.name) || el.type === 'submit' || el.type === 'button') return;
      if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) return;
      u.searchParams.set(el.name, el.value);
    });
    let per = u.searchParams.get('per') || document.querySelector('select[name="per"]')?.value || '';
    if (!per || per === '1' || per === '500') per = '50';
    u.searchParams.set('per', per);
    u.searchParams.delete('page');
    return u.toString();
  })();
  let restoreTimer = null;
  const scheduleRestore = () => {
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => { fetch(ORIG_LIST_URL, { credentials: 'include' }).catch(() => {}); }, 1500);
  };
  async function fetchDoc(url) {
    if (/bulk_approvals/.test(url)) scheduleRestore();
    for (let k = 0; ; k++) {
      try {
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return new DOMParser().parseFromString(await res.text(), 'text/html');
      } catch (e) { if (k >= 2) throw e; await sleep(1500 * (k + 1)); }
    }
  }
  const dayQuery = (ds, params, page) => { const u = new URL(dayUrl(ds, page)); Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v)); return u.toString(); };
  const maxPageOf = (doc) => {
    let m = 1;
    doc.querySelectorAll('a[href*="page="]').forEach((a) => { const n = parseInt(new URL(a.getAttribute('href'), location.origin).searchParams.get('page'), 10); if (n > m && n < 100000) m = n; });
    return m;
  };
  // その日の一覧を、1ページ500人で、申請状況などの条件を付けて全部読む
  async function fetchDayRows(ds, params) {
    const q = Object.assign({ per: '500' }, params);
    const doc = await fetchDoc(dayQuery(ds, q));
    let rows = readDay(doc, ds);
    const pc = maxPageOf(doc);
    for (let p = 2; p <= pc; p++) { await sleep(300); rows = rows.concat(readDay(await fetchDoc(dayQuery(ds, q, p)), ds)); }
    return rows;
  }
  // その日の全員の人数：1ページ1人で読み、ページ数を人数として使う（軽い）
  async function countDayTotal(ds, extra) {
    const doc = await fetchDoc(dayQuery(ds, Object.assign({ per: '1', works_status: '' }, extra || {})));
    return doc.querySelector('#editGraphTable td.cellName') ? maxPageOf(doc) : 0;
  }
  // 管理監督者の社員番号を読み直す（今開いている日の一覧から）。増えたら true
  async function refreshMgr() {
    const mf = mgrFilter();
    if (!mf || !pageDate) return false;
    const q = Object.assign({ per: '500', works_status: '' }, mf);
    const before = MGR_SET.size;
    const take = (doc) => doc.querySelectorAll('#editGraphTable td.cellName').forEach((td) => { const no = (td.childNodes[0]?.textContent || '').trim(); if (no) MGR_SET.add(no); });
    const doc = await fetchDoc(dayQuery(pageDate, q));
    take(doc);
    const pc = maxPageOf(doc);
    for (let p = 2; p <= pc; p++) { await sleep(300); take(await fetchDoc(dayQuery(pageDate, q, p))); }
    await restoreCond();
    if (MGR_SET.size !== before) { localStorage.setItem(LS_MGR, JSON.stringify([...MGR_SET])); return true; }
    return false;
  }
  // 日ごとの数：帯と同じ①〜⑤・承認済と、未承認（承認していない人）
  /* ---- 全拠点のとき、拠点ごとに数える ---- */
  // 拠点の選択欄（URLの lodgment）。空＝全拠点
  const isAllLoc = () => { const u = new URL(location.href); return u.searchParams.has('lodgment') ? !u.searchParams.get('lodgment') : !!document.querySelector('select[name="lodgment"]') && !document.querySelector('select[name="lodgment"]').value; };
  const LS_LOC = 'hba_locmap_v1';
  let LOCS = (() => { try { return JSON.parse(localStorage.getItem(LS_LOC) || 'null'); } catch (e) { return null; } })() || { map: {}, names: {}, at: '' };
  // 拠点ごとに、今開いている日の一覧を読み、社員番号→拠点を覚える
  async function buildLocMap() {
    const sel = document.querySelector('select[name="lodgment"]');
    if (!sel || !pageDate) throw new Error('拠点の選択欄が見つかりません');
    const opts = [...sel.options].filter((o) => o.value);
    const map = Object.assign({}, LOCS.map), names = {};
    for (let i = 0; i < opts.length; i++) {
      const o = opts[i];
      names[o.value] = (o.textContent || '').trim();
      setStatus(`拠点を確認中 ${names[o.value]}（${i + 1}/${opts.length}）`);
      const q = { per: '500', works_status: '', lodgment: o.value };
      const take = (doc) => doc.querySelectorAll('#editGraphTable td.cellName').forEach((td) => { const no = (td.childNodes[0]?.textContent || '').trim(); if (no) map[no] = o.value; });
      const doc = await fetchDoc(dayQuery(pageDate, q)); take(doc);
      const pc = maxPageOf(doc);
      for (let p = 2; p <= pc; p++) { await sleep(300); take(await fetchDoc(dayQuery(pageDate, q, p))); }
      await sleep(300);
    }
    await restoreCond();
    LOCS = { map, names, at: ymd(new Date()) };
    localStorage.setItem(LS_LOC, JSON.stringify(LOCS));
    setStatus('');
  }
  const countRows = (rows0, live = false) => {
    const rows = rows0.filter((r) => !r.mgr);
    const nd = (r) => !live || rowState[r.workId] !== 'done';
    const ap = (r) => r.approved || (live && approvedNow.has(r.workId));
    // 人数と一緒に、対象者の名前も残す（サマリで数字にカーソルを合わせると出す）
    const F = {
      off: (r) => r.noShow && nd(r),
      start: (r) => r.needStart && nd(r),
      brk: (r) => r.brk && nd(r),
      end: (r) => r.endFix && nd(r),
      ok: (r) => r.ready && nd(r),
      done: ap,
      n: (r) => !ap(r),
    };
    const c = {}, nm = {};
    Object.entries(F).forEach(([k, f]) => { const g = rows.filter(f); c[k] = g.length; nm[k] = g.map((r) => r.name).filter(Boolean); });
    c.wait = rows.filter((r) => !ap(r) && !r.canApprove).length;
    c.nm = nm;
    // 全拠点のときは拠点ごとの数も残す（拠点が分からない人は「?」）
    if (isAllLoc() && Object.keys(LOCS.map).length) {
      c.loc = {};
      rows.forEach((r) => {
        const l = LOCS.map[r.empNo] || '?';
        const o = (c.loc[l] = c.loc[l] || { off: 0, start: 0, brk: 0, end: 0, n: 0, nm: [], pp: [] });
        ['off', 'start', 'brk', 'end', 'n'].forEach((k) => { if (F[k](r)) o[k]++; });
        if (F.n(r) && r.name) o.nm.push(r.name);
        // 人ごと：直す所を①〜④の印で、直す所がなく承認だけ残っている人は⑤
        if (F.n(r) || F.off(r) || F.start(r) || F.brk(r) || F.end(r)) {
          // 理由の番号（①〜④）に、まだ承認されていなければ⑤も付ける（休みで未承認なら①⑤）
          let m = (F.off(r) ? '①' : '') + (F.start(r) ? '②' : '') + (F.brk(r) ? '③' : '') + (F.end(r) ? '④' : '');
          if (F.n(r) || !m) m += '⑤';
          (o.pp = o.pp || []).push({ no: r.empNo, name: r.name, m, st: r.canApprove ? '申請中' : '申請待ち' });
        }
      });
    }
    return c;
  };
  // ほかの日の表を読むときは、その日が当日かどうかで判定を切り替える
  const readDay = (doc, ds) => {
    const keep = isTodayPage;
    isTodayPage = ds === ymd(new Date());
    try { return enrich(readRows(doc, false)); } finally { isTodayPage = keep; }
  };
  let pendScanning = false;
  // 読み込む日を決める。full でなければ、未承認が0件で確定している日（昨日より前）は読み直さない
  const pendTargets = (full) => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const y = new Date(today); y.setDate(y.getDate() - 1);
    const yds = ymd(y);
    const all = [];
    for (let i = 0; i <= S.pendDays; i++) { const d = new Date(today); d.setDate(d.getDate() - i); all.push(ymd(d)); }
    const need = all.filter((ds) => {
      if (full || ds === pageDate) return true;
      const c = PEND.days && PEND.days[ds];
      return !c || c.done === undefined || c.n > 0 || ds >= yds;
    });
    return { all, need };
  };
  let pendStatus = '';
  async function scanPend(full = false) {
    if (pendScanning || !pageDate) return;
    pendScanning = true; drawDays();
    const { all, need } = pendTargets(full);
    try {
      for (let i = 0; i < need.length; i++) {
        if (!pendScanning) break;
        const ds = need[i];
        pendStatus = `サマリを読み直し中 ${ds.slice(5).replace('-', '/')}（${i + 1}/${need.length}日）`;
        setStatus(pendStatus); drawDays();
        let c;
        if (ds === pageDate && rowsComplete()) c = countRows(ROWS, true);
        else {
          // 承認されていない人（未申請・申請中）だけを読む。承認済は人数だけ数える
          // 1ページ1人で数える読み方を先に済ませる（途中で止まっても、HRMOSに「1ページ1人」が残らないように）
          const total = await countDayTotal(ds); await sleep(300);
          // 対象外の人（管理監督者）は承認済の数にも入れない
          const mf = mgrFilter();
          const mgrN = mf ? await countDayTotal(ds, mf) : 0; if (mf) await sleep(300);
          const r1 = await fetchDayRows(ds, { works_status: '1' }); await sleep(300);
          const r2 = await fetchDayRows(ds, { works_status: '2' }); await sleep(300);
          c = countRows(r1.concat(r2));
          c.done = Math.max(0, total - mgrN - c.n); c.nm.done = [];
        }
        PEND = { at: Date.now(), days: Object.assign({}, PEND.days, { [ds]: c }) }; savePend(); drawDays();
      }
      // 範囲外になった古い日は消す
      const keep = new Set(all);
      Object.keys(PEND.days || {}).forEach((k) => { if (!keep.has(k)) delete PEND.days[k]; });
      PEND.at = Date.now(); savePend();
    } catch (e) { log(`未承認の日の確認に失敗：${e.message}`); }
    finally { pendScanning = false; pendStatus = ''; setStatus(''); drawDays(); renderBar(); restoreCond(); }
  }
  // 今開いている日は表の内容で数え直す
  // 開いている日の全ページを読み終えたか（途中なら、表から数えると少なく出る）
  const rowsComplete = () => pagesInfo.loaded || pageCount() <= 1;
  function syncPendToday() {
    if (!pageDate || !PEND.days || !(pageDate in PEND.days) || !rowsComplete()) return;
    PEND.days[pageDate] = countRows(ROWS, true); savePend();
  }
  const pendDayCount = () => Object.values(PEND.days || {}).filter((c) => c.n > 0).length;
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  let pendAsk = false; // 読み込み前の確認を出しているか
  // 過去の処理漏れはサマリに出す。開いていれば描き直す
  function drawDays() { if (panel.classList.contains('open')) renderPanel(); }


  /* ================= 手順③休憩・④退勤・⑤承認の判定 ================= */
  const dur = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  function breakTimes(s, en) {
    const bs = toMin(S.breakStart);
    if (bs !== null && bs >= s + 60 && bs + 60 <= en - 30) return [toHHMM(bs), toHHMM(bs + 60)];
    const mid = ceilTo(s + Math.floor((en - s - 60) / 2), 30);
    return [toHHMM(mid), toHHMM(mid + 60)];
  }
  function computeSteps(r) {
    const isWork = /出勤/.test(r.kubunActual);
    const active = !r.approved && isWork && !r.noShow;
    // ④退勤：打刻のまま。打刻が漏れた人だけ入力
    r.endFix = null;
    if (active && !r.endReg) {
      if (isTime(r.endPunch)) r.endFix = { value: r.endPunch, why: '打刻のまま', auto: true };
      else if ((r.startReg || r.startPunch) && !isTodayPage) r.endFix = { value: '', why: '退勤打刻なし：時刻を入力', auto: false };
    }
    // ③休憩：フルタイム1時間／ショート休憩なし／それ以外は要確認
    r.brk = null;
    const sT = r.needStart && r.startProp ? r.startProp.time : r.startReg;
    const eT = r.endReg || r.endPunch || (edits[r.workId] && edits[r.workId].end) || '';
    if (active && isTime(sT) && isTime(eT)) {
      const s = toMin(sT), en = toMin(eT);
      const rest = isTime(r.rest) ? toMin(r.rest) : 0;
      if (en <= s || r.endNext) {
        // 夜勤（日またぎ）：フルタイムは翌日の決まった時刻から1時間、ショートは休憩なし、それ以外は要確認
        const e2 = en + 1440, span = e2 - s;
        const nb = toMin(S.nightBreakStart);
        const nbAbs = nb === null ? null : (nb < s ? nb + 1440 : nb); // 出勤より前の時刻なら翌日として扱う
        const exp = span >= S.fullSpanMin ? 60 : span <= S.shortSpanMax ? 0 : null;
        const fits = nbAbs !== null && nbAbs >= s + 60 && nbAbs + 60 <= e2 - 30;
        if (exp === null || (exp && !fits)) r.brk = { check: true, why: `日またぎ・勤務${dur(span)}・休憩${dur(rest)}：要確認` };
        else if (rest !== exp) r.brk = { need: true, exp, night: exp ? nbAbs >= 1440 : false, times: exp ? [toHHMM(nbAbs % 1440), toHHMM((nbAbs + 60) % 1440)] : null, why: exp ? `夜勤フルタイム（勤務${dur(span)}）：休憩1時間` : `夜勤ショート（勤務${dur(span)}）：休憩なし` };
      } else {
        const span = en - s;
        const exp = span >= S.fullSpanMin ? 60 : span <= S.shortSpanMax ? 0 : null;
        if (exp === null) r.brk = { check: true, why: `勤務${dur(span)}・休憩${dur(rest)}：要確認`, times: breakTimes(s, en) };
        else if (rest !== exp) r.brk = { need: true, exp, times: exp ? breakTimes(s, en) : null, why: exp ? `フルタイム（勤務${dur(span)}）：休憩1時間` : `ショート（勤務${dur(span)}）：休憩なし` };
      }
    }
    const ag = again[r.workId] || {};
    if (ag.brk && !r.brk && isTime(sT) && isTime(eT) && toMin(eT) > toMin(sT)) {
      const s0 = toMin(sT), e0 = toMin(eT), span = e0 - s0;
      r.brk = { need: true, exp: span >= S.fullSpanMin ? 60 : 0, times: breakTimes(s0, e0), why: '修正' };
    }
    const be = edits[r.workId] && edits[r.workId].brk;
    if (r.brk && r.brk.check && be === 'keep') r.brk = null; // 「そのまま」で確認済み
    const fixed = itemDone[r.workId] && itemDone[r.workId].fix; // 修正画面で登録済み
    if (fixed && r.brk && r.brk.check) r.brk = null;
    // ⑤承認できるか
    r.otherIssues = fixed ? [] : r.issues.filter((i) => !/退勤の打刻|時刻が未登録|遅れて打刻/.test(i) && !(r.noShow && /出勤の打刻がない/.test(i)));
    r.ready = !r.approved && !r.noShow && !r.needStart && !r.brk && !r.endFix && !r.otherIssues.length && !r.working && r.canApprove;
  }
  const brkVal = (r) => (edits[r.workId] && edits[r.workId].brk) || (r.brk && r.brk.need ? (r.brk.exp ? 'full' : 'none') : r.brk && r.brk.check ? 'none' : '');
  const endVal = (r) => (edits[r.workId] && edits[r.workId].end) || (r.endFix && r.endFix.value) || '';
  // その行で保存する内容（step を指定するとその手順の分だけ）
  function pendingEdit(r, step) {
    const e = {};
    const ag = again[r.workId] || {};
    if ((!step || step === 'off') && (r.noShow || ag.off)) e.kubun = offVal(r);
    if (r.noShow || ag.off) return e;
    if ((!step || step === 'start') && (r.needStart || ag.start) && isTime(startVal(r))) e.start = startVal(r);
    if (!step || step === 'brk') {
      const v = brkVal(r);
      if (r.brk && (v === 'full' || v === 'none')) { e.brk = v; if (v === 'full') { [e.brkStart, e.brkEnd] = r.brk.times || breakTimes(toMin(r.startReg), toMin(endVal(r))); e.brkNext = !!r.brk.night; } }
    }
    if ((!step || step === 'end') && (r.endFix || ag.end) && isTime(endVal(r))) e.end = endVal(r);
    return e;
  }
  const hasPending = (e) => !!(e.kubun || e.start || e.brk || e.end);
  // 処理した内容の短い表示（例：公休／出勤 08:00／休憩1時間）
  const summarize = (e) => [
    e && e.kubun,
    e && e.start && `出勤 ${e.start}`,
    e && e.brk === 'full' && '休憩1時間',
    e && e.brk === 'none' && '休憩なし',
    e && e.end && `退勤 ${e.end}`,
  ].filter(Boolean).join(' ');
  // 出勤時刻の変更が残っている行：まだ退勤していなければ登録だけ（事前の変更）、退勤済みなら登録して承認
  const finished = (r) => !!(r.endReg || r.endPunch) && !r.working;
  const startOnlyReg = (r) => !!pendingEdit(r).start && !finished(r);
  function stepJob(r, step, approve) {
    const e = pendingEdit(r, step);
    if (!hasPending(e) && !approve) return null;
    if (!r.editUrl) { log(`対象外：${r.empNo} ${r.name}（修正リンクなし）`); return null; }
    return { r, edit: true, approve, e, run: () => submitEdit(r, e, approve) };
  }

  /* ================= 判定（どのタブに入るか・何が問題か） ================= */
  function analyze(r) {
    const issues = [];
    const isWork = /出勤/.test(r.kubunActual);
    const isHoliday = /休/.test(r.kubunActual);
    const hasStart = !!(r.startReg || r.startPunch);
    const hasEnd = !!(r.endReg || r.endPunch);
    // 上段＝勤務区分（シフト）、下段＝所定勤務区分（カレンダー）。シフト勤務では違っていて当然なので問題にしない

    if (isHoliday && (hasStart || hasEnd)) issues.push(`${r.kubunActual}なのに打刻がある`);
    if (isWork && !hasStart) issues.push('出勤の打刻がない');
    if (isWork && hasStart && !hasEnd && !isTodayPage) issues.push('退勤の打刻がない');
    if (isWork && isTime(r.startReg) && isTime(r.startPunch)) {
      const d = toMin(r.startPunch) - toMin(r.startReg);
      if (d >= S.lateToleranceMin) issues.push(`出勤時刻より${d}分遅れて打刻`);
    }
    if (isWork && !r.startReg && r.startPunch) issues.push('出勤の打刻はあるが時刻が未登録');
    if (isWork && !r.endReg && r.endPunch) issues.push('退勤の打刻はあるが時刻が未登録');

    r.issues = issues;
    r.working = isTodayPage && isWork && hasStart && !hasEnd;
    if (r.approved || (!r.live && rowState[r.workId] === 'done' && r.canApprove)) r.tab = 'done';
    else if (issues.length) r.tab = 'fix';
    else if (r.canApprove) r.tab = 'ok';
    else r.tab = 'wait';

    // 直し方の提案（要対応のみ）
    r.suggest = {};
    if (r.tab === 'fix') {
      if (isHoliday && hasStart) r.suggest.kubun = '出勤';
      const willWork = isWork || r.suggest.kubun === '出勤';
      if (willWork && !r.startReg && isTime(r.startPunch)) r.suggest.start = toHHMM(ceilTo(toMin(r.startPunch), S.roundStartMin));
      if (willWork && !r.endReg && isTime(r.endPunch)) r.suggest.end = toHHMM(floorTo(toMin(r.endPunch), S.roundEndMin));
    }
    return r;
  }

  /* ================= 画面 ================= */
  const style = document.createElement('style');
  style.textContent = `
  #hba-toggle{position:fixed;right:12px;bottom:12px;z-index:99999;background:#2f6fde;color:#fff;border:none;border-radius:6px;padding:8px 14px;font-size:13px;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.2)}
  #hba-panel{position:fixed;top:60px;right:12px;bottom:12px;width:660px;max-width:calc(100vw - 24px);z-index:99998;background:#fff;border:1px solid #d0d5dd;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.18);display:none;flex-direction:column;font-size:13px;color:#222}
  #hba-panel.open{display:flex}
  #hba-panel .hd{padding:8px 14px;border-bottom:1px solid #e5e7eb;display:flex;gap:8px;align-items:center}
  #hba-panel .hd b{font-size:15px}
  #hba-panel .sub{color:#888;font-size:12px}
  #hba-panel .mode{padding:2px 8px;border-radius:4px;background:#fef3c7;color:#92400e;font-size:12px;cursor:pointer}
  #hba-panel .mode.live{background:#fee2e2;color:#991b1b}
  #hba-panel button{border:1px solid #cbd5e1;background:#fff;border-radius:4px;padding:5px 12px;cursor:pointer;font-size:13px}
  #hba-panel button.p{background:#2f6fde;color:#fff;border-color:#2f6fde}
  #hba-panel button.s{padding:2px 8px;font-size:12px}
  #hba-panel button:disabled{opacity:.5;cursor:default}
  #hba-tabs{display:flex;border-bottom:1px solid #e5e7eb}
  #hba-tabs div{flex:1;padding:10px 8px;text-align:center;cursor:pointer;border-right:1px solid #f0f0f0;background:#fafafa}
  #hba-tabs div:last-child{border-right:none}
  #hba-tabs div.on{background:#fff;font-weight:bold}
  #hba-tabs div.on.s-off{color:#5b3fa6}#hba-tabs div.on.s-start{color:#1d4ed8}#hba-tabs div.on.s-brk{color:#0f766e}
  #hba-tabs div.on.s-end{color:#b45309}#hba-tabs div.on.s-ok{color:#067647}#hba-tabs div.on.s-done{color:#3f5f56}#hba-tabs div.on.s-wait{color:#555}
  #hba-tabs .n{display:block;font-size:20px;margin-top:2px}
  #hba-guide{padding:8px 14px;background:#f8fafc;border-bottom:1px solid #e5e7eb;font-size:12px;color:#475569}
  #hba-body{flex:1;overflow:auto}
  #hba-body .sm-top{display:flex;align-items:center;gap:12px;padding:14px 16px;border-bottom:1px solid #e5e7eb}
  #hba-body .sm-left{display:flex;align-items:baseline;gap:6px;color:#555;font-size:14px}
  #hba-body .sm-left b{font-size:30px;line-height:1;color:#222}
  #hba-body .sm-left.ng b{color:#dc2626}
  #hba-body .sm-left.ok b{color:#16a34a}
  #hba-body .sm-at{margin-left:auto;color:#888;font-size:12px}
  #hba-body .sm-at.busy{color:#b45309;font-weight:500}
  #hba-body .sm-seg{display:inline-flex;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden}
  #hba-body .sm-seg button{height:28px;padding:0 12px;border:0;background:#fff;color:#334155;font-size:12px;cursor:pointer;white-space:nowrap}
  #hba-body .sm-seg button+button{border-left:1px solid #cbd5e1}
  #hba-body .sm-seg button.on{background:#e8f0fe;color:#1d4ed8;font-weight:500}
  #hba-body .sm-pdf{height:28px;padding:0 12px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;cursor:pointer;white-space:nowrap}
  #hba-panel.wide{left:12px;right:12px;width:auto;max-width:none}
  #hba-body .lm-wrap{padding:6px 16px 16px;overflow-x:auto}
  #hba-body table.lm{width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:13px}
  #hba-body .lm th,#hba-body .lm td{height:36px;padding:0 4px;border-bottom:1px solid #eef0f3;text-align:center;font-weight:400}
  #hba-body .lm thead th{height:44px;background:#fafbfc;color:#64748b;font-size:12px;font-weight:500;border-bottom:1px solid #d9dde3;position:sticky;top:0;z-index:1}
  #hba-body .lm .lm-ln{width:200px;text-align:left;padding-left:10px;font-weight:500;color:#1f2937;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #hba-body .lm .lm-tc{width:72px}
  #hba-body .lm tr.lm-loc th{cursor:pointer}
  #hba-body .lm .lm-cv{display:inline-block;width:16px;color:#64748b}
  #hba-body .lm .lm-dh{display:flex;flex-direction:column;align-items:center;line-height:1.3}
  #hba-body .lm .lm-dh .w{font-size:11px;color:#64748b}
  #hba-body .lm .lm-td{background:#f3f6fb}
  #hba-body .lm .lm-hot{border:0;font:inherit;cursor:pointer;display:inline-flex;min-width:24px;height:22px;padding:0 6px;box-sizing:border-box;align-items:center;justify-content:center;border-radius:11px;background:#c62828;color:#fff;font-weight:700;text-decoration:none}
  #hba-body .lm .lm-hot:hover{background:#a61b1b}
  #hba-body .lm .z{color:#a6aeb8}
  #hba-body .lm .lm-n{color:#475569;font-weight:500}
  #hba-body .lm .lm-tot{color:#b42318;font-weight:700}
  #hba-body .lm tr.op th,#hba-body .lm tr.op td{background:#fff7f7}
  #hba-body .lm tr.op td.lm-td{background:#f3f6fb}
  #hba-body .lm tr.lm-p th,#hba-body .lm tr.lm-p td{height:30px;background:#fcfcfd;font-size:12px}
  #hba-body .lm tr.lm-p td.lm-td{background:#f3f6fb}
  #hba-body .lm .lm-pn{text-align:left;padding-left:36px;font-weight:400;color:#374151;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #hba-body .lm .lm-pn .no{margin-left:8px;color:#64748b;font-size:11px}
  #hba-body .lm .lm-mks{display:inline-flex;gap:2px;text-decoration:none}
  #hba-body .lm tfoot th,#hba-body .lm tfoot td{background:#fafbfc;border-top:1px solid #d9dde3;border-bottom:0}
  .lm-mk{display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;border-radius:4px;font-size:12px}
  #hba-body .lm-lg{display:flex;gap:16px;align-items:center;font-size:12px;color:#374151;white-space:nowrap}
  #hba-body .lm-lgi{display:inline-flex;align-items:center;gap:5px}
  .lm-mk.lb{width:auto;padding:0 6px;white-space:nowrap}
  #hba-body .lm .lm-mks{flex-wrap:wrap;justify-content:center}
  #hba-tip{position:fixed;z-index:100000;display:none;min-width:260px;max-width:360px;background:#fff;border:1px solid #d9dde3;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.14);padding:10px 12px;font-size:12px;color:#374151;pointer-events:none}
  #hba-tip .tp-h{display:flex;justify-content:space-between;gap:12px;margin-bottom:6px}#hba-tip .tp-h b{font-size:13px;color:#111827}
  #hba-tip .tp-cs{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px}
  #hba-tip .tp-c{padding:0 6px;border-radius:4px}
  #hba-tip .tp-l{border-top:1px solid #eef0f3;padding-top:6px;display:flex;flex-direction:column;gap:3px}
  #hba-tip .tp-l>div{display:flex;align-items:center;gap:6px}
  #hba-tip .tp-st{margin-left:auto;color:#64748b}
  #hba-tip .tp-no{margin-left:6px;color:#64748b;font-size:11px}
  #hba-body .sm-tbl tr.sm-sub td{font-size:12px;background:#fafbfc}
  #hba-body .sm-tbl tr.sm-sub td:first-child{padding-left:28px;color:#475569}
  #hba-body .sm-ask{margin:10px 16px;padding:10px 12px;border-radius:4px;background:#fffbeb;color:#92400e;display:flex;align-items:center;justify-content:space-between;gap:10px}
  #hba-body .sm-ask span{display:flex;gap:6px}
  #hba-body table.sm-tbl{width:100%}
  #hba-body .sm-tbl th:not(:first-child),#hba-body .sm-tbl td:not(:first-child){text-align:center;width:110px}
  #hba-body .sm-tbl tbody tr{cursor:pointer}
  #hba-body .sm-tbl tbody tr:hover td{background:#f3f6fb}
  #hba-body .sm-tbl th:not(:first-child),#hba-body .sm-tbl td:not(:first-child){width:84px}
  #hba-body .sm-tbl th.s-off{color:#5b3fa6}#hba-body .sm-tbl th.s-start{color:#1d4ed8}#hba-body .sm-tbl th.s-brk{color:#0f766e}
  #hba-body .sm-tbl th.s-end{color:#b45309}#hba-body .sm-tbl th.s-ok{color:#067647}#hba-body .sm-tbl th.s-done{color:#3f5f56}
  #hba-body .sm-tbl b.hot{display:inline-block;min-width:24px;padding:0 7px;border-radius:11px;background:#dc2626;color:#fff;font-weight:bold}
  #hba-body .sm-tbl .z{color:#bbb}
  #hba-body .sm-tbl tr.zero td:first-child{color:#aaa}
  #hba-body .sm-tbl tr.td b.hot{background:#eef0f3;color:#555}
  #hba-body .sm-tbl tr.cur td{background:#eaf2ff}
  #hba-body .sm-tag{margin-left:6px;padding:0 6px;border-radius:3px;background:#eef0f3;color:#555;font-size:11px}
  #hba-body table{border-collapse:collapse;width:100%}
  #hba-body th,#hba-body td{border-bottom:1px solid #eef0f3;padding:6px 8px;text-align:left;vertical-align:middle}
  #hba-body th{position:sticky;top:0;background:#f3f4f6;z-index:1;font-weight:normal;color:#555;font-size:12px}
  #hba-body td{white-space:nowrap}
  #hba-body .prob{color:#b42318;white-space:normal;min-width:170px}
  #hba-body .fixbox{display:flex;gap:6px;align-items:center;flex-wrap:nowrap}
  #hba-body input.t{width:56px;font-size:13px;padding:2px 4px}
  #hba-body input.t.sg,#hba-body select.sg{background:#eef4ff}
  #hba-body tr.done td{background:#ecfdf3}
  #hba-body tr.err td{background:#fef2f2}
  #hba-body .empty{padding:24px;color:#666}
  #hba-foot{padding:8px 14px;border-top:1px solid #e5e7eb;display:flex;gap:8px;align-items:center}
  #hba-log{height:90px;overflow:auto;background:#f8fafc;border-top:1px solid #e5e7eb;margin:0;padding:6px 10px;font-size:11px;white-space:pre-wrap}
  #hba-set{display:none;padding:8px 14px;border-bottom:1px solid #e5e7eb;background:#fafafa}
  #hba-set.open{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px 12px;align-items:end}
  #hba-set label{display:flex;flex-direction:column;gap:2px;font-size:12px;min-width:0}
  #hba-set label input:not([type=checkbox]){width:100% !important;max-width:100% !important;min-width:0 !important;box-sizing:border-box !important;height:28px !important;padding:0 6px !important;font-size:13px !important;margin:0 !important}
  #hba-set label.cb{flex-direction:row;align-items:center;gap:6px;grid-column:1/-1}
  #hba-set label.cb input{width:auto !important;margin:0 !important}
  tr.hba-hl td{background:#fff3c4 !important}
  `;
  document.head.appendChild(style);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'hba-toggle';
  toggle.textContent = '一括アシスト';
  document.body.appendChild(toggle);

  const panel = document.createElement('div');
  panel.id = 'hba-panel';
  panel.innerHTML = `
    <div class="hd">
      <b>サマリ</b><span class="sub">v${HBA_VER}</span><span class="sub">${esc(pageDate || '')}</span>
      <span id="hba-mode" class="mode" title="クリックで切り替え" style="display:none"></span>
      <span id="hba-pages" class="sub"></span>
      <span style="flex:1"></span>
      <button id="hba-reload">再読込</button>
      <button id="hba-setbtn">設定</button>
      <button id="hba-close">閉じる</button>
    </div>
    <div id="hba-set"></div>
    <div id="hba-body"></div>
    <div id="hba-foot"></div>
    <pre id="hba-log"></pre>`;
  document.body.appendChild(panel);
  const $ = (s) => panel.querySelector(s);

  toggle.onclick = async () => {
    panel.classList.toggle('open');
    if (!panel.classList.contains('open')) return;
    // 承認済などの列ができる前に保存した結果なら、読み込み直しを勧める
    const old = Object.values(PEND.days || {}).some((c) => c.done === undefined);
    if ((!PEND.at || old) && !pendScanning) pendAsk = true;
    render();
  };
  $('#hba-close').onclick = () => panel.classList.remove('open');
  // 再読込：表を読み直し、過去の未承認も読み直す（［実行］［やめる］の確認を出す）
  $('#hba-reload').onclick = async () => { if (!pendScanning) pendAsk = true; render(); await loadOtherPages(); render(); };

  const updateMode = () => {
    const m = $('#hba-mode');
    m.textContent = S.dryRun ? '試行モード：HRMOSには送りません' : '本番モード：HRMOSに保存します';
    m.className = 'mode' + (S.dryRun ? '' : ' live');
    // 試行モードの間は、画面の一番上に横いっぱいの色線を出す（本番では出さない）
    let line = document.getElementById('hba-trialline');
    if (!line) {
      line = document.createElement('div');
      line.id = 'hba-trialline';
      line.style.cssText = 'position:fixed;top:0;left:0;right:0;height:4px;background:#f59e0b;z-index:2147483647;pointer-events:none';
      document.body.appendChild(line);
    }
    line.style.display = S.dryRun ? 'block' : 'none';
  };
  $('#hba-mode').onclick = () => {
    if (S.dryRun && !confirm('本番モードに切り替えます。以降の操作はHRMOSに保存されます。よろしいですか？')) return;
    S.dryRun = !S.dryRun; saveSettings(); updateMode(); render();
  };

  // 設定
  const SET_FIELDS = [
    ['waitAfterAction', '1件ごとの待ち時間(ms)'],
    ['timeoutMs', '1件の最大待ち(ms)'],
    ['lateToleranceMin', '遅れとみなす分数'],
    ['roundStartMin', '出勤打刻の切り上げ単位(分)'],
    ['roundEndMin', '退勤打刻の切り捨て単位(分)'],
    ['baseUnitMin', '基準のない人の切り上げ単位(分)'],
    ['lateUnitMin', '遅刻時の切り上げ単位(分)'],
    ['learnDays', 'さかのぼる日数（学習・サマリ）'],
    ['fullSpanMin', 'フルタイムとみなす勤務の長さ(分・以上)'],
    ['shortSpanMax', 'ショートタイムとみなす勤務の長さ(分・以下)'],
    ['breakStart', 'フルタイムの休憩開始時刻'],
    ['nightBreakStart', '夜勤の休憩開始時刻（翌日）'],
  ];
  const setBox = $('#hba-set');
  $('#hba-setbtn').onclick = () => {
    setBox.classList.toggle('open');
    setBox.innerHTML = SET_FIELDS.map(([k, l]) => `<label>${l}<input type="${typeof DEFAULTS[k] === 'string' ? 'text' : 'number'}" data-k="${k}" value="${S[k]}"></label>`).join('') +
      `<label>表示の大きさ<select id="hba-zoom">${[['auto', '標準'], ['1', '100%'], ['0.95', '95%'], ['0.9', '90%'], ['0.85', '85%'], ['0.8', '80%'], ['0.75', '75%']].map(([v, t]) => `<option value="${v}" ${String(S.zoomMode || 'auto') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` +
      `<label class="cb"><input type="checkbox" id="hba-showall" ${S.showAll ? 'checked' : ''}>全ページを1画面に表示（次回の読み込みから）</label>` +
      `<label class="cb"><input type="checkbox" id="hba-live" ${S.dryRun ? '' : 'checked'}>本番モード（HRMOSに保存する）</label>` +
      `<div style="grid-column:1/-1;display:flex;gap:8px"><button class="p" id="hba-setsave">保存</button><button id="hba-setdef">初期値に戻す</button></div>`;
    // 初期値に戻す：入力欄を初期値にするだけ（［保存］を押すまで反映しない）。本番モードのチェックはそのまま
    setBox.querySelector('#hba-setdef').onclick = () => {
      setBox.querySelectorAll('input[data-k]').forEach((i) => (i.value = DEFAULTS[i.dataset.k]));
      setBox.querySelector('#hba-showall').checked = DEFAULTS.showAll;
    };
    setBox.querySelector('#hba-setsave').onclick = () => {
      setBox.querySelectorAll('input[data-k]').forEach((i) => (S[i.dataset.k] = typeof DEFAULTS[i.dataset.k] === 'string' ? fixTime(i.value) : Number(i.value)));
      S.showAll = setBox.querySelector('#hba-showall').checked;
      const zm = setBox.querySelector('#hba-zoom').value;
      if (zm !== String(S.zoomMode || 'auto')) { S.zoomMode = zm; saveSettings(); setZoom(zm === 'auto' ? 1 : Number(zm)); zoomTried = false; }
      const live = setBox.querySelector('#hba-live').checked;
      if (live === S.dryRun) {
        if (live && !confirm('本番モードに切り替えます。以降の操作はHRMOSに保存されます。よろしいですか？')) setBox.querySelector('#hba-live').checked = false;
        else { S.dryRun = !live; updateMode(); }
      }
      S.pendDays = S.learnDays;
      saveSettings(); setBox.classList.remove('open'); log('設定を保存しました'); render();
    };
  };

  /* ---- 状態 ---- */
  // サマリのタブは帯と同じ並び（①〜⑤・承認済）。最後に申請待ち
  const TABS = [
    ['off', '① 休み', 's-off'],
    ['start', '② 出勤', 's-start'],
    ['brk', '③ 休憩', 's-brk'],
    ['end', '④ 退勤', 's-end'],
    ['ok', '⑤ 承認', 's-ok'],
    ['done', '承認済', 's-done'],
    ['wait', '申請待ち', 's-wait'],
  ];
  let curTab = 'off';
  const notDone = (r) => rowState[r.workId] !== 'done';
  const inTab = (r, k) => ({
    off: () => r.noShow && notDone(r),
    start: () => r.needStart && notDone(r),
    brk: () => !!r.brk && notDone(r),
    end: () => !!r.endFix && notDone(r),
    ok: () => r.ready && notDone(r),
    done: () => r.approved || approvedNow.has(r.workId),
    wait: () => !r.approved && !approvedNow.has(r.workId) && !r.canApprove,
  }[k] || (() => false))();
  let ROWS = [];
  const checked = new Set();   // workId
  const chkStart = new Set();  // ② 出勤：「変更 ◯」にチェックした人
  const checkedReg = new Set(); // 登録だけの人のチェック（workId）
  const preSel = new Set();    // 最初からチェックを付けた人（項目ごとの［登録］は出さない）
  const fixCount = (r) => [r.noShow, r.needStart, r.brk, r.endFix].filter(Boolean).length;
  const edits = {};            // workId -> {kubun,start,end}（ユーザーが触った値）
  const itemDone = {};         // workId -> {off,start,brk,end}：登録済みの項目（行は閉じずに残す）
  const again = {};            // workId -> {off,start,brk,end}：［修正］で入力し直している項目
  const rowState = {};         // workId -> 'done'|'err'
  const editOf = (r) => Object.assign({}, r.suggest, edits[r.workId] || {});
  const hasChange = (e) => !!(e.kubun || e.start || e.end);

  const timeCell = (reg, punch) => {
    if (!reg && !punch) return '<span class="sub">なし</span>';
    if (reg === punch || !punch) return esc(reg || '-');
    return `${esc(reg || '-')} <span class="sub">打刻 ${esc(punch)}</span>`;
  };
  const kubunCell = (r) => esc(r.kubunActual) + (r.kubunPlan && r.kubunPlan !== r.kubunActual ? ` <span class="sub">所定 ${esc(r.kubunPlan)}</span>` : '');

  function render() {
    ROWS = allRows();
    // 初回は対象になる行にチェックを付けておく
    // 直す所が2つ以上ある人はチェックしない（1人ずつ確認する）
    ROWS.filter((r) => (r.ready || (r.brk && r.brk.need) || (r.endFix && r.endFix.auto) || (r.noShow && !r.offUnsure)) && fixCount(r) <= 1 && !(r.workId in rowState) && !checked.has('_init_' + r.workId)).forEach((r) => { checked.add(r.workId); checked.add('_init_' + r.workId); preSel.add(r.workId); });
    renderInline();
    applyFilter();
    renderBar();
    renderHead();
    if (panel.classList.contains('open')) renderPanel();
    fixButtons(panel); fixButtons(bar);
  }

  // サマリ：手順ごとの一覧。直すのは備考欄で行い、名前を押すとその行へ移る
  const tabNote = (r, k) => {
    if (k === 'off') return '打刻なし';
    if (k === 'start') return `${r.startReg || '空'} → ${startVal(r)}`;
    if (k === 'brk') return r.brk ? r.brk.why : '';
    if (k === 'end') return isTime(endVal(r)) ? endVal(r) : '未入力';
    if (k === 'done') return doneNote[r.workId] || '承認済';
    if (k === 'wait') return r.working ? '勤務中' : '';
    return '';
  };
  // サマリ：過去の処理漏れ（承認していない人）を日ごとに数える。日付を押すとその日に移る。当日以外が0件になれば完了
  const SM_COLS = [['off', '① 休み', 's-off'], ['start', '② 出勤', 's-start'], ['brk', '③ 休憩', 's-brk'], ['end', '④ 退勤', 's-end'], ['n', '⑤ 未承認', 's-ok'], ['done', '承認済', 's-done']];
  /* ---- 拠点ごと（横一面）：縦に拠点、横に日付。拠点の行を押すと人ごとに開く ---- */
  const locOpen = new Set();
  let autoLocScan = false;
  const MK_C = { '①': ['#efeafc', '#4c2f9e'], '②': ['#e3edfd', '#1e40af'], '③': ['#ddf3ee', '#0f5c4b'], '④': ['#fde9d6', '#8a4508'], '⑤': ['#fde2e2', '#9b1c1c'] };
  const MK_L = { '①': '休み', '②': '出勤', '③': '休憩', '④': '退勤', '⑤': '未承認' };
  const mkHtml = (m) => [...m].map((ch) => `<span class="lm-mk" style="background:${MK_C[ch][0]};color:${MK_C[ch][1]}">${ch}</span>`).join('');
  // 人ごとの行の印：番号と名前（① 休み）
  const mkLabel = (m) => [...m].map((ch) => `<span class="lm-mk lb" style="background:${MK_C[ch][0]};color:${MK_C[ch][1]}">${ch} ${MK_L[ch]}</span>`).join('');
  const locName = (lv) => (lv === '?' ? '拠点不明' : (LOCS.names[lv] || lv));
  // 人ごとの印がない古い読み込み結果でも、名前だけは出す（印は⑤）
  const ppOf = (o) => (o.pp && o.pp.length ? o.pp.map((p) => (p.m.includes('⑤') ? p : Object.assign({}, p, { m: p.m + '⑤' }))) : (o.nm || []).map((name) => ({ no: '', name, m: '⑤', st: '' })));
  // 表に出す材料：拠点ごとの日別の数と、人ごとの日別の印
  function locModel(list, today) {
    const days = list.map(([ds]) => ds);
    const cnt = {}; Object.values(LOCS.map).forEach((v) => (cnt[v] = (cnt[v] || 0) + 1));
    const locs = new Set(Object.keys(LOCS.names).filter((v) => cnt[v]));
    list.forEach(([, c]) => Object.keys(c.loc || {}).forEach((l) => locs.add(l)));
    const rows = [...locs].map((lv) => {
      const per = {}, people = {};
      let past = 0;
      list.forEach(([ds, c]) => {
        const o = c.loc && c.loc[lv];
        per[ds] = o ? o.n : 0;
        if (o && ds !== today) past += o.n;
        if (o && ds !== today) ppOf(o).forEach((p) => { const key = p.no || p.name; const q = (people[key] = people[key] || { no: p.no, name: p.name, d: {}, k: 0 }); q.d[ds] = p.m; q.k++; });
      });
      return { lv, per, past, today: per[today] || 0, people: Object.values(people).sort((a, b) => b.k - a.k || (a.no < b.no ? -1 : 1)) };
    }).sort((a, b) => b.past - a.past || b.today - a.today || (locName(a.lv) < locName(b.lv) ? -1 : 1));
    return { days, rows };
  }
  function locMatrixHtml(list, today) {
    if (!list.length) return '';
    if (!list.some(([, c]) => c.loc)) return '<div class="sm-ask">拠点ごとの数がまだありません。［全て読込］で読み直してください。</div>';
    const { days, rows } = locModel(list, today);
    const dh = (ds) => { const d = new Date(ds + 'T00:00:00'); return `<th class="${ds === today ? 'lm-td' : ''}"><div class="lm-dh"><span>${d.getMonth() + 1}/${d.getDate()}</span><span class="w">${ds === today ? '当日' : WD[d.getDay()]}</span></div></th>`; };
    const href = (ds, lv) => { const u = new URL(dayUrl(ds)); if (lv !== '?') u.searchParams.set('lodgment', lv); return u.toString(); };
    const tot = {}; days.forEach((ds) => (tot[ds] = rows.reduce((n, r) => n + (r.per[ds] || 0), 0)));
    const allPast = rows.reduce((n, r) => n + r.past, 0);
    return `<div class="lm-wrap"><table class="lm"><thead><tr><th class="lm-ln">拠点</th><th class="lm-tc">当日以外</th>${days.map(dh).join('')}</tr></thead><tbody>
      ${rows.map((r) => {
        const op = locOpen.has(r.lv) && r.people.length;
        const head = `<tr class="lm-loc ${op ? 'op' : ''}" data-lv="${esc(r.lv)}"><th class="lm-ln">${r.people.length ? `<span class="lm-cv">${op ? '▾' : '▸'}</span>` : '<span class="lm-cv"></span>'}${esc(locName(r.lv))}</th>
          <td class="lm-tc">${r.past ? `<b class="lm-tot">${r.past}</b>` : '<span class="z">0</span>'}</td>
          ${days.map((ds) => { const v = r.per[ds] || 0; return ds === today ? `<td class="lm-td"><span class="lm-n">${v}</span></td>` : `<td>${v ? `<button type="button" class="lm-hot" data-lv="${esc(r.lv)}" data-tip="${esc(r.lv)}|${ds}">${v}</button>` : '<span class="z">0</span>'}</td>`; }).join('')}</tr>`;
        const ppl = op ? r.people.map((p) => `<tr class="lm-p"><th class="lm-pn">${esc(p.name)}<span class="no">${esc(p.no)}</span></th><td class="lm-tc">${p.k}</td>
          ${days.map((ds) => (ds === today ? '<td class="lm-td"></td>' : `<td>${p.d[ds] ? `<span class="lm-mks">${mkHtml(p.d[ds])}</span>` : ''}</td>`)).join('')}</tr>`).join('') : '';
        return head + ppl;
      }).join('')}</tbody>
      <tfoot><tr><th class="lm-ln">合計</th><td class="lm-tc"><b class="lm-tot">${allPast}</b></td>${days.map((ds) => (ds === today ? `<td class="lm-td"><span class="lm-n">${tot[ds]}</span></td>` : `<td>${tot[ds] ? `<b class="lm-tot">${tot[ds]}</b>` : '<span class="z">0</span>'}</td>`)).join('')}</tr></tfoot></table></div>`;
  }
  function bindLocMatrix(body) {
    // 拠点名・件数を押すと、サマリの中でその拠点の人ごとの行を開く（ページは移らない）
    const tog = (lv) => { locOpen.has(lv) ? locOpen.delete(lv) : locOpen.add(lv); const t = document.getElementById('hba-tip'); if (t) t.style.display = 'none'; renderPanel(); };
    body.querySelectorAll('tr.lm-loc').forEach((tr) => (tr.querySelector('th').onclick = () => tog(tr.dataset.lv)));
    body.querySelectorAll('button.lm-hot').forEach((b) => (b.onclick = () => tog(b.dataset.lv)));
    // カーソルを合わせたとき：①〜⑤の内訳と、人ごとの印・名前・状態
    let tip = document.getElementById('hba-tip');
    if (!tip) { tip = document.createElement('div'); tip.id = 'hba-tip'; document.body.appendChild(tip); }
    tip.style.display = 'none';
    body.querySelectorAll('[data-tip]').forEach((a) => {
      a.onmouseenter = () => {
        const [lv, ds] = a.dataset.tip.split('|');
        const o = PEND.days[ds] && PEND.days[ds].loc && PEND.days[ds].loc[lv];
        if (!o) return;
        const d = new Date(ds + 'T00:00:00');
        const chip = (k, ch, lb) => `<span class="tp-c" style="background:${MK_C[ch][0]};color:${MK_C[ch][1]}">${ch} ${lb} ${o[k]}</span>`;
        tip.innerHTML = `<div class="tp-h"><b>${esc(locName(lv))}</b><span>${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）</span></div>
          <div class="tp-cs">${chip('off', '①', '休み')}${chip('start', '②', '出勤')}${chip('brk', '③', '休憩')}${chip('end', '④', '退勤')}${chip('n', '⑤', '未承認')}</div>
          <div class="tp-l">${ppOf(o).map((p) => `<div>${mkHtml(p.m)}<span class="tp-nm">${esc(p.name)}${p.no ? `<span class="tp-no">${esc(p.no)}</span>` : ''}</span><span class="tp-st">${esc([...p.m].map((ch) => MK_L[ch]).join('・'))}${p.st ? '（' + esc(p.st) + '）' : ''}</span></div>`).join('')}</div>`;
        tip.style.display = 'block';
        const r = a.getBoundingClientRect();
        const x = Math.min(window.innerWidth - tip.offsetWidth - 8, r.right + 8), y = Math.min(window.innerHeight - tip.offsetHeight - 8, r.bottom + 4);
        tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
      };
      a.onmouseleave = () => (tip.style.display = 'none');
    });
  }
  // PDF出力：印刷用のページを別の窓に作り、印刷画面を開く（「PDFに保存」を選ぶ）
  function printLocReport(list, today) {
    const { days, rows } = locModel(list, today);
    const pd = days.filter((ds) => ds !== today);
    const use = rows.filter((r) => r.past);
    const all = use.reduce((n, r) => n + r.past, 0);
    const now = new Date();
    const f2 = (n) => String(n).padStart(2, '0');
    const md = (ds) => { const d = new Date(ds + 'T00:00:00'); return `${d.getMonth() + 1}/${d.getDate()}`; };
    const at = PEND.at ? new Date(PEND.at) : null;
    const th = pd.map((ds) => { const d = new Date(ds + 'T00:00:00'); return `<th>${md(ds)}<br><span class="w">${WD[d.getDay()]}</span></th>`; }).join('');
    const body = use.map((r) => `<tr class="g"><th>${esc(locName(r.lv))}</th><td></td><td class="c"><span class="red">${r.past}</span></td>${pd.map((ds) => `<td class="c">${r.per[ds] ? `<span class="dot">${r.per[ds]}</span>` : ''}</td>`).join('')}</tr>` +
      r.people.map((p) => `<tr><th class="pn">${esc(p.name)}</th><td>${esc(p.no)}</td><td class="c">${p.k}</td>${pd.map((ds) => `<td class="c m">${p.d[ds] ? [...p.d[ds]].map((ch) => `<span class="mk" style="background:${MK_C[ch][0]};color:${MK_C[ch][1]}">${ch}</span>`).join('') : ''}</td>`).join('')}</tr>`).join('')).join('');
    const foot = `<tr><th>合計</th><td></td><td class="c">${all}</td>${pd.map((ds) => { const v = use.reduce((n, r) => n + (r.per[ds] || 0), 0); return `<td class="c">${v || ''}</td>`; }).join('')}</tr>`;
    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>未承認一覧 ${ymd(now)}</title><style>
      @page{size:A4 landscape;margin:12mm}
      *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
      body{font-family:"Noto Sans JP","Hiragino Sans","Yu Gothic",Meiryo,sans-serif;color:#1f2937;margin:0}
      .mk{display:inline-block;min-width:16px;height:16px;line-height:16px;border-radius:3px;margin:0 1px;font-size:11px;text-align:center}
      .dot{display:inline-block;min-width:18px;height:18px;line-height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#c62828;color:#fff;font-weight:700;font-size:10px}
      .red{color:#b42318}
      .lgi{display:inline-flex;align-items:center;gap:3px}
      h1{font-size:20px;margin:0}
      .top{display:flex;align-items:flex-end;gap:20px}.top .r{margin-left:auto;font-size:13px}.top .r b{font-size:22px}
      .meta{display:flex;gap:16px;font-size:11px;border-top:1px solid #d4d8de;margin:8px 0;padding-top:6px}.meta .lg{margin-left:auto;display:flex;gap:12px}
      table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px}
      th,td{border-bottom:1px solid #d4d8de;padding:3px 4px;font-weight:400;text-align:left;white-space:nowrap;overflow:hidden}
      thead th{text-align:center;font-weight:700;background:#e8f0fe;color:#1e3a8a;border-bottom:1.5px solid #1e3a8a;border-top:1.5px solid #1e3a8a}
      thead th:first-child{text-align:left}.w{font-weight:400;color:#555}
      .c{text-align:center}.m{font-size:12px}.pn{padding-left:16px}
      tr.g th,tr.g td{background:#fff1f1;font-weight:700;border-top:1px solid #e3b5b5}
      tfoot th,tfoot td{font-weight:700;color:#b42318;background:#f8fafc;border-top:1.5px solid #1e3a8a;border-bottom:1.5px solid #1e3a8a}
      tr{break-inside:avoid}thead{display:table-header-group}
      .ft{font-size:10px;color:#555;margin-top:6px}
      @media print{.ft{position:fixed;bottom:0}}
    </style></head><body>
      <div class="top"><h1>未承認一覧（当日以外）</h1><span>全拠点　${pd.length ? md(pd[pd.length - 1]) + '〜' + md(pd[0]) : ''}</span><span class="r">合計 <b class="red">${all}</b> 件</span></div>
      <div class="meta"><span>出力 ${ymd(now)} ${f2(now.getHours())}:${f2(now.getMinutes())}</span>${at ? `<span>読込 ${at.getMonth() + 1}/${at.getDate()} ${f2(at.getHours())}:${f2(at.getMinutes())}</span>` : ''}<span class="lg">${[['①', '休み（打刻なし）'], ['②', '出勤時刻'], ['③', '休憩'], ['④', '退勤'], ['⑤', '承認待ち']].map(([ch, t]) => `<span class="lgi"><span class="mk" style="background:${MK_C[ch][0]};color:${MK_C[ch][1]}">${ch}</span>${t}</span>`).join('')}</span></div>
      <table><colgroup><col style="width:15%"><col style="width:8%"><col style="width:5%">${pd.map(() => `<col style="width:${(72 / Math.max(1, pd.length)).toFixed(3)}%">`).join('')}</colgroup>
      <thead><tr><th>拠点・氏名</th><th>社員番号</th><th>件数</th>${th}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>
      <div class="ft">HRMOS勤怠 一括アシスト</div>
      <script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>`;
    const w = window.open('', '_blank');
    if (!w) { alert('別の窓を開けませんでした。ブラウザのポップアップの許可を確認してください。'); return; }
    w.document.open(); w.document.write(html); w.document.close();
  }
  function renderPanel() {
    syncPendToday();
    const today = ymd(new Date());
    const list = Object.entries(PEND.days || {}).sort((a, b) => (a[0] < b[0] ? 1 : -1));
    const left = list.filter(([ds]) => ds !== today).reduce((n, [, c]) => n + c.n, 0);
    const at = PEND.at ? new Date(PEND.at) : null;
    const atTxt = at ? `${at.getMonth() + 1}/${at.getDate()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    const body = $('#hba-body');
    $('#hba-foot').style.display = 'none';
    const wide = !!(S.sumByLoc && isAllLoc());
    panel.classList.toggle('wide', wide);
    body.innerHTML = `
      <div class="sm-top">
        <div class="sm-left ${PEND.at ? (left ? 'ng' : 'ok') : ''}"><span>当日以外の未承認</span><b>${PEND.at ? left : '-'}</b><span>件</span></div>
        ${wide ? `<div class="lm-lg">${['①', '②', '③', '④', '⑤'].map((ch) => `<span class="lm-lgi">${mkHtml(ch)}${MK_L[ch]}</span>`).join('')}</div>` : ''}
        <span class="sm-at ${pendScanning ? 'busy' : ''}">${pendScanning ? esc(pendStatus || statusText) : atTxt}</span>
        ${isAllLoc() ? `<span class="sm-seg"><button type="button" class="sm-day-b ${S.sumByLoc ? '' : 'on'}">日付ごと</button><button type="button" class="sm-loc-b ${S.sumByLoc ? 'on' : ''}">拠点ごと</button></span>${S.sumByLoc ? '<button type="button" class="sm-pdf">PDF出力</button>' : ''}` : ''}
      </div>
      ${pendAsk && !pendScanning ? (() => { const t = pendTargets(false); return `<div class="sm-ask">${t.need.length}日分を読み込みます。${t.need.length > 3 ? 'HRMOSが重いと数分かかります。' : ''}<span><button type="button" class="p sm-go" title="まだ読んでいない日・未承認が残っていた日・昨日と今日だけを読み直します（${t.need.length}日分）">更新</button>${t.need.length < t.all.length ? `<button type="button" class="sm-all" title="さかのぼる日数の${t.all.length}日分をすべて読み直します。過去の日の承認取消などもこれで反映されます">全て読込</button>` : ''}<button type="button" class="sm-no">やめる</button></span></div>`; })() : ''}
      ${wide ? locMatrixHtml(list, today) : list.length ? `<table class="sm-tbl"><thead><tr><th>日付</th>${SM_COLS.map(([, l, c]) => `<th class="${c}">${l}</th>`).join('')}</tr></thead><tbody>
        ${list.map(([ds, c]) => {
          const d = new Date(ds + 'T00:00:00');
          const cls = [ds === pageDate ? 'cur' : '', c.n ? 'ng' : 'zero', ds === today ? 'td' : ''].join(' ');
          const cell = (k) => {
            const v = c[k];
            if (v === undefined) return '<td>-</td>';
            return `<td${v && c.nm && c.nm[k] && c.nm[k].length ? ` title="${esc(c.nm[k].join('\n'))}"` : ''}>${v && k !== 'done' ? `<b class="hot">${v}</b>` : `<span class="${v ? '' : 'z'}">${v}</span>`}</td>`;
          };
          // 拠点ごと：その日に未承認などがある拠点だけ、下に1行ずつ出す。押すとその拠点のその日に移る
          const subs = false && c.loc ? Object.entries(c.loc).filter(([, o]) => o.n || o.off || o.start || o.brk || o.end)
            .sort((a, b) => b[1].n - a[1].n).map(([lv, o]) => {
              const u = new URL(dayUrl(ds)); if (lv !== '?') u.searchParams.set('lodgment', lv);
              const sc = (k) => (o[k] ? `<b class="hot">${o[k]}</b>` : '<span class="z">0</span>');
              return `<tr class="sm-sub" data-href="${esc(u.toString())}"><td>${esc(lv === '?' ? '拠点不明' : (LOCS.names[lv] || lv))}</td>${['off', 'start', 'brk', 'end'].map((k) => `<td>${sc(k)}</td>`).join('')}<td${o.nm.length ? ` title="${esc(o.nm.join('\n'))}"` : ''}>${sc('n')}</td><td></td></tr>`;
            }).join('') : '';
          return `<tr class="${cls}" data-href="${esc(dayUrl(ds))}"><td>${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）${ds === today ? '<span class="sm-tag">当日</span>' : ''}</td>
            ${SM_COLS.map(([k]) => cell(k)).join('')}</tr>${subs}`;
        }).join('')}</tbody></table>` : ''}`;
    const go = body.querySelector('.sm-go'), no = body.querySelector('.sm-no'), allb = body.querySelector('.sm-all');
    if (allb) allb.onclick = () => { pendAsk = false; scanPend(true); };
    if (go) go.onclick = () => { pendAsk = false; scanPend(); };
    if (no) no.onclick = () => { pendAsk = false; renderPanel(); };
    const db = body.querySelector('.sm-day-b');
    if (db) db.onclick = () => { S.sumByLoc = false; saveSettings(); renderPanel(); };
    const pb = body.querySelector('.sm-pdf');
    if (pb) pb.onclick = () => printLocReport(list, today);
    if (wide) bindLocMatrix(body);
    // 凡例は「当日以外の未承認」と同じ行に置き、当日の次の日（表の2つ目の日付）の列から始める
    if (wide) requestAnimationFrame(() => {
      const lg = body.querySelector('.sm-top .lm-lg');
      const th = body.querySelector('table.lm thead th.lm-td + th');
      if (!lg || !th) return;
      lg.style.marginLeft = '0px';
      const d = th.getBoundingClientRect().left - lg.getBoundingClientRect().left;
      lg.style.marginLeft = `${Math.max(12, d)}px`;
    });
    // 拠点ごとの表示で、人ごとの情報がまだない（古い読み込み結果）ときは、このページで1回だけ自動で全部読み直す
    const lacksPP = Object.entries(PEND.days || {}).some(([ds, c]) => ds !== today && c.n > 0 && (!c.loc || Object.values(c.loc).some((o) => o.n && !(o.pp && o.pp.length))));
    if (wide && !pendScanning && !autoLocScan && lacksPP) {
      autoLocScan = true;
      (async () => {
        pendScanning = true; renderPanel();
        try { if (LOCS.at !== ymd(new Date())) await buildLocMap(); } catch (e) { log(`拠点の確認に失敗：${e.message}`); }
        pendScanning = false;
        scanPend(true);
      })();
    }
    const lb = body.querySelector('.sm-loc-b');
    if (lb) lb.onclick = async () => {
      if (S.sumByLoc) return;
      S.sumByLoc = true; saveSettings();
      const stale = Object.entries(PEND.days || {}).some(([ds, c]) => c.n > 0 && (!c.loc || Object.values(c.loc).some((o) => o.n && !(o.pp && o.pp.length))));
      // 初めて（または今日まだ）なら拠点を確かめ、拠点ごとの数を出すために全部読み直す
      if (S.sumByLoc && (LOCS.at !== ymd(new Date()) || stale) && !pendScanning) {
        pendScanning = true; renderPanel();
        try { await buildLocMap(); } catch (e) { log(`拠点の確認に失敗：${e.message}`); }
        pendScanning = false;
        scanPend(true);
        return;
      }
      renderPanel();
    };
    body.querySelectorAll('tr[data-href]').forEach((tr) => (tr.onclick = () => {
      if (tr.classList.contains('cur') && !tr.classList.contains('sm-sub')) { panel.classList.remove('open'); return; }
      location.href = tr.dataset.href;
    }));
  }

  function rowHtml(r, withCheck) {
    const st = rowState[r.workId] || '';
    const head = `<tr data-id="${r.workId}" class="${st}">
      ${withCheck ? `<td><input type="checkbox" class="ck" ${checked.has(r.workId) ? 'checked' : ''}></td>` : ''}
      <td>${r.live ? `<a href="#" class="jump" title="元の表で表示">${esc(r.empNo)}</a>` : `${esc(r.empNo)} <span class="sub">(${r.page}P)</span>`} ${esc(r.name)}</td>
      <td>${kubunCell(r)}</td>
      <td>${timeCell(r.startReg, r.startPunch)}</td>
      <td>${timeCell(r.endReg, r.endPunch)}</td>`;
    if (curTab !== 'fix') {
      const memo = [r.needStart ? `①で出勤時刻を ${r.startProp.time} に合わせる` : '', r.working ? '勤務中' : '', st === 'done' ? '処理済' : '', r.memo].filter(Boolean).join(' / ');
      return head + `<td class="sub">${esc(memo)}</td></tr>`;
    }
    const e = editOf(r);
    const u = edits[r.workId] || {};
    const sg = (k) => (r.suggest[k] && !(k in u) ? 'sg' : '');
    const kubunOpts = ['', '出勤', '公休', '有休', '欠勤'].map((k) => `<option value="${k}" ${e.kubun === k ? 'selected' : ''}>${k || '区分そのまま'}</option>`).join('');
    return head + `
      <td class="prob">${esc(r.issues.join('、'))}</td>
      <td><div class="fixbox">
        <select class="kb ${sg('kubun')}">${kubunOpts}</select>
        出 <input class="t ps ${sg('start')}" placeholder="--:--" value="${esc(e.start || '')}">
        退 <input class="t pe ${sg('end')}" placeholder="--:--" value="${esc(e.end || '')}">
      </div></td>
      <td style="white-space:nowrap">${st === 'done' ? '<span class="sub">処理済</span>' :
        `<button class="s bsave">保存</button> ${r.canApprove || r.editUrl ? '<button class="s p bsa">保存して承認</button>' : ''}`}</td>
    </tr>`;
  }

  const startVal = (r) => (edits[r.workId] && edits[r.workId].start) || (r.startProp && r.startProp.time) || '';
  function renderStart(view, body) {
    body.innerHTML = `<table><thead><tr>
      <th style="width:24px"><input type="checkbox" id="hba-all"></th>
      <th>社員</th><th>打刻</th><th>今の出勤時刻</th><th>合わせる時刻</th><th>根拠</th><th>状態</th><th></th>
      </tr></thead><tbody>${view.map((r) => {
        const pr = r.startProp || {};
        const edited = !!(edits[r.workId] && edits[r.workId].start);
        const col = edited ? '' : pr.late ? 'color:#b42318' : pr.guess ? 'color:#1d4ed8' : '';
        return `<tr data-id="${r.workId}" class="${rowState[r.workId] || ''}">
          <td><input type="checkbox" class="ck" ${checked.has(r.workId) ? 'checked' : ''}></td>
          <td>${r.live ? `<a href="#" class="jump">${esc(r.empNo)}</a>` : `${esc(r.empNo)} <span class="sub">(${r.page}P)</span>`} ${esc(r.name)}</td>
          <td>${esc(r.startPunch)}</td>
          <td>${esc(r.startReg || 'なし')}</td>
          <td><input class="t ps" style="${col}" value="${esc(startVal(r))}"></td>
          <td class="sub">${edited ? '手入力' : esc(pr.why || '')}</td>
          <td class="sub">${r.approved ? '承認済' : r.canApprove ? '承認待ち' : '申請待ち'}</td>
          <td><button class="s bbase" title="この時刻をこの人の始業時刻として覚える">基準に登録</button></td>
        </tr>`;
      }).join('')}</tbody></table>`;
    const all = body.querySelector('#hba-all');
    all.checked = view.every((r) => checked.has(r.workId));
    all.onchange = () => { view.forEach((r) => (all.checked ? checked.add(r.workId) : checked.delete(r.workId))); render(); };
    body.querySelectorAll('tr[data-id]').forEach((tr) => {
      const id = tr.dataset.id;
      const r = ROWS.find((x) => x.workId === id);
      const q = (s) => tr.querySelector(s);
      q('.ck').onchange = (ev) => { ev.target.checked ? checked.add(id) : checked.delete(id); renderFoot(view); };
      q('.ps').onchange = (ev) => { ev.target.value = fixTime(ev.target.value); (edits[id] = edits[id] || {}).start = ev.target.value; checked.add(id); render(); };
      q('.bbase').onclick = () => {
        const t = fixTime(q('.ps').value);
        if (!isTime(t)) return log('時刻を 08:00 の形で入れてください');
        (BASE[r.empNo] = BASE[r.empNo] || { days: {} }).manual = t; saveBase();
        log(`${r.empNo} ${r.name} の始業時刻を ${t} として登録しました`);
        if (edits[id]) delete edits[id].start;
        render();
      };
      if (q('.jump')) q('.jump').onclick = (ev) => { ev.preventDefault(); r.tr.classList.add('hba-hl'); r.tr.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
    });
  }

  const OFF_KINDS = ['公休', '有休'];
  const offVal = (r) => (edits[r.workId] && edits[r.workId].kubun) || S.offDefault || '公休';
  function renderOff(view, body) {
    body.innerHTML = `<table><thead><tr>
      <th style="width:24px"><input type="checkbox" id="hba-all"></th>
      <th>社員</th><th>所定</th><th>打刻</th><th>変更後の区分</th><th>状態</th><th>メモ</th>
      </tr></thead><tbody>${view.map((r) => `<tr data-id="${r.workId}" class="${rowState[r.workId] || ''}">
        <td><input type="checkbox" class="ck" ${checked.has(r.workId) ? 'checked' : ''}></td>
        <td>${r.live ? `<a href="#" class="jump">${esc(r.empNo)}</a>` : `${esc(r.empNo)} <span class="sub">(${r.page}P)</span>`} ${esc(r.name)}</td>
        <td>${esc(r.kubunPlan || r.kubunActual)}</td>
        <td class="sub">なし</td>
        <td><select class="kb">${OFF_KINDS.map((k) => `<option ${offVal(r) === k ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
        <td class="sub">${r.canApprove ? '承認待ち' : '申請待ち'}</td>
        <td class="sub">${esc([isTodayPage ? '当日：出勤前の可能性' : '', r.memo].filter(Boolean).join(' / '))}</td>
      </tr>`).join('')}</tbody></table>`;
    const all = body.querySelector('#hba-all');
    all.checked = view.every((r) => checked.has(r.workId));
    all.onchange = () => { view.forEach((r) => (all.checked ? checked.add(r.workId) : checked.delete(r.workId))); render(); };
    body.querySelectorAll('tr[data-id]').forEach((tr) => {
      const id = tr.dataset.id;
      const r = ROWS.find((x) => x.workId === id);
      tr.querySelector('.ck').onchange = (ev) => { ev.target.checked ? checked.add(id) : checked.delete(id); renderFoot(view); };
      tr.querySelector('.kb').onchange = (ev) => { (edits[id] = edits[id] || {}).kubun = ev.target.value; };
      const j = tr.querySelector('.jump');
      if (j) j.onclick = (ev) => { ev.preventDefault(); r.tr.classList.add('hba-hl'); r.tr.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
    });
  }
  function offJob(r, approve) {
    if (!r.editUrl) { log(`対象外：${r.empNo} ${r.name}（修正リンクなし）`); return null; }
    return { r, edit: true, run: () => submitEdit(r, { kubun: offVal(r) }, approve) };
  }

  function startJob(r, approve) {
    const t = startVal(r);
    if (!isTime(t)) { log(`対象外：${r.empNo} ${r.name}（時刻がありません）`); return null; }
    if (!r.editUrl) { log(`対象外：${r.empNo} ${r.name}（修正リンクなし）`); return null; }
    return { r, edit: true, run: () => submitEdit(r, { start: t }, approve) };
  }

  function renderFoot(view) {
    const n = view.filter((r) => checked.has(r.workId)).length;
    const f = $('#hba-foot');
    let html = `<span class="sub">チェック ${n} 件</span><span style="flex:1"></span>`;
    if (curTab === 'off') {
      html += `<span class="sub">チェックした人の区分を一括で</span>
               <select id="hba-offall">${OFF_KINDS.map((k) => `<option>${k}</option>`).join('')}</select>
               <button id="hba-offset">にする</button>
               <button id="hba-osave">チェックした ${n} 件を保存</button>
               <button class="p" id="hba-osa">保存して承認</button>`;
    } else if (curTab === 'start') {
      html += `
               <button id="hba-ssave">チェックした ${n} 件を保存</button>
               <button class="p" id="hba-ssa">保存して承認</button>`;
    } else if (curTab === 'fix') {
      html += `<button id="hba-round">チェック行の時刻を打刻から入れる</button>
               <button id="hba-fsave">チェック行を保存</button>
               <button class="p" id="hba-fsa">チェック行を保存して承認</button>`;
    } else if (curTab === 'ok') {
      html += `<button class="p" id="hba-fok">チェックした ${n} 件をまとめて承認</button>`;
    } else if (curTab === 'wait') {
      html += `<button id="hba-fwait">チェックした ${n} 件を承認</button>`;
    }
    html += `<button id="hba-stop" disabled>停止</button>`;
    f.innerHTML = html;
    const chk = () => view.filter((r) => checked.has(r.workId));
    const on = (id, fn) => { const b = f.querySelector(id); if (b) b.onclick = fn; };
    on('#hba-round', () => {
      chk().forEach((r) => {
        const e = (edits[r.workId] = edits[r.workId] || {});
        if (isTime(r.startPunch)) e.start = toHHMM(ceilTo(toMin(r.startPunch), S.roundStartMin));
        if (isTime(r.endPunch)) e.end = toHHMM(floorTo(toMin(r.endPunch), S.roundEndMin));
      });
      render();
    });
    on('#hba-offset', () => { const v = f.querySelector('#hba-offall').value; chk().forEach((r) => ((edits[r.workId] = edits[r.workId] || {}).kubun = v)); render(); });
    on('#hba-osave', () => runJobs(chk().map((r) => offJob(r, false)).filter(Boolean), '休みの区分変更'));
    on('#hba-osa', () => runJobs(chk().map((r) => offJob(r, true)).filter(Boolean), '休みの区分変更して承認'));
    on('#hba-learn', () => runLearn());
    on('#hba-ssave', () => runJobs(chk().map((r) => startJob(r, false)).filter(Boolean), '出勤時刻の保存'));
    on('#hba-ssa', () => runJobs(chk().map((r) => startJob(r, true)).filter(Boolean), '出勤時刻を保存して承認'));
    on('#hba-fsave', () => runJobs(chk().map((r) => editJob(r, false)).filter(Boolean), '保存'));
    on('#hba-fsa', () => runJobs(chk().map((r) => editJob(r, true)).filter(Boolean), '保存して承認'));
    on('#hba-fok', () => runJobs(chk().map((r) => ({ r, run: () => clickApprove(r) })), '承認'));
    on('#hba-fwait', () => runJobs(chk().filter((r) => r.editUrl).map((r) => ({ r, edit: true, run: () => submitEdit(r, {}, true) })), '承認'));
    on('#hba-stop', () => { stopFlag = true; log('停止を受け付けました（処理中の1件が終わると止まります）'); });
    f.querySelector('#hba-stop').disabled = !running;
    f.querySelectorAll('button:not(#hba-stop)').forEach((b) => (b.disabled = running));
  }

  function editJob(r, approve) {
    const e = editOf(r);
    if (!r.editUrl) { log(`対象外：${r.empNo} ${r.name}（修正リンクなし）`); return null; }
    if ((e.start && !isTime(e.start)) || (e.end && !isTime(e.end))) { log(`対象外：${r.empNo} ${r.name}（時刻は 08:00 の形で入力）`); return null; }
    if (!approve && !hasChange(e)) { log(`対象外：${r.empNo} ${r.name}（直す内容が入っていません）`); return null; }
    return { r, edit: true, approve, e, run: () => submitEdit(r, e, approve) };
  }

  /* ================= 保存できたかの確認 ================= */
  // HRMOSは保存しても修正画面を返すことがあるので、送った値が修正画面に入っているかで判断する
  const CHECK_FIELDS = ['work[segment_id]', 'work[start_at_str]', 'work[end_at_str]', 'work[break_1_start_at_str]', 'work[break_1_end_at_str]',
    'work[break_2_start_at_str]', 'work[break_2_end_at_str]', 'breaks[0][start_at_str]', 'breaks[0][end_at_str]', 'work[comment]'];
  const msgOf = (doc) => {
    const pick = (els) => els.map((e) => txt(e)).filter((t) => t && t.length < 300).filter((t, i, a) => a.indexOf(t) === i);
    let m = pick([...doc.querySelectorAll('#error_explanation, .errorExplanation, .alert-danger, .alert, .flash, #flash, .notice, .error, .errors, [class*="error"], [class*="alert"], [class*="warn"]')]);
    // 見つからなければ、エラーらしい文言の行を拾う
    if (!m.length) m = pick([...doc.body.querySelectorAll('*')].filter((e) => !e.children.length && /(してください|できません|エラー|不正|必須|範囲外|重複|超え|入力され|正しく)/.test(e.textContent || '') && !e.closest('script,style,option,select,label')));
    return m.slice(0, 3).join(' / ');
  };
  async function confirmSaved(r, fd, res2, approve) {
    // 保存できたときHRMOSは一覧へ移る（転送する）。転送先の重い一覧は読まずに、転送されたこと自体を成功の印にする
    const redirected = res2.type === 'opaqueredirect' || (res2.status >= 300 && res2.status < 400);
    const doc2 = redirected ? null : new DOMParser().parseFromString(await res2.text(), 'text/html');
    const msg = doc2 ? msgOf(doc2) : '';
    if (!redirected && !res2.ok) throw new Error((msg || `HTTP ${res2.status}`).slice(0, 150));
    if (approve) return; // 承認は右端の欄が「承認取消」に変わったかで確かめる
    const doc3 = new DOMParser().parseFromString(await (await fetch(r.editUrl, { credentials: 'include' })).text(), 'text/html');
    const f3 = doc3.getElementById('work_form');
    if (!f3) return; // 修正画面が開けない（締めた後など）ときは、送った結果を信じる
    const same = (n) => {
      const el = f3.querySelector(`[name="${CSS.escape(n)}"]`);
      if (!el || !fd.has(n)) return true;
      const a = String(fd.get(n) || '').trim(), b = String(el.value || '').trim();
      return /_at_str/.test(n) ? fixTime(a) === fixTime(b) : a === b;
    };
    const diff = CHECK_FIELDS.filter((n) => !same(n));
    if (diff.length) throw new Error(('保存されていません' + (msg ? '：' + msg : `（${diff.map((n) => n.replace(/^work\[|\]$|_at_str/g, '')).join('、')}）`)).slice(0, 150));
  }

  /* ================= HRMOSへの反映 ================= */
  // 修正画面を裏で取得し、フォームの値を書き換えて送信する
  async function submitEdit(r, e, approve) {
    let ctl = new AbortController();
    const lim = Math.max(60000, S.timeoutMs || 0);
    let timer = setTimeout(() => ctl.abort(), lim);
    try {
      let res;
      try { res = await fetch(r.editUrl, { credentials: 'include', signal: ctl.signal }); } catch (er) { if (er.name === 'AbortError') throw new Error('時間切れ：HRMOSから修正画面が返ってきません'); throw er; }
      if (!res.ok) throw new Error(`修正画面の取得に失敗（${res.status}）`);
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const form = doc.getElementById('work_form');
      if (!form) throw new Error('修正フォームが見つかりません');
      const fd = new FormData(form);
      const changes = [];

      const curKubun = txt(form.querySelector('#work_segment_id option:checked'));
      if (e.kubun && e.kubun !== curKubun) {
        const sel = form.querySelector('#work_segment_id');
        const opt = sel && [...sel.options].find((o) => norm(o.textContent) === e.kubun);
        if (!opt) throw new Error(`勤務区分「${e.kubun}」が選択肢にありません`);
        fd.set('work[segment_id]', opt.value);
        changes.push(`区分 ${curKubun}→${e.kubun}`);
        // HRMOSの画面で区分を休みに変えたときと同じく、時刻・休憩を空にして「休日」の印を付ける
        if (/休/.test(e.kubun)) {
          ['work[start_at_str]', 'work[end_at_str]', 'work[break_1_start_at_str]', 'work[break_1_end_at_str]', 'work[break_2_start_at_str]', 'work[break_2_end_at_str]'].forEach((n) => { if (fd.has(n)) fd.set(n, ''); });
          ['start', 'end', 'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end'].forEach((k) => { fd.delete(`next_day_${k}`); if (fd.has(`work[next_day_${k}]`)) fd.set(`work[next_day_${k}]`, ''); });
          if (fd.has('holiday')) fd.set('holiday', 'true');
        } else if (fd.has('holiday')) fd.set('holiday', 'false');
      }
      const curStart = form.querySelector('#work_start_at_str')?.value || '';
      const curEnd = form.querySelector('#work_end_at_str')?.value || '';
      if (e.start && e.start !== curStart) { fd.set('work[start_at_str]', e.start); changes.push(`出勤 ${curStart || '空'}→${e.start}`); }
      if (e.end && e.end !== curEnd) { fd.set('work[end_at_str]', e.end); changes.push(`退勤 ${curEnd || '空'}→${e.end}`); }
      if (e.brk === 'full' || e.brk === 'none') {
        const names = ['work[break_1_start_at_str]', 'work[break_1_end_at_str]', 'work[break_2_start_at_str]', 'work[break_2_end_at_str]', 'breaks[0][start_at_str]', 'breaks[0][end_at_str]'];
        const before = names.filter((n) => fd.get(n)).map((n) => `${n.replace(/_at_str/, '').replace(/^work\[|\]$/g, '')}=${fd.get(n)}`).join(' ') || 'なし';
        names.forEach((n) => { if (fd.has(n)) fd.set(n, ''); });
        // 空にした休憩の「翌日」も外す（あとで1時間を入れるときは下で付け直す）
        ['break_1_start', 'break_1_end', 'break_2_start', 'break_2_end'].forEach((k) => { fd.delete(`next_day_${k}`); if (fd.has(`work[next_day_${k}]`)) fd.set(`work[next_day_${k}]`, '0'); });
        if (e.brk === 'full') {
          // 夜勤の休憩は、開始・終了に「翌日」を付ける（HRMOSの画面のチェックと同じ：あり=1／なし=0）
          ['start', 'end'].forEach((k) => {
            if (e.brkNext) fd.set(`next_day_break_1_${k}`, '1'); else fd.delete(`next_day_break_1_${k}`);
            if (fd.has(`work[next_day_break_1_${k}]`)) fd.set(`work[next_day_break_1_${k}]`, e.brkNext ? '1' : '0');
          });
          fd.set('work[break_1_start_at_str]', e.brkStart);
          fd.set('work[break_1_end_at_str]', e.brkEnd);
          changes.push(`休憩 [${before}]→${e.brkStart}〜${e.brkEnd}`);
        } else changes.push(`休憩 [${before}]→なし`);
      }
      const s = e.start || curStart, en = e.end || curEnd;
      if (isTime(s) && isTime(en) && toMin(en) <= toMin(s) && !form.querySelector('#next_day_end')?.checked) {
        // 打刻が「翌」の退勤なら、退勤に「翌日」を付けて送る（HRMOSの画面で翌日にチェックしたのと同じ）
        if (e.end && r.endNext) { fd.set('next_day_end', '1'); fd.set('work[next_day_end]', '1'); changes.push('退勤 翌日'); }
        else throw new Error('退勤が出勤より前です（日またぎは修正画面で直してください）');
      }

      const btn = form.querySelector(approve ? '#approved_button' : '#submit_button');
      if (!btn) throw new Error(approve ? '「承認する」ボタンがありません' : '保存ボタンがありません');
      fd.append(btn.name, btn.value);

      const label = `${r.empNo} ${r.name}：${changes.join('、') || '変更なし'}${approve ? '＋承認' : ''}`;
      if (S.dryRun) { log(`試行（送っていません）：${label}`); return 'dry'; }

      // 送信は時間を測り直す。時間切れでも、HRMOS側では保存されていることがあるので確かめる
      clearTimeout(timer); ctl = new AbortController(); timer = setTimeout(() => ctl.abort(), lim);
      let res2;
      try {
        res2 = await fetch(new URL(form.getAttribute('action'), location.origin), { method: 'POST', body: fd, credentials: 'include', signal: ctl.signal, redirect: 'manual' });
      } catch (er) {
        // 時間切れ・通信エラーでも、HRMOS側では保存されていることがあるので確かめる
        if (er.name !== 'AbortError' && er.name !== 'TypeError') throw er;
        log(`${r.empNo} ${r.name}：送信の応答がないので、保存されたか確かめます`);
        await sleep(3000);
        res2 = new Response('', { status: 200 });
      }
      try { await confirmSaved(r, fd, res2, approve); } catch (e) { throw new Error('保存できませんでした：' + e.message); }
      log(`完了：${label}`);
      return 'ok';
    } finally { clearTimeout(timer); }
  }

  // 一覧の「承認」ボタンを押し、行が承認済みに変わるのを待つ
  async function clickApprove(r) {
    if (!r.canApprove) throw new Error('承認ボタンがありません');
    if (S.dryRun) { log(`試行（押していません）：${r.empNo} ${r.name} を承認`); return 'dry'; }
    if (!r.live) {
      // 別ページの人：承認ボタンと同じ処理（PUT）を直接送る
      const token = document.querySelector('meta[name="csrf-token"]')?.content || '';
      const res = await fetch(new URL(r.approveHref, location.origin), {
        method: 'PUT', credentials: 'include',
        headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'text/javascript, application/javascript, */*; q=0.01' },
      });
      if (!res.ok) throw new Error(`承認に失敗（HTTP ${res.status}）`);
      log(`承認：${r.empNo} ${r.name}（${r.page}ページ目）`);
      return 'ok';
    }
    r.approveBtn.click();
    const t0 = Date.now();
    while (Date.now() - t0 < S.timeoutMs) {
      await sleep(400);
      const span = document.getElementById(`work_${r.workId}`);
      if (span && !span.querySelector('a.btnApproval')) { log(`承認：${r.empNo} ${r.name}`); return 'ok'; }
    }
    throw new Error('承認の反映を確認できませんでした（時間切れ）');
  }

  // 登録した値を一覧の表にも書き込み、項目を「登録済」にする（行は閉じない）
  function patchRow(r, e) {
    if (!r.tr) return;
    const setTxt = (el, v) => { if (!el) return; const sp = el.querySelector('span') || el; sp.textContent = v; };
    if (e.kubun) setTxt(r.tr.querySelector('td.cellKubun .item01'), e.kubun);
    if (e.start) setTxt(r.tr.querySelector('td.cellTime01 .item01'), e.start);
    if (e.end) setTxt(r.tr.querySelector('td.cellTime02 .item01'), e.end);
    if (e.brk) {
      const table = document.getElementById('editGraphTable');
      const headTr = table && [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('th') && /休憩時間/.test(tr.textContent));
      const idx = headTr ? [...headTr.children].findIndex((th) => norm(th.textContent).startsWith('休憩時間')) : -1;
      if (idx >= 0 && r.tr.children[idx]) r.tr.children[idx].textContent = e.brk === 'full' ? '1:00' : '0:00';
    }
  }
  function markSaved(r, e) {
    const id = r.workId;
    const d = (itemDone[id] = itemDone[id] || {});
    const ag = (again[id] = again[id] || {});
    const ed = edits[id] || {};
    if (e.kubun) { d.off = e.kubun; delete ag.off; delete ed.kubun; }
    if (e.start) { d.start = e.start; delete ag.start; delete ed.start; }
    if (e.brk) { d.brk = e.brk === 'full' ? `1時間（${e.brkNext ? '翌 ' : ''}${e.brkStart}〜${e.brkEnd}）` : 'なし'; delete ag.brk; delete ed.brk; }
    if (e.end) { d.end = e.end; delete ag.end; delete ed.end; }
    patchRow(r, e);
    savedNow.add(id);
  }

  let running = false, stopFlag = false;
  // 送信中に押された行の［承認］［登録］は予約し、前の送信が終わったら順に送る
  const jobQueue = [];
  const queuedIds = new Map(); // workId -> true（承認）｜false（登録）
  const busyIds = new Map(); // workId -> true（承認）｜false（登録）：送信中・送信待ちの行
  // 右の申請承認欄を、HRMOSの今の状態（承認取消）に置き換える
  async function showApprovedCell(r, res) {
    const sp = document.getElementById(`work_${r.workId}`);
    if (res === 'dry') { if (sp) sp.innerHTML = '<a class="btn typeCancel" href="#" onclick="return false">承認取消</a>'; return; }
    // まずその人の修正画面だけを読んで確かめる（一覧を読み直すより軽い）
    if (r.editUrl) {
      try {
        const d = new DOMParser().parseFromString(await (await fetch(r.editUrl, { credentials: 'include' })).text(), 'text/html');
        const fm = d.getElementById('work_form');
        if (fm) {
          const st = fm.querySelector('[name="work[status]"]');
          const cancel = fm.querySelector('[id*="cancel_approved"], [name*="cancel_approved"]');
          if ((st && st.value === '3') || cancel) {
            if (sp) sp.innerHTML = `<a class="btn typeCancel" href="${esc(r.editUrl)}">承認取消</a>`;
            return;
          }
          throw new Error('承認済みに変わったことを確認できませんでした');
        }
      } catch (e) { if (/確認できませんでした/.test(e.message)) throw e; }
    }
    // 修正画面が読めないときだけ、一覧を読み直して確かめる
    const pages = [r.page || 1];
    for (let p = 1; p <= (pagesInfo.total || 1); p++) if (!pages.includes(p)) pages.push(p);
    for (const p of pages) {
      const u = new URL(location.href);
      if (p > 1) u.searchParams.set('page', String(p)); else u.searchParams.delete('page');
      const doc = new DOMParser().parseFromString(await (await fetch(u.toString(), { credentials: 'include' })).text(), 'text/html');
      const fresh = doc.getElementById(`work_${r.workId}`);
      if (!fresh) continue;
      if (!fresh.querySelector('a.typeCancel')) break;
      if (sp) sp.innerHTML = fresh.innerHTML;
      return;
    }
    throw new Error('承認取消に変わったことを確認できませんでした');
  }
  const runNextQueued = () => {
    const n = jobQueue.shift();
    if (!n) return;
    n[0].forEach((j) => queuedIds.delete(j.r.workId));
    setTimeout(() => runJobs(...n), 0);
  };
  const dryNote = {};   // workId -> 試行した内容
  const doneNote = {};  // workId -> 保存した内容（再読込までの表示用）
  const fixBusy = {};   // workId -> 小窓から送っている最中のボタン名（登録する／差し戻す／承認する）
  const errNote = {};   // workId -> 失敗した理由
  async function runJobs(jobs, label, opts = {}) {
    if (running) {
      if (opts.quick) {
        const fresh = jobs.filter((j) => !queuedIds.has(j.r.workId));
        if (!fresh.length) return;
        fresh.forEach((j) => queuedIds.set(j.r.workId, !!j.approve));
        jobQueue.push([fresh, label, opts]);
        log(`予約：${fresh.map((j) => `${j.r.empNo} ${j.r.name}`).join('、')}（前の送信が終わったら「${label}」します）`);
        fresh.forEach((j) => renderOne(j.r));
      }
      return;
    }
    if (!jobs.length) { log(`${label}：対象がありません`); runNextQueued(); return; }
    const msg = `${jobs.length} 件を「${label}」します。\n` +
      jobs.slice(0, 8).map((j) => `・${j.r.empNo} ${j.r.name}`).join('\n') + (jobs.length > 8 ? `\n…ほか${jobs.length - 8}件` : '') +
      (S.dryRun ? '\n\n試行モードなので、HRMOSには送りません（下のログで内容を確認）' : '\n\n本番モード：HRMOSに保存されます');
    if (!opts.quick && !confirm(msg)) return;
    running = true; stopFlag = false; jobs.forEach((j) => busyIds.set(j.r.workId, !!j.approve)); render();
    let ok = 0, ng = 0, sent = 0;
    // 1件目にかかった時間から、全体のおおよその時間を出す
    const tStart = Date.now();
    const showProg = (done) => {
      let t = `処理中 ${done}/${jobs.length}`;
      if (jobs.length > 1 && done > 0) {
        const per = (Date.now() - tStart) / done;
        const all = per * jobs.length, rest = per * (jobs.length - done);
        const mn = (ms) => (ms < 60000 ? '1分以内' : `おおよそ${Math.round(ms / 60000)}分`);
        t = `${jobs.length}件の処理に、${mn(all)}かかります（${done}/${jobs.length}・残り${rest < 60000 ? '1分以内' : '約' + Math.round(rest / 60000) + '分'}）`;
      }
      const c = $('#hba-foot .sub'); if (c) c.textContent = t;
      const bs = document.getElementById('hba-barstat'); if (bs) bs.textContent = t;
    };
    showProg(0);
    for (let i = 0; i < jobs.length && !stopFlag; i++) {
      const j = jobs[i];
      try {
        const res = await j.run();
        // 承認したときは、右の本物のボタンが「承認取消」に変わったのを確かめてから完了にする
        if (j.approve && (res === 'ok' || res === 'dry')) await showApprovedCell(j.r, res);
        ok++;
        if (j.after) { if (res === 'ok') sent++; j.after(res); } else
        // 試行モードでも、画面の見た目は本番と同じにする（HRMOSには送らない）
        if ((res === 'ok' || res === 'dry') && !j.approve && j.e && hasPending(j.e)) {
          // 登録だけ：その項目だけ「登録済」にして、行は残す
          if (res === 'ok') sent++;
          markSaved(j.r, j.e);
        } else if (res === 'ok' || res === 'dry') {
          if (res === 'ok') sent++;
          rowState[j.r.workId] = 'done';
          doneNote[j.r.workId] = [summarize(j.e), j.approve ? '承認済' : '登録済'].filter(Boolean).join(' ');
          checked.delete(j.r.workId); delete edits[j.r.workId];
          if (j.approve) approvedNow.add(j.r.workId);
        }
      } catch (e) {
        ng++; rowState[j.r.workId] = 'err'; errNote[j.r.workId] = e.message;
        log(`失敗：${j.r.empNo} ${j.r.name}　${e.message}`);
        if (j.fail) j.fail(e);
      }
      busyIds.delete(j.r.workId); renderOne(j.r);
      showProg(i + 1);
      if (i < jobs.length - 1 && !stopFlag) await sleep(S.waitAfterAction);
    }
    jobs.forEach((j) => busyIds.delete(j.r.workId));
    log(`${label}：成功 ${ok} 件、失敗 ${ng} 件${stopFlag ? '（途中で停止）' : ''}`);
    running = false;
    // 修正画面から保存した場合は一覧の表示が古いままなので、失敗がなければ再読み込み
    if (!opts.quick && sent && jobs.some((j) => j.edit) && !ng && !jobQueue.length) {
      if (approving) {
        reloadAfterApprove = true;
        log('承認の処理が終わったらページを再読み込みします');
        render();
        return;
      }
      log('最新の状態を表示するためページを再読み込みします');
      await sleep(1200);
      location.reload();
      return;
    }
    render();
    runNextQueued();
  }

  /* ================= 承認予約と裏での承認 ================= */
  const LS_RSV = 'hba_rsv_' + (pageDate || 'x');
  const reserved = new Set((() => { try { return JSON.parse(localStorage.getItem(LS_RSV) || '[]'); } catch (e) { return []; } })());
  const saveRsv = () => localStorage.setItem(LS_RSV, JSON.stringify([...reserved]));
  let approving = false, approveStop = false, reloadAfterApprove = false, approveProg = '';

  function toggleReserve(r) {
    if (reserved.has(r.workId)) reserved.delete(r.workId); else reserved.add(r.workId);
    saveRsv(); renderOne(r); renderBar();
  }

  // 承認ボタンと同じ処理（PUT）を裏で送る。画面は再読み込みしない
  async function putApprove(r) {
    if (S.dryRun) { log(`試行（送っていません）：${r.empNo} ${r.name} を承認`); return 'dry'; }
    const token = document.querySelector('meta[name="csrf-token"]')?.content || '';
    const res = await fetch(new URL(r.approveHref, location.origin), {
      method: 'PUT', credentials: 'include',
      headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'text/javascript, application/javascript, */*; q=0.01' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return 'ok';
  }

  async function runApproveQueue() {
    if (approving) return;
    let targets = ROWS.filter((r) => inView(r) && reserved.has(r.workId) && r.canApprove && !r.approved && rowState[r.workId] !== 'done');
    // ②〜④の修正が残っている人は、直さずに承認してしまわないよう保留する（予約は残す）
    const held = targets.filter((r) => r.needStart || r.brk || r.endFix || r.noShow);
    held.forEach((r) => log(`保留：${r.empNo} ${r.name}（②〜④の修正が残っているため承認しません。予約は残しています）`));
    targets = targets.filter((r) => !held.includes(r));
    if (!targets.length) { log('⑤ 承認：予約された人がいません'); return; }
    approving = true; approveStop = false;
    let ok = 0, ng = 0;
    log(`⑤ 承認を開始：${targets.length}件（裏で順番に処理します。ほかの作業はそのまま続けられます）`);
    for (let i = 0; i < targets.length && !approveStop; i++) {
      const r = targets[i];
      approveProg = `承認中 ${i + 1}/${targets.length}`;
      renderBar();
      try {
        const res = await putApprove(r);
        ok++;
        if (res === 'ok' || res === 'dry') {
          rowState[r.workId] = 'done'; doneNote[r.workId] = '承認済'; approvedNow.add(r.workId);
          reserved.delete(r.workId); saveRsv();
          const span = document.getElementById(`work_${r.workId}`);
          if (span) span.innerHTML = '<span style="color:#067647">承認済</span>';
          if (res === 'ok') log(`承認：${r.empNo} ${r.name}`);
        }
      } catch (e) { ng++; rowState[r.workId] = 'err'; log(`承認に失敗：${r.empNo} ${r.name}　${e.message}`); }
      renderOne(r);
      if (i < targets.length - 1 && !approveStop) await sleep(S.waitAfterAction);
    }
    approving = false; approveProg = '';
    log(`⑤ 承認：成功 ${ok} 件、失敗 ${ng} 件${approveStop ? '（途中で停止）' : ''}`);
    if (reloadAfterApprove && !running) {
      reloadAfterApprove = false;
      log('最新の状態を表示するためページを再読み込みします');
      await sleep(1200);
      location.reload();
      return;
    }
    renderBar();
  }

  // 元の「承認」ボタンはそのまま表示する（予約は備考欄の右端のチェックで行う）
  function renderApproveCell(r) {
    const td = r.tr && r.tr.querySelector('td.cellBtn');
    if (!td) return;
    td.querySelectorAll('.hba-rsv').forEach((b) => b.remove());
    const orig = td.querySelector('a.btnApproval');
    if (orig) orig.style.display = '';
  }
  const canReserve = (r) => r.canApprove && !r.approved && rowState[r.workId] !== 'done';
  const rsvHtml = (r) => canReserve(r)
    ? `<label class="hba-r" title="${reserved.has(r.workId) ? 'もう一度押すと予約を取り消します' : r.ready ? '押すと承認を予約します' : '要確認の項目があります（予約はできます）'}">承認予約<input type="checkbox" class="hrsv ${r.ready ? '' : 'warn'}" ${reserved.has(r.workId) ? 'checked' : ''}></label>`
    : '';

  /* ================= 備考欄への埋め込み ================= */
  const inStyle = document.createElement('style');
  inStyle.textContent = `
  .hba-in{font-size:12px;line-height:1.5;text-align:left;display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:2px 0;color:#222}
  .hba-in .tg{padding:1px 6px;border-radius:3px;background:#eef4ff;color:#1d4ed8;white-space:nowrap}
  .hba-in .tg.w{background:#fef2f2;color:#b42318}
  .hba-in .tg.g{background:#ecfdf3;color:#067647}
  .hba-in .tg.n{background:#f3f4f6;color:#555}
  .hba-in .why{color:#888;white-space:nowrap}
  .hba-in input.t{width:52px;font-size:12px;padding:1px 3px;border:1px solid #cbd5e1;border-radius:3px}
  .hba-in select{font-size:12px;padding:0 2px}
  .hba-in button{font-size:12px;padding:1px 8px;border:1px solid #cbd5e1;background:#fff;border-radius:3px;cursor:pointer}
  .hba-in button.p{background:#2f6fde;color:#fff;border-color:#2f6fde}
  .hba-in label{display:inline-flex;align-items:center;gap:2px;color:#555;white-space:nowrap}
  #hba-bar{position:relative;z-index:auto;margin-left:auto !important;background:#fff;border:1px solid #d0d5dd;border-radius:6px;padding:6px 10px;margin:4px 0 8px auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:fit-content;font-size:12px;color:#222}
  #hba-bar{background:#f8fafc}
  #hba-bar .grp{padding:3px 4px 3px 8px;border-radius:14px;border:1px solid transparent}
  #hba-bar .grp button{border-radius:12px;color:#fff;border:none}
  #hba-bar .grp button:disabled{opacity:.4}
  #hba-bar .s-learn{background:#eef2f6;color:#334155;border-color:#dbe3ec}#hba-bar .grp.s-learn button{background:#64748b}
  #hba-bar .s-off{background:#f3effc;color:#5b3fa6;border-color:#e2d8f7}#hba-bar .grp.s-off button{background:#7c5cc4}
  #hba-bar .s-start{background:#eaf2ff;color:#1d4ed8;border-color:#d3e3fd}#hba-bar .grp.s-start button{background:#2f6fde}
  #hba-bar .s-brk{background:#e7f6f4;color:#0f766e;border-color:#cbece7}#hba-bar .grp.s-brk button{background:#14988a}
  #hba-bar .s-end{background:#fff3e6;color:#b45309;border-color:#fbe0c2}#hba-bar .grp.s-end button{background:#e07b16}
  #hba-bar .s-ok{background:#e9f7ef;color:#067647;border-color:#cdebd9}#hba-bar .grp.s-ok button{background:#16a34a}
  .hba-in .tg.s-off{background:#f3effc;color:#5b3fa6}
  .hba-in .tg.s-start{background:#eaf2ff;color:#1d4ed8}
  .hba-in .tg.s-brk{background:#e7f6f4;color:#0f766e}
  .hba-in .tg.s-end{background:#fff3e6;color:#b45309}
  .hba-in .tg.s-ok{background:#e9f7ef;color:#067647}
  .hba-in.wrap{display:flex;flex-wrap:nowrap;align-items:center;gap:8px}
  .hba-in .hba-l{flex:1 1 auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap;min-width:0}
  .hba-in .hba-r{flex:0 0 auto;margin-left:auto;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:11px;color:#067647;cursor:pointer;white-space:nowrap}
  .hba-in input.hrsv{appearance:none;-webkit-appearance:none;width:18px;height:18px;margin:0;border:2px solid #16a34a;border-radius:50%;background:#fff;cursor:pointer}
  .hba-in input.hrsv.warn{border-color:#d0a2a2}
  .hba-in input.hrsv:checked{background:#16a34a;box-shadow:inset 0 0 0 3px #fff;border-color:#16a34a}
  .hba-rsv{display:block;width:100%;margin:0 0 4px;padding:6px 4px;font-size:13px;border-radius:4px;border:1px solid #16a34a;background:#fff;color:#16a34a;cursor:pointer;white-space:nowrap}
  .hba-rsv.on{background:#16a34a;color:#fff}
  .hba-rsv.warn{border-color:#d0a2a2;color:#a15c5c}
  .hba-in .tg.need{box-shadow:inset 0 0 0 1px #f0a8a8}
  #hba-bar.inline{margin:0 0 0 auto !important;flex:0 0 auto}
  #hba-bar:not(.inline):not(.float){margin-top:0 !important}
  #hba-bar.float{position:fixed;left:auto;right:12px;bottom:12px;margin:0;z-index:99999;box-shadow:0 2px 10px rgba(0,0,0,.15)}
  #hba-bar .mode{padding:2px 8px;border-radius:4px;background:#fef3c7;color:#92400e;cursor:pointer;white-space:nowrap}
  #hba-bar .mode.live{background:#fee2e2;color:#991b1b}
  #hba-bar .grp{display:flex;gap:4px;align-items:center;white-space:nowrap}
  #hba-bar .sep{width:1px;height:18px;background:#e5e7eb}
  #hba-bar button{font-size:12px;padding:3px 8px;border:1px solid #cbd5e1;background:#fff;border-radius:4px;cursor:pointer;white-space:nowrap}
  #hba-bar button.p{background:#2f6fde;color:#fff;border-color:#2f6fde}
  #hba-bar button:disabled{opacity:.5;cursor:default}
  .hba-in .hchk{display:inline-flex;align-items:center;gap:3px;color:#1d4ed8;font-size:11px;cursor:pointer;white-space:nowrap}
  .hba-in input.hround{appearance:none;-webkit-appearance:none;width:15px;height:15px;margin:0;border:2px solid #2f6fde;border-radius:50%;background:#fff;cursor:pointer}
  .hba-in input.hround:checked{background:#2f6fde;border-color:#2f6fde;box-shadow:none}
  #hba-bar .grp[data-f]{cursor:pointer;padding-right:6px}
  #hba-bar .s-day{background:#fff8e1;color:#8a6100;border-color:#f3e2a6}
  #hba-bar .s-night{background:#eceefa;color:#3730a3;border-color:#d6d9f2}
  #hba-bar .s-done{background:#f1f5f4;color:#3f5f56;border-color:#d7e3df}
  #hba-days{position:absolute;top:calc(100% + 4px);z-index:100;background:#fff;border:1px solid #d0d5dd;border-radius:6px;box-shadow:0 4px 14px rgba(0,0,0,.12);min-width:210px;max-height:420px;overflow:auto;padding:4px 0;font-size:13px}
  #hba-days .dh{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 10px 6px;color:#888;border-bottom:1px solid #eef0f3}
  #hba-days .dh button{height:26px;padding:0 10px}
  #hba-days .dl{display:flex;align-items:center;gap:6px;padding:6px 10px;color:#222;text-decoration:none}
  #hba-days .dl:hover{background:#f3f6fb}
  #hba-days .dl.cur{background:#eaf2ff}
  #hba-days .dd{flex:1}
  #hba-days .cnt{display:inline-block;min-width:24px;padding:0 6px;border-radius:11px;text-align:center;font-weight:bold}
  #hba-days .cnt.w{background:#fde2e2;color:#b42318}
  #hba-days .cnt.g{background:#eef0f3;color:#555}
  #hba-days .cnt.z{visibility:hidden}
  #hba-days .col{flex:0 0 64px;text-align:center}
  #hba-days .dl.dcol{padding:4px 10px 2px;color:#888;font-size:12px}
  #hba-days .dl.dcol:hover{background:none}
  #hba-days .dz{padding:8px 10px;color:#888}
  #hba-panel #hba-days{position:static;box-shadow:none;border:none;border-bottom:1px solid #e5e7eb;border-radius:0;max-height:260px;min-width:0}
  #hba-days .dask{margin:6px 10px;padding:8px 10px;border-radius:4px;background:#fffbeb;color:#92400e;display:flex;flex-direction:column;gap:6px}
  #hba-days .dask span{display:flex;gap:6px}
  #hba-bar #hba-barstat{position:absolute;right:12px;bottom:4px;max-width:calc(100% - 24px);font-size:11px;line-height:14px;color:#888;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}
  #hba-bar .cnt{display:inline-block;min-width:22px;padding:0 6px;border-radius:11px;background:rgba(255,255,255,.75);text-align:center;font-weight:bold}
  #hba-bar .cnt.w{background:#fde2e2;color:#b42318}
  #hba-bar .grp .cnt.hot{background:#dc2626;color:#fff}
  #hba-bar .grp.f-on{box-shadow:inset 0 0 0 2px currentColor}
  /* 小さめ表示 */
  .hba-in{font-size:11px;line-height:1.35;gap:4px;padding:1px 0}
  .hba-in .hba-l{gap:4px}
  .hba-in .tg{padding:0 6px;border-radius:3px;height:22px;line-height:20px;display:inline-flex;align-items:center;box-sizing:border-box}
  .hba-in input.t{width:52px !important;font-size:12px !important;padding:0 4px !important;height:22px !important;box-sizing:border-box !important;border:1px solid #cbd5e1 !important;border-radius:3px !important;margin:0 !important}
  .hba-in select{font-size:12px !important;height:22px !important;min-width:72px !important;width:auto !important;padding:0 22px 0 6px !important;line-height:20px !important;border:1px solid #cbd5e1 !important;border-radius:3px !important;background-color:#fff !important;background-position:right 5px center !important;box-sizing:border-box !important}
  .hba-in select.hbk{min-width:170px !important}
  .hba-in button{font-size:12px !important;padding:0 10px !important;height:22px !important;line-height:20px !important;box-sizing:border-box !important;margin:0 !important}
  .hba-in label{font-size:12px;height:22px;display:inline-flex;align-items:center}
  .hba-in label.hsel{gap:3px;color:#333}
  .hba-in label.hba-r{height:auto;display:flex;flex-direction:column}
  .hba-in input.hrsv,.hba-in input.hround{flex:0 0 auto;min-width:15px;min-height:15px}
  .hba-in label.hsel input{width:14px;height:14px;margin:0}
  th .hba-head{display:flex;gap:6px;justify-content:flex-end;margin-top:4px;flex-wrap:nowrap}
  th .hba-head .hg{display:inline-flex;gap:6px}
  th .hba-head .hg-reg{margin-right:auto}
  th .hba-head button:disabled{opacity:.45;cursor:default}
  th .hba-head button.hsreg,.hba-in button.hstsave,.hba-in button.hsave{background:#fde8d2 !important;border-color:#f3b77d !important;color:#8a4508 !important}
  th .hba-head button.hsreg:hover:not(:disabled),.hba-in button.hstsave:hover:not(:disabled),.hba-in button.hsave:hover:not(:disabled){background:#fbd9b6 !important}
  th .hba-head button{font-size:12px;height:24px;padding:0 10px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-weight:normal;white-space:nowrap}
  th .hba-head button.p{background:#2f6fde;border-color:#2f6fde;color:#fff}
  .hba-in input[type=checkbox]:not(.hrsv){width:12px;height:12px;margin:0}
  .hba-in .hba-r{font-size:10px;gap:1px}
  .hba-in input.hrsv{width:15px;height:15px}
  #hba-bar{font-size:13px;padding:8px 10px;gap:8px;margin:2px 0 4px auto}
  #hba-bar .grp{display:inline-flex;align-items:center;gap:5px;padding:5px 5px 5px 12px;border-radius:18px}
  #hba-bar button{font-size:13px;padding:5px 12px;line-height:1.3}
  #hba-bar .grp button{border-radius:14px}
  #hba-bar .mode{padding:5px 10px}
  #hba-bar .sep{height:24px}
  #hba-bar .grp.s-learn{padding-left:5px}
  #hba-bar.inline{align-self:flex-end}
  #hba-bar{padding-bottom:22px}
  #hba-bar .hb-cw{position:relative;display:inline-flex}
  #hba-bar .hb-cnt{position:absolute;left:0;right:0;top:calc(100% + 3px);text-align:center;font-size:11px;line-height:14px;color:#888;white-space:nowrap}
  /* 日勤・夜勤は「全員表示」と同じ四角いボタン。選んでいる間だけ色を付ける */
  #hba-bar .grp[data-s]{background:#fff !important;color:#222 !important;border:1px solid #cbd5e1 !important;border-radius:4px !important;padding:0 12px !important;height:29px;box-sizing:border-box;gap:6px;line-height:1.3}
  #hba-bar .grp[data-s] .cnt{background:#f1f3f6;color:#333;line-height:20px}
  #hba-bar .grp[data-s].f-on{box-shadow:none}
  #hba-bar .grp[data-s]{cursor:pointer;user-select:none}
  #hba-bar .grp.s-day[data-s]:not(.f-on):hover{background:#fffcf0 !important;border-color:#e3c766 !important;color:#8a6100 !important}
  #hba-bar .grp.s-night[data-s]:not(.f-on):hover{background:#f6f7fd !important;border-color:#a9b0e6 !important;color:#3730a3 !important}
  #hba-bar .grp.s-day[data-s].f-on{background:#fff8e1 !important;color:#8a6100 !important;border-color:#e3c766 !important}
  #hba-bar .grp.s-night[data-s].f-on{background:#eceefa !important;color:#3730a3 !important;border-color:#a9b0e6 !important}
  #hba-bar .grp[data-s].f-on .cnt{background:rgba(255,255,255,.8);color:inherit}
  /* 全員表示・日勤・夜勤は同じ幅と高さにそろえる */
  #hba-bar #hb-clearf,#hba-bar .grp[data-s]{width:80px !important;height:29px !important;padding:0 8px !important;box-sizing:border-box !important;justify-content:center;text-align:center}
  /* 備考欄の部品は高さ30pxでそろえる（HRMOS側の選択欄の高さに合わせる） */
  .hba-in .tg,.hba-in input.t,.hba-in select,.hba-in button,.hba-in label.hsel,th .hba-head button{height:30px !important;line-height:28px !important;box-sizing:border-box !important;font-size:13px !important;vertical-align:middle !important}
  .hba-in .tg{padding:0 8px !important}
  .hba-in input.t{width:60px !important;padding:0 6px !important}
  .hba-in button{padding:0 12px !important}
  .hba-in select{padding:0 24px 0 8px !important}
  .hba-in select.hbk{min-width:180px !important}
  th .hba-head button{padding:0 12px !important}
  .hba-in label.hsel input{width:16px !important;height:16px !important}
  /* 小さめ表示：備考欄に収まるよう全体を詰める（HRMOS本来の列幅のまま） */
  .hba-in .tg,.hba-in input.t,.hba-in select,.hba-in button,.hba-in label.hsel,th .hba-head button{height:20px !important;line-height:18px !important;font-size:11px !important}
  .hba-in .tg{padding:0 4px !important}
  .hba-in input.t{width:44px !important;padding:0 3px !important}
  .hba-in button{padding:0 6px !important}
  .hba-in select{padding:0 14px 0 4px !important;background-position:right 2px center !important}
  .hba-in select.hbk{width:100px !important;min-width:100px !important}
  .hba-in .hc-l{min-width:0 !important}
  .hba-in .hc-c{min-width:100px !important}
  .hba-in .hc-b{gap:3px !important}
  .hba-in .hba-grid{gap:2px 3px !important}
  .hba-in .hba-act{gap:3px !important}
  .hba-in{gap:3px !important}
  .hba-in label.hsel input{width:12px !important;height:12px !important}
  .hba-in label.hsel.hsp{visibility:hidden}
  /* 狭い表示：幅に合わせて折り返し、チェックと［承認］は下の段の右に出す */
  #editGraphTable.hba-narrow td.cellMemo .hba-in{flex-wrap:wrap !important;width:auto !important;min-width:0 !important;row-gap:3px !important}
  #editGraphTable.hba-narrow td.cellMemo .hba-act{margin-left:auto}
  #editGraphTable.hba-narrow .hba-in .hc-c{min-width:0 !important}
  #editGraphTable.hba-narrow .hba-in select.hbk{width:84px !important;min-width:84px !important}
  #editGraphTable.hba-narrow .hba-in input.t{width:42px !important}
  #editGraphTable.hba-narrow th .hba-head{flex-direction:column;align-items:flex-end;margin-right:0 !important}
  #editGraphTable.hba-narrow th .hba-head .hg{margin:0 !important}
  .hba-in .hc-err{grid-column:1/-1;width:0;min-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:#b42318}
  .hba-in .tg.hbz{color:#64748b !important;background:#f1f5f9 !important}
  th .hba-head{gap:3px !important}
  th .hba-head .hg{gap:3px !important}
  th .hba-head button{padding:0 5px !important}
  #editGraphTable [data-hbc]{border-radius:3px;padding:0 4px}
  #editGraphTable div[data-hbc]{width:fit-content;margin:0 auto}
  #editGraphTable [data-hbc="hb-off"]{background:#e2d8f7 !important}
  #editGraphTable [data-hbc="hb-start"]{background:#d3e3fd !important}
  #editGraphTable [data-hbc="hb-brk"]{background:#cbece7 !important}
  #editGraphTable [data-hbc="hb-end"]{background:#fbe0c2 !important}
  #hba-edit{position:fixed;inset:0;z-index:2147483646;background:rgba(15,23,42,.35);display:flex;align-items:center;justify-content:center}
  #hba-edit .box{background:#fff;border-radius:8px;width:min(960px,calc(100vw - 32px));height:calc(100vh - 64px);display:flex;flex-direction:column;box-shadow:0 4px 18px rgba(0,0,0,.18);overflow:hidden}
  #hba-edit .hd{display:flex;align-items:center;gap:10px;padding:8px 14px;border-bottom:1px solid #e5e7eb;font-size:14px;color:#222}
  #hba-edit .hd .sub{color:#888;font-size:12px}
  #hba-edit .hd button{height:30px;padding:0 14px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:13px}
  #hba-edit iframe{flex:1;width:100%;border:0}
  #hba-edit .box{height:auto;max-height:calc(100vh - 64px);width:min(720px,calc(100vw - 32px))}
  #hba-edit .bd{padding:16px 18px;overflow:auto;font-size:14px;color:#222}
  #hba-edit .ld{color:#888;margin:8px 0}
  #hba-edit .er{color:#b42318;background:#fef2f2;padding:6px 10px;border-radius:4px;margin:10px 0 0}
  #hba-edit .pf{display:grid;grid-template-columns:max-content max-content max-content;gap:8px 12px;align-items:center}
  #hba-edit .pl{color:#555;font-size:13px}
  #hba-edit .pc{display:inline-flex;gap:6px;align-items:center}
  #hba-edit .pc label{display:inline-flex;gap:3px;align-items:center;font-size:13px;color:#444}
  #hba-edit input.pt{width:72px;height:32px;padding:0 6px;border:1px solid #cbd5e1;border-radius:4px;font-size:14px;box-sizing:border-box}
  #hba-edit input.pt.hba-bad{border-color:#e5484d;background:#fff1f1}
  #hba-edit select.ps2{height:32px;min-width:120px;border:1px solid #cbd5e1;border-radius:4px;font-size:14px;padding:0 6px}
  #hba-edit textarea.pcm{width:320px;height:56px;border:1px solid #cbd5e1;border-radius:4px;font-size:13px;padding:4px 6px;box-sizing:border-box}
  #hba-edit .pb{display:flex;gap:8px;justify-content:flex-end;margin-top:16px}
  #hba-edit .pbtn{height:34px;padding:0 18px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:14px}
  #hba-edit .pbtn.p{background:#2f6fde;border-color:#2f6fde;color:#fff}
  #hba-edit .pbtn.dk{background:#666;border-color:#666;color:#fff}
  #hba-edit .pbtn:disabled{opacity:.5;cursor:default}
  .hba-in .hba-l{flex-wrap:nowrap !important;align-items:center}
  .hba-in .hba-grid{display:grid;grid-template-columns:max-content max-content max-content;gap:4px 6px;align-items:center}
  .hba-in .hc-l,.hba-in .hc-c,.hba-in .hc-b{display:inline-flex;gap:4px;align-items:center;white-space:nowrap}
  .hba-in .hc-l{min-width:5.5em}
  .hba-in .hc-c{min-width:150px}
  .hba-in select.hbk{width:150px !important;min-width:150px !important;box-sizing:border-box}
  .hba-in .hba-act{margin-left:auto;display:inline-flex;gap:6px;align-items:center;flex:0 0 auto;align-self:center}
  /* 備考欄が狭い画面でもボタンが切れないよう、中身の幅に合わせて列を広げる（折り返さない） */
  #editGraphTable td.cellMemo .hba-in{flex-wrap:wrap !important;width:auto;min-width:0;max-width:100%;box-sizing:border-box}
  #editGraphTable th .hba-head{width:100%;max-width:100%;box-sizing:border-box}
  /* 勤怠グラフを細くしたとき、グラフの中身（px指定の棒）を同じ割合で縮めて見せる */
  #editGraphTable td.cellTimeNum .timeWrap{transform-origin:0 0}

  /* 見出しのボタンは、幅が足りなければ2段にする（登録の組が上、承認の組が下） */
  #editGraphTable th .hba-head{flex-wrap:wrap !important;row-gap:4px}
  #editGraphTable th .hba-head .hg{flex:0 0 auto}
  th .hba-head button{padding:0 8px !important}
  .hba-in input.hba-bad{border-color:#e5484d !important;background:#fff1f1 !important}
  .hba-in button.hq,.hba-in button.hq:disabled{background:#e5e7eb !important;color:#6b7280 !important;border-color:#d1d5db !important;cursor:default !important;opacity:1}
  .hba-in .tg.hopen{cursor:pointer;user-select:none}
  .hba-pen{display:flex;align-items:center;justify-content:center;gap:3px;margin:4px auto 0;padding:2px 4px;max-width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:4px;background:#fff;font-size:10px;line-height:1.2;font-weight:normal;color:#475569;cursor:pointer;text-align:left}
  .hba-pen span{white-space:normal;word-break:keep-all}
  .hba-pen input{-webkit-appearance:checkbox !important;appearance:auto !important;display:inline-block !important;position:static !important;opacity:1 !important;visibility:visible !important;width:13px !important;height:13px !important;flex:0 0 auto;margin:0 !important;clip:auto !important;pointer-events:auto !important}
  .hba-in .tg.hopen:hover{box-shadow:inset 0 0 0 1px currentColor;filter:brightness(.97)}
  `;
  document.head.appendChild(inStyle);
  toggle.style.display = 'none';

  const ckBox = (r, text = '') => `<label class="hsel"><input type="checkbox" class="hck" ${checked.has(r.workId) ? 'checked' : ''}>${text}</label>`;
  // 「選択」を付けられる行：直す内容がある、または承認できる、まだ承認していない人
  // 申請待ちでも、当日以外で直す所が残っていなければ、修正画面の［承認する］と同じ方法で承認できる
  const isWaitApprovable = (r) => !r.approved && rowState[r.workId] !== 'done' && !r.canApprove && !isTodayPage && !!r.editUrl &&
    !r.needStart && !r.noShow && !r.brk && !r.endFix && !(r.otherIssues || []).length && !r.working;
  const isSelectable = (r) => !r.approved && rowState[r.workId] !== 'done' && (hasPending(pendingEdit(r)) || r.ready || isWaitApprovable(r));
  // 要確認・入力待ちが残っていて、このまま承認してはいけない行
  const blockReason = (r) => {
    if (r.brk && r.brk.check && !brkVal(r)) return '休憩が要確認';
    if (r.endFix && !isTime(endVal(r))) return '退勤が未入力';
    if (r.otherIssues.length) return r.otherIssues[0];
    return '';
  };

  // 1項目＝1行（項目名・入力欄・ボタンの3列で縦にそろえる）
  const item = (label, ctrl = '', btn = '') => `<span class="hc-l">${label}</span><span class="hc-c">${ctrl}</span><span class="hc-b">${btn}</span>`;
  function inlineHtml(r) {
    if (rowState[r.workId] === 'done') {
      return `<span class="tg g">${esc(doneNote[r.workId] || '処理済')}</span>`;
    }
    if (r.approved) return '';
    if (r.notYet) return `<span class="tg n">出勤前 ${esc(r.notYet)}</span>`;
    // 失敗の表示は列の幅に影響させない（項目の並びを崩さない）
    const errMsg = (m) => (/Failed to fetch|NetworkError|aborted/i.test(m || '') ? '通信できませんでした（時間切れの可能性）' : (m || 'ログ参照'));
    const err = rowState[r.workId] === 'err' ? `<span class="hc-err" title="${esc(errNote[r.workId] || '')}">失敗：${esc(errMsg(errNote[r.workId]))}</span>` : '';
    const rows = [];
    const pe = pendingEdit(r);
    const pending = !!(pe.kubun || pe.brk || pe.end); // 出勤だけなら「登録」、ほかの修正もあれば「承認」
    const dn = itemDone[r.workId] || {};
    const ag = again[r.workId] || {};
    // 退勤済みの人・最初からチェックを付けた人は、項目ごとの［登録］を出さない（右側のボタンでまとめて行う）
    // 直す所が1つだけなら右側のボタンと同じ動きになるので出さない
    // ただし、手で入れる項目（退勤時刻の入力、休憩の要確認）は右側のボタンが出ないことがあるので［登録］を残す
    const needsInput = (r.endFix && !r.endFix.auto) || (r.brk && r.brk.check);
    const noReg = !startOnlyReg(r) && (finished(r) || preSel.has(r.workId) || r.noShow || (fixCount(r) <= 1 && !needsInput));
    // 登録だけの人は、最初の［登録］の左に登録用のチェックを置く
    const regSel = startOnlyReg(r) && isSelectable(r);
    let regCk = regSel;
    // 2つ目以降の［登録］の前には同じ幅の空きを置き、［登録］の位置を縦にそろえる
    const busyTxt = fixBusy[r.workId] ? `${fixBusy[r.workId].replace(/する$/, '')}中` : '';
    let busyShown = false;
    const regBtn = (h) => {
      // 小窓から送っている間は、最初の［登録］の場所に「登録中」を出す（並びは変えない）
      if (busyTxt && !noReg) { const c = regSel ? '<label class="hsel hsp"><input type="checkbox" tabindex="-1"></label>' : ''; const t = busyShown ? '' : `<span class="tg n hbz">${esc(busyTxt)}</span>`; busyShown = true; return c + t; }
      if (noReg) return ''; const c = regCk ? `<label class="hsel"><input type="checkbox" class="hckr" ${checkedReg.has(r.workId) ? 'checked' : ''}></label>` : regSel ? '<label class="hsel hsp"><input type="checkbox" tabindex="-1"></label>' : ''; regCk = false; return c + h; };
    const doneLine = (cls, label, val, step) => item(`<span class="tg ${cls}">${label}</span>`, `<span class="tg g">${esc(val)} 登録済</span>`, `<button type="button" class="hfix" data-step="${step}">修正</button>`);
    if (dn.off && !ag.off) rows.push(doneLine('s-off', '①', dn.off, 'off'));
    if (r.noShow || ag.off) {
      rows.push(item('<span class="tg s-off need" title="休み（打刻なし）">①</span>',
        `<select class="hkb">${OFF_KINDS.map((k) => `<option ${offVal(r) === k ? 'selected' : ''}>${k}</option>`).join('')}</select>${isTodayPage ? '<span class="why">当日：出勤前の可能性</span>' : ''}`,
        regBtn('<button type="button" class="hsave" data-step="off">登録</button>')));
    }
    if (dn.start && !ag.start) rows.push(doneLine('s-start', '②', dn.start, 'start'));
    if (r.needStart || ag.start) {
      const pr = r.startProp || {};
      const why = edits[r.workId] && edits[r.workId].start ? '手入力' : pr.why || '';
      rows.push(item(`<span class="tg s-start" title="出勤 ${esc(r.startReg || '空')}">②</span>`,
        `<input class="t hps" value="${esc(startVal(r))}"><span class="why">${esc(why)}</span>`,
        regBtn('<button type="button" class="hstsave">登録</button>')));
    }
    if (dn.brk && !ag.brk) rows.push(doneLine('s-brk', '③', dn.brk, 'brk'));
    if (r.brk) {
      const v = brkVal(r);
      const t = r.brk.times || ['', ''];
      if (r.brk.check) {
        // 要確認：修正画面の入力欄をこの画面の上に出して直す
        rows.push(item(`<span class="tg s-brk need" title="休憩 ${esc(r.rest || '0:00')}">③</span>`,
          `<select class="hbk">
          <option value="none" ${v === 'none' ? 'selected' : ''}>休憩なし</option>
          ${t[0] ? `<option value="full" ${v === 'full' ? 'selected' : ''}>1時間（${t[0]}〜${t[1]}）</option>` : ''}
          <option value="keep" ${v === 'keep' ? 'selected' : ''}>そのまま（確認済み）</option></select><span class="why">${esc(r.brk.why)}</span>`,
          regBtn('<button type="button" class="hsave" data-step="brk">登録</button>')));
      } else {
        rows.push(item(`<span class="tg s-brk" title="休憩 ${esc(r.rest || '0:00')}">③</span>`,
          `<select class="hbk">
          ${v === '' ? '<option value="" selected>選んでください</option>' : ''}
          <option value="keep" ${v === 'keep' ? 'selected' : ''}>そのまま（確認済み）</option>
          <option value="full" ${v === 'full' ? 'selected' : ''}>1時間${t[0] ? `（${r.brk.night ? '翌 ' : ''}${t[0]}〜${t[1]}）` : ''}</option>
          <option value="none" ${v === 'none' ? 'selected' : ''}>なし</option></select><span class="why">${esc(r.brk.why)}</span>`,
          regBtn('<button type="button" class="hsave" data-step="brk">登録</button>')));
      }
    }
    if (dn.end && !ag.end) rows.push(doneLine('s-end', '④', dn.end, 'end'));
    if (r.endFix || ag.end) {
      rows.push(item(`<span class="tg s-end ${r.endFix && !r.endFix.auto ? 'need' : ''}" title="退勤">④</span>`,
        `<input class="t hpe" placeholder="--:--" value="${esc(endVal(r))}"><span class="why">${esc(r.endFix ? r.endFix.why : '修正')}</span>`,
        regBtn('<button type="button" class="hsave" data-step="end">登録</button>')));
    }
    if (dn.fix && !fixBusy[r.workId]) rows.push(item('<span class="tg n">修正</span>', '<span class="tg g">登録済</span>', '<button type="button" class="hedit">修正</button>'));
    r.otherIssues.forEach((i) => rows.push(item(`<span class="tg w">${esc(i)}</span>`)));
    if (rows.length) {
      // 承認ボタン：直す内容が残っていても、すべて登録済でも、承認できる状態なら右端に出す
      const canGo = !fixBusy[r.workId] && (pending || r.ready || (isSelectable(r) && !blockReason(r)));
      const waitGo = !fixBusy[r.workId] && !r.canApprove && !isTodayPage && r.editUrl && !blockReason(r) && !r.needStart && !r.noShow;
      // 出勤時刻を変えるときは登録だけ（承認はしない）
      // 登録だけの人は、左の［登録］で行う。右側にはチェックだけ出す
      const regOnly = startOnlyReg(r);
      if (busyTxt && !busyShown) { busyShown = true; return `<span class="hba-grid">${err}${rows.join('')}</span><span class="hba-act"><span class="tg n hbz">${esc(busyTxt)}</span></span>`; }
      if (busyTxt) return `<span class="hba-grid">${err}${rows.join('')}</span>`;
      const act = `${isSelectable(r) && !regOnly ? ckBox(r) : ''}${regOnly ? '' : canGo && r.canApprove ? '<button type="button" class="p hsa">承認</button>' : waitGo ? '<button type="button" class="p hwa">承認</button>' : canGo ? '<button type="button" class="p hsa">承認</button>' : ''}`;
      return `<span class="hba-grid">${err}${rows.join('')}</span>${act ? `<span class="hba-act">${act}</span>` : ''}`;
    }
    if (r.ready) return `<span class="hba-grid">${err}${item('<span class="tg s-ok">⑤ 承認できます</span>')}</span><span class="hba-act">${ckBox(r)}<button type="button" class="p hsa">承認</button></span>`;
    if (r.working) return `<span class="tg n">勤務中</span>`;
    // 申請待ち：当日以外は、修正画面の［承認する］と同じ方法で承認できる
    if (!r.canApprove) return !isTodayPage && r.editUrl
      ? `<span class="hba-grid">${err}${item('<span class="tg n">申請待ち</span>')}</span><span class="hba-act">${isSelectable(r) ? ckBox(r) : ''}<button type="button" class="p hwa">承認</button></span>`
      : `<span class="tg n">申請待ち</span>`;
    return err;
  }

  // 備考の見出しに「全て選択」「選択を承認」を置く
  // ページ全体の縮小（ブラウザの拡大縮小と同じ見え方）。PCごとに覚える
  // 表示の大きさ：設定で「自動」なら、入りきらないときだけ1回で必要な分だけ縮小する（80%より小さくしない）
  let zoomTried = false;
  // 自動の縮小はやめた（備考欄の幅を中身に合わせるため）。設定で選んだときだけ縮小する
  let pageZoom = (S.zoomMode && S.zoomMode !== 'auto') ? Number(S.zoomMode) : 1;
  if (pageZoom === 1) localStorage.removeItem('hba_zoom');
  const setZoom = (z) => {
    pageZoom = z;
    document.documentElement.style.zoom = z < 1 ? String(z) : '';
    localStorage.setItem('hba_zoom', String(z));
  };
  if (pageZoom < 1) setZoom(pageZoom);
  function renderHead() {
    const table = document.getElementById('editGraphTable');
    if (!table) return;
    // 備考の見出しに印を付ける（表を広げたとき、備考欄に幅を回すため）
    [...table.querySelectorAll('th')].filter((h) => norm(h.textContent).startsWith('備考')).forEach((h) => h.classList.add('hba-memo-th'));
    // 日付の見出しに「鉛筆ポップアップ」のチェックを置く
    const dth = [...table.querySelectorAll('th')].find((h) => norm(h.textContent).startsWith('日付'));
    if (dth && !dth.querySelector('.hba-pen')) {
      const lb = document.createElement('label');
      lb.className = 'hba-pen';
      lb.innerHTML = '<input type="checkbox"><span>鉛筆窓</span>';
      // 日付の文字の下に、枠付きで置く
      dth.appendChild(lb);
      const cb = lb.querySelector('input');
      cb.checked = !!S.penPopup;
      cb.onchange = () => { S.penPopup = cb.checked; saveSettings(); };
    }
    const th = [...table.querySelectorAll('th')].find((h) => norm(h.textContent).startsWith('備考'));
    if (!th) return;
    let box = th.querySelector('.hba-head');
    if (!box || !box.querySelector('.hg-reg')) {
      if (box) box.remove();
      box = document.createElement('div');
      box.className = 'hba-head';
      box.innerHTML = '<span class="hg hg-reg"><button type="button" class="hsall-r">全て選択</button><button type="button" class="p hsreg">選択を登録</button></span>' +
        '<span class="hg hg-app"><button type="button" class="hsall">全て選択</button><button type="button" class="p hsapp">選択を承認</button></span>';
      th.appendChild(box);
    }
    // 登録だけの人（左の［登録］）と、承認する人（右の［承認］）で、チェックも全て選択も分ける
    const vis = ROWS.filter((r) => r.live && r.tr && r.tr.style.display !== 'none' && isSelectable(r));
    const visR = vis.filter((r) => startOnlyReg(r)), visA = vis.filter((r) => !startOnlyReg(r));
    const allA = visA.length && visA.every((r) => checked.has(r.workId));
    const allR = visR.length && visR.every((r) => checkedReg.has(r.workId));
    const sa = box.querySelector('.hsall'), sr = box.querySelector('.hsall-r');
    sa.textContent = allA ? '選択解除' : '全て選択'; sa.disabled = !visA.length;
    sa.onclick = () => { visA.forEach((r) => (allA ? checked.delete(r.workId) : checked.add(r.workId))); render(); };
    sr.textContent = allR ? '選択解除' : '全て選択'; sr.disabled = !visR.length;
    sr.onclick = () => { visR.forEach((r) => (allR ? checkedReg.delete(r.workId) : checkedReg.add(r.workId))); render(); };
    const ap = box.querySelector('.hsapp'), rg = box.querySelector('.hsreg');
    // 右の組は行の右側の［承認］の右端に、左の組は行の左の［登録］の右端にそろえる
    requestAnimationFrame(() => {
      const shown = (sel) => [...document.querySelectorAll(sel)].filter((a) => a.offsetParent);
      // 備考欄の幅を、中身（番号・入力欄・［登録］・チェック・［承認］）が横一列に並ぶ幅に合わせる。勤怠グラフはその分だけ細くなる
      {
        let w = 0;
        shown('#editGraphTable td.cellMemo .hba-in').forEach((x) => {
          const gr = x.querySelector('.hba-grid'), ac = x.querySelector('.hba-act');
          const cw = (gr ? gr.scrollWidth : 0) + (ac ? ac.scrollWidth + 12 : 0);
          if (cw > w) w = cw;
        });
        const g0 = box.querySelector('.hg-reg'), g1 = box.querySelector('.hg-app');
        const hw = (g0 ? g0.scrollWidth : 0) + (g1 ? g1.scrollWidth : 0) + 12;
        const pad = (parseFloat(getComputedStyle(th).paddingLeft) || 0) + (parseFloat(getComputedStyle(th).paddingRight) || 0) + 8;
        const want = Math.ceil(Math.max(w, hw, 160) + pad);
        // HRMOSの表は横幅をpxで決めている（table-layout:fixed）。備考欄を want に広げ、その分だけ勤怠グラフ（24列）を細くして、表の横幅は画面に収める
        const T = document.getElementById('editGraphTable');
        const gth = T && T.querySelector('th.cell24');
        const hours = T ? [...T.querySelectorAll('th.cellNum')] : [];
        if (T && gth && hours.length) {
          const wrapBox = T.closest('.scroll-box') || T.parentElement;
          const room = (wrapBox ? wrapBox.clientWidth : window.innerWidth) - 2;
          const head = [...gth.parentElement.children].filter((h) => h !== gth && h !== th && getComputedStyle(h).display !== 'none');
          const others = head.reduce((n, h) => n + h.getBoundingClientRect().width, 0);
          const G0 = 672;
          const G = Math.max(24 * 14, Math.min(G0, Math.floor(room - others - want)));
          const k = G / G0;
          if (Math.abs((parseFloat(th.style.width) || 0) - want) > 2 || Math.abs(gth.getBoundingClientRect().width - G) > 2) {
            th.style.width = th.style.minWidth = `${want}px`;
            document.querySelectorAll('#editGraphTable td.cellMemo').forEach((td) => (td.style.minWidth = ''));
            gth.style.width = `${G}px`;
            hours.forEach((h) => { h.style.width = `${(G / hours.length).toFixed(2)}px`; h.style.fontSize = k < 0.8 ? '11px' : ''; h.style.padding = k < 0.8 ? '0' : ''; });
            T.querySelectorAll('td.cellTimeNum .timeWrap').forEach((d) => (d.style.transform = k < 1 ? `scaleX(${k.toFixed(4)})` : ''));
            T.style.width = `${Math.ceil(others + G + want)}px`;
            // 画面上に固定される見出し（HRMOSが別の表で作っている）も同じ幅にそろえる
            document.querySelectorAll('table').forEach((t2) => {
              if (t2 === T || !t2.querySelector('th.cell24') || !t2.querySelector('th.cellMemo')) return;
              t2.style.width = T.style.width;
              t2.querySelector('th.cell24').style.width = `${G}px`;
              t2.querySelectorAll('th.cellNum').forEach((h) => { h.style.width = `${(G / hours.length).toFixed(2)}px`; h.style.fontSize = k < 0.8 ? '11px' : ''; h.style.padding = k < 0.8 ? '0' : ''; });
              const m2 = t2.querySelector('th.cellMemo'); m2.style.width = m2.style.minWidth = `${want}px`;
            });
          }
        }
      }
      let need = 0;
      shown('#editGraphTable td.cellMemo .hba-in').forEach((x) => {
        const td = x.closest('td');
        const edge = td.getBoundingClientRect().right - (parseFloat(getComputedStyle(td).paddingRight) || 0);
        let right = 0;
        x.querySelectorAll('button, input, select, label, .tg').forEach((c) => { const rr = c.getBoundingClientRect().right; if (rr > right) right = rr; });
        // 備考欄に入りきらず、チェックと［承認］が下の段に回った行も「足りない」とみなす
        const ac = x.querySelector('.hba-act'), gr = x.querySelector('.hba-grid');
        const wrapped = ac && gr && ac.offsetTop > gr.offsetTop + 2 ? ac.offsetWidth + 8 : 0;
        const over = Math.max(right - edge, x.scrollWidth - x.clientWidth, wrapped);
        if (over > need) need = over;
      });
      // 画面が狭くて入りきらないPCでは、ページ全体を少しずつ縮小して、同じ並びのまま収める（縮小率はこのPCに覚える）
      if (false && need > 1 && !zoomTried && (S.zoomMode || 'auto') === 'auto' && pageZoom > 0.8) {
        zoomTried = true;
        const w = th.getBoundingClientRect().width || 1;
        const z = Math.max(0.8, Math.floor(pageZoom * (w / (w + need + 12)) * 100) / 100);
        setZoom(z); requestAnimationFrame(() => renderHead()); return;
      }
      // 80%まで縮めても入りきらないPCは、チェックと［承認］を項目の下の段に折り返す
      const tbl = document.getElementById('editGraphTable');
      if (need > 1 && tbl && !tbl.classList.contains('hba-narrow')) { tbl.classList.add('hba-narrow'); requestAnimationFrame(() => renderHead()); return; }
      // 合わせる相手のボタンがないときは寄せない。見出しの枠からはみ出さないよう上限も付ける
      const act = shown('#editGraphTable .hba-act button')[0];
      const g = box.querySelector('.hg-reg'), ga = box.querySelector('.hg-app');
      const room = () => Math.max(0, (th.clientWidth - 16) - g.offsetWidth - ga.offsetWidth - 6);
      // 1段に入らないときは2段にして、どちらの組も右に寄せる
      if ((th.clientWidth - 16) < g.offsetWidth + ga.offsetWidth + 6) { g.style.marginRight = '0'; g.style.marginLeft = 'auto'; box.style.marginRight = '0'; return; }
      g.style.marginRight = '';
      let mr = 0;
      if (act) {
        const cur = parseFloat(box.style.marginRight) || 0;
        mr = Math.max(0, cur + (box.getBoundingClientRect().right - act.getBoundingClientRect().right));
      }
      mr = Math.min(mr, room());
      box.style.marginRight = `${mr}px`;
      const rb = shown('#editGraphTable .hc-b button.hstsave, #editGraphTable .hc-b button.hsave')[0];
      let ml = 0;
      if (rb) {
        const cur = parseFloat(g.style.marginLeft) || 0;
        ml = Math.max(0, cur + (rb.getBoundingClientRect().right - g.getBoundingClientRect().right));
      }
      g.style.marginLeft = `${Math.min(ml, Math.max(0, room() - mr))}px`;
    });
    const nr = visR.filter((r) => checkedReg.has(r.workId)).length;
    const na = visA.filter((r) => checked.has(r.workId)).length;
    rg.textContent = '選択を登録';
    rg.disabled = !nr || running;
    rg.onclick = () => registerSelected();
    ap.textContent = '選択を承認';
    ap.disabled = !na || running;
    ap.onclick = () => approveSelected();
  }
  function registerSelected() {
    const jobs = ROWS.filter((r) => inView(r) && checkedReg.has(r.workId) && isSelectable(r) && startOnlyReg(r)).map((r) => stepJob(r, null, false)).filter(Boolean);
    runJobs(jobs, '選択を登録');
  }
  function approveSelected() {
    const jobs = [];
    ROWS.filter((r) => inView(r) && checked.has(r.workId) && isSelectable(r)).forEach((r) => {
      const why = blockReason(r);
      if (why) { log(`保留：${r.empNo} ${r.name}（${why}）`); return; }
      const pe = pendingEdit(r);
      if (startOnlyReg(r)) return; // 登録だけの人は［選択を登録］で行う
      if (hasPending(pe)) { const ap = true; if (r.editUrl) jobs.push({ r, edit: true, approve: ap, e: pe, run: () => submitEdit(r, pe, ap) }); }
      else if (r.ready) jobs.push({ r, approve: true, run: () => putApprove(r) });
      else if (isWaitApprovable(r)) jobs.push({ r, edit: true, approve: true, e: {}, run: () => submitEdit(r, {}, true) });
    });
    runJobs(jobs, '選択を承認');
  }

  function renderInline() {
    // 対象外の人の行は備考欄に何も出さない（空の枠だけ置いて、書き直しの対象にしない）
    mgrTrs.forEach((tr) => {
      const td = tr.querySelector('td.cellMemo');
      if (!td) return;
      let box = td.querySelector('.hba-in');
      if (!box) { box = document.createElement('div'); box.className = 'hba-in'; td.appendChild(box); }
      box.className = 'hba-in'; box.innerHTML = '';
    });
    ROWS.filter((r) => r.live && r.tr).forEach((r) => {
      const td = r.tr.querySelector('td.cellMemo');
      if (!td) return;
      let box = td.querySelector('.hba-in');
      if (!box) { box = document.createElement('div'); box.className = 'hba-in'; td.appendChild(box); }
      const right = '';
      box.classList.add('wrap');
      box.innerHTML = `<div class="hba-l">${inlineHtml(r)}</div>${right}`;
      fixButtons(box);
      // 予約中は、押したボタンをグレーにして残す（押せない）
      // 送信中・送信待ちの間も、文字はそのままでグレーにして残す
      const qa = queuedIds.has(r.workId) ? queuedIds.get(r.workId) : busyIds.has(r.workId) ? busyIds.get(r.workId) : null;
      if (qa !== null) {
        box.querySelectorAll(qa ? '.hsa, .hwa' : '.hsave, .hstsave, .hsa').forEach((b) => { b.classList.add('hq'); b.disabled = true; });
      }
      // 説明文は画面に出さず、直前の項目にマウスを乗せたときの表示に回す
      box.querySelectorAll('.why').forEach((w) => {
        const t = w.textContent.trim();
        const prev = w.previousElementSibling;
        if (t && prev && !prev.title) prev.title = t;
        w.remove();
      });
      renderApproveCell(r);
      if (box.querySelector('.hrsv')) box.querySelector('.hrsv').onchange = () => toggleReserve(r);
      const q = (c) => box.querySelector(c);
      const id = r.workId;
      const ed = () => (edits[id] = edits[id] || {});
      const refresh = () => { const cur = ROWS.find((x) => x.workId === id) || r; computeSteps(cur); renderInline1(cur); renderBar(); renderHead(); };
      // 入力欄の確定（フォーカスが外れたとき）は、押したボタンの動きを邪魔しないよう少し遅らせて書き直す
      const refreshLater = () => setTimeout(() => { if (!running) refresh(); }, 250);
      if (q('.hck')) q('.hck').onchange = (ev) => { ev.target.checked ? checked.add(id) : checked.delete(id); renderBar(); renderHead(); };
      if (q('.hckr')) q('.hckr').onchange = (ev) => { ev.target.checked ? checkedReg.add(id) : checkedReg.delete(id); renderHead(); };
      if (q('.hkb')) q('.hkb').onchange = (ev) => { ed().kubun = ev.target.value; };
      if (q('.hps')) q('.hps').onchange = (ev) => { ev.target.value = fixTime(ev.target.value); ed().start = ev.target.value; checked.add(id); refreshLater(); };
      if (q('.hsc')) q('.hsc').onchange = (ev) => { ev.target.checked ? chkStart.add(id) : chkStart.delete(id); renderBar(); };
      if (q('.hbk')) q('.hbk').onchange = (ev) => { ed().brk = ev.target.value; checked.add(id); refresh(); };
      box.querySelectorAll('.hedit').forEach((b) => (b.onclick = () => openEdit(r)));
      // 左の項目名（① 休み〜⑤ など）を押すと修正画面を開く
      if (r.editUrl) box.querySelectorAll('.hc-l .tg').forEach((t) => { t.classList.add('hopen'); if (!t.title) t.title = '押すと修正画面を開きます'; t.onclick = () => openEdit(r); });
      // ［修正］：登録済の項目をもう一度入力できるようにする（今の値を入れておく）
      box.querySelectorAll('.hfix').forEach((b) => (b.onclick = () => {
        const st = b.dataset.step, dn = itemDone[id] || {};
        (again[id] = again[id] || {})[st] = true;
        if (st === 'start') ed().start = dn.start;
        if (st === 'end') ed().end = dn.end;
        if (st === 'off') ed().kubun = dn.off;
        if (st === 'brk') ed().brk = /^1時間/.test(dn.brk || '') ? 'full' : 'none';
        refresh();
      }));
      if (q('.hkeep')) q('.hkeep').onclick = () => { ed().brk = 'keep'; checked.add(id); refresh(); renderHead(); };
      if (q('.hpe')) q('.hpe').onchange = (ev) => { ev.target.value = fixTime(ev.target.value); ed().end = ev.target.value; checked.add(id); refreshLater(); };
      // 入力欄でEnterを押しても、HRMOSの一覧のフォームが送られないようにする
      box.querySelectorAll('input').forEach((inp) => inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); } }));
      const bad = (sel) => { const inp = box.querySelector(sel); if (inp) { inp.classList.add('hba-bad'); inp.focus(); setTimeout(() => inp.classList.remove('hba-bad'), 1500); } };
      const one = (job, label, badSel) => { if (!job) { if (badSel) bad(badSel); return; } runJobs([job], label, { quick: true }); };
      box.querySelectorAll('.hsave').forEach((b) => { const st = b.dataset.step; b.onclick = () => one(stepJob(r, st, false), { off: '休みの区分変更', brk: '休憩の保存', end: '退勤の保存' }[st] || '保存', st === 'end' ? '.hpe' : st === 'brk' ? '.hbk' : null); });
      box.querySelectorAll('.hstsave').forEach((b) => (b.onclick = () => one(stepJob(r, 'start', false), '出勤時刻の保存', '.hps')));
      if (q('.hsa')) q('.hsa').onclick = () => (startOnlyReg(r) ? one(stepJob(r, null, false), '保存') : one(r.ready && !hasPending(pendingEdit(r)) ? { r, approve: true, run: () => putApprove(r) } : stepJob(r, null, true), r.ready && !hasPending(pendingEdit(r)) ? '承認' : '保存・承認'));
      if (q('.happ')) q('.happ').onclick = () => one({ r, approve: true, run: () => clickApprove(r) }, '承認');
      if (q('.hwa')) q('.hwa').onclick = () => one({ r, edit: true, approve: true, e: {}, run: () => submitEdit(r, {}, true) }, '承認');
    });
  }
  // 修正画面の入力欄を、一覧の上のポップアップに再現して登録・承認する
  // （HRMOSの修正画面を枠で開くと画面全体が切り替わってしまうため、入力欄だけを取り出して使う）
  const EDIT_ROWS = [
    ['出勤・退勤', 'work[start_at_str]', 'next_day_start', 'work[end_at_str]', 'next_day_end'],
    ['休憩1', 'work[break_1_start_at_str]', 'next_day_break_1_start', 'work[break_1_end_at_str]', 'next_day_break_1_end'],
    ['休憩2', 'work[break_2_start_at_str]', 'next_day_break_2_start', 'work[break_2_end_at_str]', 'next_day_break_2_end'],
    ['休憩（追加）', 'breaks[0][start_at_str]', 'breaks[0][next_day_start]', 'breaks[0][end_at_str]', 'breaks[0][next_day_end]'],
  ];
  // 鉛筆ポップアップ：チェックが入っているときは、鉛筆を押すと修正画面を小窓で開く
  document.addEventListener('click', (ev) => {
    if (!S.penPopup || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const a = ev.target.closest && ev.target.closest('#editGraphTable td.cellDate a[href*="/edit/"]');
    if (!a) return;
    const tr = a.closest('tr');
    const r = ROWS.find((x) => x.tr === tr && x.editUrl);
    if (!r) return;
    ev.preventDefault(); ev.stopPropagation();
    openEdit(r);
  }, true);
  async function openEdit(r) {
    if (!r.editUrl) { log(`対象外：${r.empNo} ${r.name}（修正リンクなし）`); return; }
    document.getElementById('hba-edit')?.remove();
    const ov = document.createElement('div');
    ov.id = 'hba-edit';
    ov.innerHTML = `<div class="box"><div class="hd"><b>${esc(r.empNo)} ${esc(r.name)}</b><span class="sub">打刻 ${esc(r.startPunch || '-')}〜${esc(r.endPunch || '-')}　休憩 ${esc(r.rest || '0:00')}</span><span style="flex:1"></span><button type="button" class="x">戻る</button></div><div class="bd"><p class="ld">読み込み中…</p></div></div>`;
    document.body.appendChild(ov);
    const key = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { ov.remove(); document.removeEventListener('keydown', key); };
    document.addEventListener('keydown', key);
    ov.onclick = (e) => { if (e.target === ov) close(); };
    ov.querySelector('.x').onclick = close;
    const bd = ov.querySelector('.bd');

    let form;
    try {
      const res = await fetch(r.editUrl, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      form = new DOMParser().parseFromString(await res.text(), 'text/html').getElementById('work_form');
      if (!form) throw new Error('修正フォームが見つかりません');
    } catch (e) { bd.innerHTML = `<p class="er">修正画面を読み込めませんでした（${esc(e.message)}）</p>`; return; }

    const f = (n) => form.querySelector(`[name="${CSS.escape(n)}"]`);
    // 「翌日」チェックをオンにしたときに対の隠し欄へ入れる値（読み込んだフォームから推測。なければ 1）
    const onVal = (() => {
      for (const c of form.querySelectorAll('input[type=checkbox][name^="next_day"]')) {
        const h = f(`work[${c.name}]`);
        if (c.checked && h && h.value) return h.value;
      }
      return '1';
    })();
    const seg = form.querySelector('#work_segment_id');
    const cell = (name, nextName) => {
      const inp = f(name);
      if (!inp) return '<span></span>';
      const nx = nextName && f(nextName);
      return `<span class="pc"><input type="text" class="pt" data-n="${esc(name)}" value="${esc(inp.value)}" placeholder="--:--">${nx ? `<label><input type="checkbox" data-c="${esc(nextName)}" ${nx.checked ? 'checked' : ''}>翌日</label>` : ''}</span>`;
    };
    bd.innerHTML = `
      <div class="pf">
        ${seg ? `<span class="pl">勤務区分</span><span class="pc"><select class="ps2">${[...seg.options].map((o) => `<option value="${esc(o.value)}" ${o.selected ? 'selected' : ''}>${esc(o.textContent.trim())}</option>`).join('')}</select></span><span></span>` : ''}
        ${EDIT_ROWS.filter((d) => f(d[1])).map((d) => `<span class="pl">${d[0]}</span>${cell(d[1], d[2])}${cell(d[3], d[4])}`).join('')}
        ${f('work[comment]') ? `<span class="pl">コメント</span><span class="pc" style="grid-column:span 2"><textarea class="pcm">${esc(f('work[comment]').value)}</textarea></span>` : ''}
      </div>
      <p class="er" hidden></p>
      <div class="pb"><button type="button" class="pbtn back">戻る</button>${form.querySelector('#submit_button') ? '<button type="button" class="pbtn p reg">登録する</button>' : ''}${form.querySelector('#reverted_button') ? '<button type="button" class="pbtn dk rev">差し戻す</button>' : ''}${form.querySelector('#approved_button') ? '<button type="button" class="pbtn p app">承認する</button>' : ''}</div>`;
    bd.querySelectorAll('input.pt').forEach((i) => {
      i.addEventListener('change', () => { i.value = fixTime(i.value); });
      i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault(); });
    });

    // mode：'add'（登録する）｜'reverted'（差し戻す）｜'approved'（承認する）。HRMOSの修正画面の3つのボタンと同じ
    const submit = async (mode) => {
      const approve = mode === 'approved';
      const er = bd.querySelector('.er');
      er.hidden = true;
      const fd = new FormData(form);
      const changes = [];
      if (seg) {
        const v = bd.querySelector('.ps2').value;
        if (v !== seg.value) changes.push(`区分 ${txt(seg.selectedOptions[0])}→${txt(bd.querySelector('.ps2').selectedOptions[0])}`);
        fd.set('work[segment_id]', v);
      }
      let extraUsed = false;
      bd.querySelectorAll('input.pt').forEach((i) => {
        const n = i.dataset.n, v = i.value.trim();
        if (v && !isTime(v)) { i.classList.add('hba-bad'); }
        // 休憩（追加）はHRMOSでは使うまで無効の欄。空のままなら送らない
        if (f(n).disabled) { if (!v) return; extraUsed = true; }
        if ((f(n).value || '') !== v) changes.push(`${n.replace(/^work\[|\]$|_at_str/g, '')} ${f(n).value || '空'}→${v || '空'}`);
        fd.set(n, v);
      });
      // 休憩（追加）を使うときは、HRMOSが「＋」で欄を足したときと同じ付属の値も送る
      if (extraUsed) ['breaks[0][id]', 'breaks[0][idx]', 'breaks[0][auto]'].forEach((n) => { const h = f(n); if (h && !fd.has(n)) fd.set(n, h.value); });
      if (bd.querySelector('input.pt.hba-bad')) { er.textContent = '時刻は 08:00 の形で入れてください'; er.hidden = false; return; }
      bd.querySelectorAll('input[data-c]').forEach((c) => {
        const n = c.dataset.c;
        const orig = f(n);
        if (orig && orig.disabled && !extraUsed) return; // 使っていない休憩（追加）の「翌日」は送らない
        if (orig && !orig.disabled && orig.checked === c.checked) return; // 変えていない「翌日」は、HRMOSの元の値のまま送る
        if (c.checked) fd.set(n, orig && orig.value ? orig.value : '1'); else fd.delete(n);
        const h = f(`work[${n}]`);
        if (h) fd.set(`work[${n}]`, c.checked ? onVal : '0'); // チェックなしは HRMOS と同じく 0
      });
      if (bd.querySelector('.pcm')) fd.set('work[comment]', bd.querySelector('.pcm').value);
      // 「休日」の印：休みの区分なら true（時刻の「翌日」は空）、それ以外は false
      if (seg && fd.has('holiday')) {
        const hol = /休/.test(txt(bd.querySelector('.ps2').selectedOptions[0]));
        fd.set('holiday', hol ? 'true' : 'false');
        if (hol) ['start', 'end', 'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end'].forEach((k) => { fd.delete(`next_day_${k}`); if (fd.has(`work[next_day_${k}]`)) fd.set(`work[next_day_${k}]`, ''); });
      }
      const BTN = { add: ['#submit_button', '登録する'], reverted: ['#reverted_button', '差し戻す'], approved: ['#approved_button', '承認する'] }[mode];
      const btn = form.querySelector(BTN[0]);
      if (!btn) { er.textContent = `「${BTN[1]}」ボタンがありません`; er.hidden = false; return; }
      fd.append(btn.name, btn.value);
      const label = `${r.empNo} ${r.name}：${changes.join('、') || '変更なし'}${mode === 'add' ? '' : '＋' + BTN[1]}`;
      // 送るのは裏で行い、小窓はすぐ閉じる（行には「登録中」を出し、終わったら結果に変える）
      const nv = (n) => { const i = bd.querySelector(`input.pt[data-n="${n}"]`); return i ? i.value.trim() : ''; };
      const vals = { start: nv('work[start_at_str]'), end: nv('work[end_at_str]') };
      // 何を登録したか（行に「② 09:00 登録済」のように出すため）
      const ov = (n) => { const o = f(n); return o && !o.disabled ? (o.value || '').trim() : ''; };
      const done2 = {};
      if (seg && bd.querySelector('.ps2').value !== seg.value) done2.off = txt(bd.querySelector('.ps2').selectedOptions[0]);
      if (fixTime(vals.start) !== fixTime(ov('work[start_at_str]'))) done2.start = vals.start || '空';
      if (fixTime(vals.end) !== fixTime(ov('work[end_at_str]'))) done2.end = vals.end || '空';
      const b1s = nv('work[break_1_start_at_str]'), b1e = nv('work[break_1_end_at_str]');
      if (fixTime(b1s) !== fixTime(ov('work[break_1_start_at_str]')) || fixTime(b1e) !== fixTime(ov('work[break_1_end_at_str]'))) done2.brk = b1s && b1e ? `${b1s}〜${b1e}` : 'なし';
      fixBusy[r.workId] = BTN[1];
      delete errNote[r.workId];
      close();
      runJobs([{
        r, edit: true, approve, e: {},
        run: async () => {
          if (S.dryRun) { log(`試行（送っていません）：${label}`); return 'dry'; }
          let res2;
          try {
            res2 = await fetch(new URL(form.getAttribute('action'), location.origin), { method: 'POST', body: fd, credentials: 'include', redirect: 'manual' });
          } catch (er) {
            // 通信エラーでも保存されていることがあるので、修正画面を読み直して確かめる
            if (er.name !== 'TypeError' && er.name !== 'AbortError') throw er;
            log(`${r.empNo} ${r.name}：送信の応答がないので、保存されたか確かめます`);
            await sleep(3000);
            res2 = new Response('', { status: 200 });
          }
          await confirmSaved(r, fd, res2, mode !== 'add');
          log(`完了：${label}`);
          return 'ok';
        },
        after: () => {
          delete fixBusy[r.workId];
          if (mode === 'add') {
            // 登録だけ：行は閉じずに、登録した項目ごとに「② 09:00 登録済［修正］」を出す（何も変えていなければ「修正 登録済」）
            const d = (itemDone[r.workId] = itemDone[r.workId] || {});
            const ag = (again[r.workId] = again[r.workId] || {});
            Object.keys(done2).forEach((k) => { d[k] = done2[k]; delete ag[k]; if (edits[r.workId]) delete edits[r.workId][k === 'off' ? 'kubun' : k]; });
            if (!Object.keys(done2).length) d.fix = true;
            patchRow(r, vals);
            savedNow.add(r.workId);
            return;
          }
          rowState[r.workId] = 'done';
          doneNote[r.workId] = approve ? '修正 承認済' : '差し戻し済';
          checked.delete(r.workId); delete edits[r.workId];
          if (approve) approvedNow.add(r.workId);
          else { const sp = document.getElementById(`work_${r.workId}`); if (sp) sp.innerHTML = '<span>差し戻し</span>'; }
        },
        fail: () => { delete fixBusy[r.workId]; },
      }], `修正画面から${BTN[1]}`, { quick: true });
      renderOne(r);
    };
    const on = (c, fn) => { const b = bd.querySelector(c); if (b) b.onclick = fn; };
    on('.reg', () => submit('add'));
    on('.rev', () => submit('reverted'));
    on('.app', () => submit('approved'));
    // 勤務区分を休みに変えたら、HRMOSの画面と同じく時刻・休憩を空にする
    const segSel = bd.querySelector('.ps2');
    const isHolidayOpt = () => segSel && /休/.test(txt(segSel.selectedOptions[0]));
    if (segSel) segSel.addEventListener('change', () => {
      if (!isHolidayOpt()) return;
      bd.querySelectorAll('input.pt').forEach((i) => (i.value = ''));
      bd.querySelectorAll('input[data-c]').forEach((c) => (c.checked = false));
    });
    bd.querySelector('.back').onclick = close;
  }
  const renderOne = (r) => renderInline1(r);
  const renderInline1 = (r) => { const keep = ROWS; ROWS = [r]; renderInline(); ROWS = keep; };

  // 画面下のバー（まとめて処理）
  const bar = document.createElement('div');
  bar.id = 'hba-bar';
  document.body.appendChild(bar);
  // 表のすぐ上（赤い注意書きと表の間）に置く。表が見つからないときは画面右下に浮かせる
  function placeBar() {
    const t = document.getElementById('editGraphTable');
    if (!t) { bar.classList.add('float'); if (!bar.parentNode) document.body.appendChild(bar); return; }
    const fx = document.getElementById('fixedTable');
    const anchor = fx && fx.parentNode === t.parentNode ? fx : t;
    bar.classList.remove('float');
    // 表の上にある赤い注意書きの行が見つかれば、その行の右端に並べる
    const msg = findMsgLine(anchor);
    if (msg) {
      if (bar.parentNode !== msg) {
        msg.style.display = 'flex';
        msg.style.alignItems = 'center';
        msg.style.gap = '6px 12px';
        msg.style.flexWrap = 'wrap'; // 幅が足りないときは注意書きを1行のまま、帯を次の行の右端へ
        // 帯の上に空きが出ないよう、注意書きの行の上の余白を詰める
        msg.style.marginTop = '4px';
        msg.style.paddingTop = '0';
        msg.appendChild(bar);
      }
      bar.classList.add('inline');
      return;
    }
    bar.classList.remove('inline');
    if (bar.nextSibling !== anchor) anchor.parentNode.insertBefore(bar, anchor);
  }
  // 表の上にある赤い文字の注意書き（例：「…に出勤時刻が入力されています。」）の行を探す
  const isRed = (el) => {
    const m = getComputedStyle(el).color.match(/\d+/g);
    return m && +m[0] > 150 && +m[1] < 110 && +m[2] < 110;
  };
  function findMsgLine(anchor) {
    if (bar.parentNode && bar.classList.contains('inline') && bar.parentNode.isConnected) return bar.parentNode;
    let node = anchor;
    for (let up = 0; up < 3 && node && node !== document.body; up++, node = node.parentElement) {
      let el = node.previousElementSibling;
      for (let i = 0; el && i < 5; i++, el = el.previousElementSibling) {
        if (el === bar || el.offsetHeight === 0) continue;
        if (el.querySelector('table, select, input, form')) return null;
        const text = (el.textContent || '').trim();
        if (!text || text.length > 200) continue;
        // 要素そのもの、または中の文字が赤ければ注意書きとみなす
        const red = isRed(el) || [...el.querySelectorAll('*')].some((c) => (c.textContent || '').trim() && isRed(c));
        if (red) return el;
      }
    }
    return null;
  }
  let rowFilter = null;
  let shiftFilter = null;  // 'day'｜'night'：手順の絞り込みと重ねて使う
  // 日またぎ（退勤が出勤より前の時刻）、または17時以降に始業する人を夜勤とみなす
  const isNight = (r) => {
    const s = r.startReg || r.startPunch, e = r.endReg || r.endPunch;
    if (r.endNext) return true;
    if (isTime(s) && isTime(e) && toMin(e) <= toMin(s)) return true;
    return isTime(s) && toMin(s) >= 17 * 60;
  };
  const SHIFT_FN = { day: (r) => /出勤/.test(r.kubunActual) && !isNight(r), night: (r) => /出勤/.test(r.kubunActual) && isNight(r) };
  // 日勤・夜勤を選んでいる間は、帯とサマリの人数もその人たちだけで数える
  const inShift = (r) => !shiftFilter || SHIFT_FN[shiftFilter](r);
  const approvedNow = new Set(); // この画面で承認した人
  const settled = new Set();     // 帯のボタンを押したあと、「承認済み」へ移した人
  const savedNow = new Set();    // この画面で登録した人（帯のボタンを押すまでは今の絞り込みの中に残す）
  const settle = () => { approvedNow.forEach((id) => settled.add(id)); savedNow.clear(); };
  const isDoneApproved = (r) => r.approved || settled.has(r.workId);
  // 絞り込み中は、表に表示している人だけを処理の対象にする
  const inView = (r) => !(rowFilter || shiftFilter) || (r.live && r.tr && r.tr.style.display !== 'none');
  const FILTER_FN = {
    'hb-off': (r) => r.noShow,
    'hb-start': (r) => r.needStart,
    'hb-brk': (r) => !!r.brk,
    'hb-end': (r) => !!r.endFix,
    'hb-ok': (r) => !r.approved, // ⑤ 未承認：まだ承認していない人すべて（①〜④が残る人・申請待ちも含む）
    'hb-done': (r) => isDoneApproved(r),
  };
  function applyFilter() {
    const fn = rowFilter && FILTER_FN[rowFilter];
    ROWS.filter((r) => r.live && r.tr).forEach((r) => {
      // 承認した直後はその場に残し、帯のボタンを押したら「承認済み」へ移す
      const sf = shiftFilter && SHIFT_FN[shiftFilter];
      const keep = savedNow.has(r.workId) || (approvedNow.has(r.workId) && !settled.has(r.workId));
      const show = keep || ((!fn || (rowFilter === 'hb-done' ? fn(r) : (!settled.has(r.workId) && fn(r)))) && (!sf || sf(r)));
      r.tr.style.display = show ? '' : 'none';
    });
    mgrTrs.forEach((tr) => (tr.style.display = fn || shiftFilter ? 'none' : ''));
    document.querySelectorAll('tr.hba-pagesep').forEach((t) => (t.style.display = fn || shiftFilter ? 'none' : ''));
    // 絞り込み中は、その手順で確認する列の文字の部分を手順の色で薄く塗る
    document.querySelectorAll('#editGraphTable [data-hbc]').forEach((el) => el.removeAttribute('data-hbc'));
    const markText = (td) => {
      const leaves = [...td.querySelectorAll('*')].filter((e) => !e.children.length && e.textContent.trim() && !e.closest('.hba-in'));
      if (leaves.length) { leaves.forEach((e) => e.setAttribute('data-hbc', rowFilter)); return; }
      if (td.querySelector('.hba-in')) return;
      const t = td.textContent.trim();
      if (!t) return;
      const sp = document.createElement('span'); sp.className = 'hba-tw'; sp.textContent = t;
      td.textContent = ''; td.appendChild(sp); sp.setAttribute('data-hbc', rowFilter);
    };
    const HL_COLS = { 'hb-off': ['kubun', 'start', 'end'], 'hb-start': ['start'], 'hb-brk': ['total', 'rest'], 'hb-end': ['end'] };
    const cols = HL_COLS[rowFilter];
    const table = document.getElementById('editGraphTable');
    const headTr = table && [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('th') && /休憩時間/.test(tr.textContent));
    if (cols && headTr) {
      const ths = [...headTr.children].map((th) => norm(th.textContent));
      const at = (w) => ths.findIndex((t) => t.startsWith(w));
      const idx = { kubun: at('勤務区分'), start: at('出勤時刻'), end: at('退勤時刻'), total: at('総労働時間'), rest: at('休憩時間') };
      ROWS.filter((r) => r.live && r.tr && r.tr.style.display !== 'none').forEach((r) => cols.forEach((k) => {
        const td = idx[k] >= 0 && r.tr.children[idx[k]];
        if (td) markText(td);
      }));
    }
  }
  function renderBar() {
    placeBar();
    syncPendToday();
    const live = (r) => rowState[r.workId] !== 'done' && inShift(r);
    const G = {
      off: ROWS.filter((r) => r.noShow && live(r)),
      start: ROWS.filter((r) => r.needStart && live(r)),
      brk: ROWS.filter((r) => r.brk && live(r)),
      end: ROWS.filter((r) => r.endFix && live(r)),
      ok: ROWS.filter((r) => !r.approved && !approvedNow.has(r.workId) && inShift(r)),
    };
    const brkCheck = G.brk.filter((r) => r.brk.check && !brkVal(r)).length;
    const endWait = G.end.filter((r) => !isTime(endVal(r))).length;
    const grp = (id, label, g, cls, warn = 0) =>
      `<span class="grp ${cls}" data-f="${id}">${label} <b class="cnt${g.length && id !== 'hb-done' ? ' hot' : ''}">${g.length}</b>${warn ? `<b class="cnt w">${warn}</b>` : ''}</span>`;
    bar.innerHTML = `
      <span class="hb-cw"><button id="hb-clearf" ${rowFilter || shiftFilter ? '' : 'disabled'}>全員表示</button><span class="hb-cnt">${(() => {
        const all = ROWS.filter((r) => r.live && r.tr).length;
        const vis = ROWS.filter((r) => r.live && r.tr && r.tr.style.display !== 'none').length;
        return rowFilter || shiftFilter ? `${vis} / ${all}人` : `${all}人`;
      })()}</span></span>
      <span class="sep"></span>
      <span class="grp s-day" data-s="day">日勤</span>
      <span class="grp s-night" data-s="night">夜勤</span>
      <span class="sep"></span>
      ${grp('hb-off', '① 休み', G.off, 's-off')}
      ${grp('hb-start', '② 出勤', G.start, 's-start')}
      ${grp('hb-brk', '③ 休憩', G.brk, 's-brk')}
      ${grp('hb-end', '④ 退勤', G.end, 's-end')}
      ${grp('hb-ok', '⑤ 未承認', G.ok, 's-ok')}
      ${grp('hb-done', '承認済', ROWS.filter((r) => (r.approved || approvedNow.has(r.workId)) && inShift(r)), 's-done')}
      <span class="sep"></span>
      <button id="hb-stop" ${running || approving ? '' : 'disabled'}>停止</button>
      <button id="hb-list">サマリ</button>
      <span id="hba-barstat">${esc(statusText || (pagesInfo.loading ? '読込中…' : pagesInfo.total > 1 ? `全${pagesInfo.total}ページ読み込み済み` : ''))}</span>
      <span class="sep"></span>
      <span class="grp s-learn"><button id="hb-learn">学習</button></span>`;
    const b = (id) => bar.querySelector(id);
    b('#hb-learn').title = `過去${S.learnDays}日分の承認済みの記録から、人ごとの始業時刻を覚えます`;
    b('#hb-learn').onclick = () => runLearn();
    if (learning || running) b('#hb-learn').disabled = true;
    b('#hb-stop').onclick = () => { stopFlag = true; approveStop = true; log('停止を受け付けました'); };
    b('#hb-list').onclick = () => toggle.onclick();
    // 手順を押すと、その対象の人だけを表に表示する
    bar.querySelectorAll('.grp[data-f]').forEach((el) => {
      const f = el.dataset.f;
      el.classList.toggle('f-on', rowFilter === f);
      el.onclick = () => { settle(); rowFilter = rowFilter === f ? null : f; applyFilter(); renderBar(); renderHead(); };
    });
    bar.querySelectorAll('.grp[data-s]').forEach((el) => {
      const sh = el.dataset.s;
      el.classList.toggle('f-on', shiftFilter === sh);
      el.onclick = () => { settle(); shiftFilter = shiftFilter === sh ? null : sh; applyFilter(); renderBar(); renderHead(); };
    });
    if (b('#hb-clearf')) b('#hb-clearf').onclick = () => { settle(); rowFilter = null; shiftFilter = null; applyFilter(); renderBar(); renderHead(); };
    fixButtons(bar);
  }


  /* 起動 */
  $('#hba-log').textContent = JSON.parse(localStorage.getItem(LS_LOG) || '[]').join('\n');
  updateMode();
  setTimeout(async () => {
    render(); await loadOtherPages(); render();
    try { if (await refreshMgr()) render(); } catch (e) { log(`管理監督者の確認に失敗：${e.message}`); }
    // その日に初めて開いたときは、学習を自動で行う（まだ覚えていない日だけを読み足す）
    const AUTO_KEY = 'hba_autolearn_' + (new URL(location.href).searchParams.get('lodgment') || 'all');
    const todayKey = ymd(new Date());
    if (pageDate && localStorage.getItem(AUTO_KEY) !== todayKey) {
      localStorage.setItem(AUTO_KEY, todayKey);
      runLearn();
    }
  }, 800);

  // 「次へ」などで表だけが入れ替わったときも備考欄を書き直す
  const isMine = (n) => n && n.nodeType === 1 && (n.closest?.('.hba-in, #hba-bar, #hba-panel, .hba-pagesep, .hba-rsv, .hba-head, #hba-edit, .hba-tw, .hba-pen') || n.matches?.('.hba-in, #hba-bar, #hba-panel, .hba-pagesep, .hba-rsv, .hba-head, #hba-edit, .hba-tw, .hba-pen'));
  let reTimer = null, lastHref = location.href;
  new MutationObserver((muts) => {
    if (running || merging) return;
    const foreign = muts.some((m) => !isMine(m.target) && [...m.addedNodes].some((n) => n.nodeType === 1 && !isMine(n)));
    if (!foreign) return;
    clearTimeout(reTimer);
    reTimer = setTimeout(async () => {
      const table = document.getElementById('editGraphTable');
      if (!table) return;
      const missing = [...table.querySelectorAll('td.cellMemo')].some((td) => !td.querySelector('.hba-in'));
      if (location.href !== lastHref) {
        lastHref = location.href;
        render();
        await loadOtherPages();
      } else if (!missing) return;
      render();
    }, 600);
  }).observe(document.body, { childList: true, subtree: true });
})();
