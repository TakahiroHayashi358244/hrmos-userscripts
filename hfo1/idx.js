// HFO1 マスターPC 本体：IDX End Date超過アラート・ドック連携（元の版 1.61.3）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(function () {
  'use strict';

  // ===== FCリサーチ（商品発注書）の表を読む =====
  // 着車プランの小窓に出す「商品（FCリサーチ）」用。IDX側（マスターPC）が FCリサーチの検索結果を開き、
  // 見出しに SKU がある表を {title, cols:[見出し], rows:[[セル]]} の形で取り出す。
  const FCR = { ORIGIN: 'https://qifcr.fe.aftx.amazonoperations.app', HASH: 'isa-po' };
  const fcrClean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  function fcrTitleOf(t) {
    // 表の手前にある見出し（「商品発注書」など）を探す
    let e = t;
    for (let i = 0; i < 6 && e; i++, e = e.parentElement) {
      let s = e.previousElementSibling;
      for (let j = 0; j < 4 && s; j++, s = s.previousElementSibling) {
        const tx = fcrClean(s.textContent);
        if (tx && tx.length <= 40) return tx;
        const hd = s.querySelector && s.querySelector('h1,h2,h3,h4,h5,legend,caption');
        if (hd && fcrClean(hd.textContent)) return fcrClean(hd.textContent).slice(0, 40);
      }
    }
    const cap = t.querySelector('caption');
    return cap ? fcrClean(cap.textContent).slice(0, 40) : '';
  }
  function fcrParse(doc) {
    const out = [];
    for (const t of doc.querySelectorAll('table')) {
      const hr = t.querySelector('thead tr') || t.querySelector('tr');
      if (!hr) continue;
      const cols = [...hr.querySelectorAll('th,td')].map((c) => fcrClean(c.textContent));
      if (!cols.some((c) => /SKU|ASIN/i.test(c))) continue;
      const body = t.tBodies && t.tBodies.length ? [...t.tBodies].flatMap((b) => [...b.rows]) : [...t.rows].slice(1);
      const rows = body.filter((r) => r !== hr).map((r) => [...r.cells].map((c) => fcrClean(c.textContent)))
        .filter((r) => r.length >= 2 && r.some(Boolean) && !/^(No data|データがありません|該当なし)/i.test(r.join(' ')));
      if (!rows.length) continue;
      out.push({ title: fcrTitleOf(t), cols, rows: rows.slice(0, 200) });
    }
    // 「商品発注書」「発注書」の表を先に
    const rank = (x) => (/商品発注書/.test(x.title) ? 0 : /発注書|Purchase/i.test(x.title + x.cols.join(' ')) ? 1 : 2);
    return out.sort((a, b) => rank(a) - rank(b)).slice(0, 3);
  }
  // FCリサーチの画面（見えない枠の中で開いたときだけ）：表が出るのを待って、親（IDX）へ渡す
  if (location.hostname === 'qifcr.fe.aftx.amazonoperations.app') {
    if (window.top === window || !location.hash.includes(FCR.HASH)) return;
    const t0 = Date.now();
    let widened = false;
    const tick = () => {
      // 1ページの件数を選べる表は、いちばん多い件数にする
      if (!widened) {
        for (const sel of document.querySelectorAll('select[name$="_length"],select[aria-controls]')) {
          const opts = [...sel.options];
          const best = opts.find((o) => o.value === '-1') || opts.sort((a, b) => (+b.value || 0) - (+a.value || 0))[0];
          if (best && sel.value !== best.value) { sel.value = best.value; sel.dispatchEvent(new Event('change', { bubbles: true })); widened = true; }
        }
      }
      const tables = document.body ? fcrParse(document) : [];
      const late = Date.now() - t0 > 30000;
      if (tables.length || late) {
        const login = /midway|sign ?in|ログイン/i.test((document.title || '') + location.href);
        window.parent.postMessage({ isaFcr: 1, url: location.href, tables, err: tables.length ? '' : login ? 'FCリサーチにログインしていません' : '表が見つかりません（30秒）' }, '*');
        return;
      }
      setTimeout(tick, 800);
    };
    const start = () => setTimeout(tick, 1200);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
    return;
  }

  // ================= 設定 =================
  const CONFIG = {
    THRESHOLD_MIN: 30,            // 超過しきい値の初期値（分）。実際の値はパネルの「設定」から変更する
    MAX_OVERDUE_MIN: 24 * 60,     // これ以上古い超過は無視（前日分のノイズ対策）
    UPCOMING_MIN: 180,            // 何分先までの到着予定を表示するか
    UPCOMING_MAX: 10,             // 到着予定の最大表示件数
    SOON_MIN: 10,                 // 警告まで残りこの分数以下の進行中ブロックを橙枠にする
    CHECK_SEC: 30,                // 画面チェック間隔（秒）
    RELOAD_MIN: 5,                // 自動リロード間隔（分）。0で無効。操作中(直近60秒)はリロードしない
    // このステータスのときは警告しない（CLOSE / CLOSED、CANCEL で始まるもの）。それ以外はすべて警告対象
    DONE_STATUS_RE: /\bCLOSED?\b|\bCANCEL/i,
    // Slack の Webhook URL はパネルの「設定」から入力（サイトごとに保存）
    SLACK_REPEAT_MIN: 15,         // 再通知間隔の初期値（分）。実際の値はパネルの「設定」から変更する
    SOUND: true,                  // Slack未使用時の警告音
    DESKTOP_NOTIFY: true,         // Slack未使用時のデスクトップ通知
    DRAWER_WIDTH: 620,            // 詳細サイドパネルの幅(px)
    STATUS_SELECTOR: '',          // ステータス変更UIのCSSセレクタ（判明したらここに書くと確実に飛ぶ）
    DEBUG: false,                 // trueでコンソールに取得状況を出力
  };

  // ===== ドックダッシュボード連携 =====
  // ステータスが CLOSED になった Appointment Id を Firebase Realtime Database に書き込み、
  // ドックダッシュボード側でカードを「完了」へ自動移動させる。
  // 書き込み先は /dock/idxStatus（ダッシュボードが set() で上書きする /dock/placement とは分離）
  const DOCK = {
    SITE: 'HFO1',                 // 連携対象サイト（ここ以外では設定項目を出さない）
    API_KEY: 'AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM',
    DB: 'https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app',
    PATH: 'dock/idxStatus',
    CMD_PATH: 'dock/idxCommands',  // ダッシュボードからのステータス変更指示
    DOOR_PATH: 'dock/doorCommands', // 着車プランからのドック番号(Dock Door Number)変更指示
    OPT_PATH: 'dock/doorOptions',   // 編集画面で選べるドック番号の一覧（着車プランの照合用）
    STATE_PATH: 'dock/doorState',   // いま実際に入っているドック番号（着車プランへ返す）
    PO_REQ_PATH: 'dock/poReq',      // 着車プランの小窓からの「商品（FCリサーチ）を確認」依頼（キー＝Appointment Id）
    PO_INFO_PATH: 'dock/poInfo',    // 確認結果（POと商品発注書の表）
    IMG_REQ_PATH: 'dock/imgReq',    // 小窓で商品を押したときの画像の依頼（キー＝ASIN）
    PO_IMG_PATH: 'dock/poImg',      // 商品画像のファイル名と在庫（BIN・数量）（キー＝ASIN）
    PO_IMG_KEEP_D: 30,              // 画像のファイル名を残す日数
    PO_MAX_AGE: 30 * 60000,         // これより古い依頼は実行しない
    PO_KEEP_D: 3,                   // （1.59 まで）確認結果を残す日数。1.60.0〜は今日・明日の予約にある便だけ残す
    PO_SIG_PATH: 'dock/poSig',      // 先読みの印（キー＝Appointment Id）{s: 数量の印「Pallets/Cartons/Units」, at, e: 失敗, a: [ASIN]}
    PO_JOB_PATH: 'dock/poJob',      // 先読みの進み具合（着車プランの「詳細取得」ボタンに出す）
    PO_JOB_REQ_PATH: 'dock/poJobReq', // 着車プランの「詳細取得」ボタンからの依頼
    PF_NIGHT_FROM: 0,               // 夜間の先読みの時間帯（0時〜6時。1.61.0〜。23時の取込で翌日・翌々日がそろってから）
    PF_NIGHT_TO: 6,
    PF_CHUNK: 6,                    // 1回に調べる便の数（区切りごとに手を離して、リロードやほかの処理を挟む）
    PF_IMG_CHUNK: 48,               // 1回に調べる商品画像の数（6件ずつ同時に）
    PF_RETRY_MS: 3 * 3600000,       // 失敗した便を取り直すまでの時間
    PF_MANUAL_MS: 3 * 3600000,      // 「詳細取得」を押してから続ける長さ（終われば止まる）
    PF_IMG_KEEP_D: 2,               // 今日・明日の便に無い商品の画像のファイル名を残す日数
    DOOR_KEEP_H: 24,                // 処理済み・期限切れのドック番号指示を残す時間（これより古いものは削除して通信量を抑える）
    DOOR_MAX_AGE: 3 * 3600000,      // ドック番号の指示の有効期限（まとめて送ると順番待ちが長くなるため長め）
    CMD_MAX_AGE: 60 * 60000,       // これより古い指示は実行しない（順番待ちで流れるのを防ぐため長め）
    CMD_MAX_STEPS: 10,             // ＜＞ボタンを押す上限回数
    WORKER_PATH: 'dock/idxWorker', // 逆連携をオンにしている端末の一覧（待機中も含む）
    MASTER_PATH: 'dock/idxMaster', // 実際に実行する1台（ここに登録された端末だけが動く）
    DAILY_PATH: 'dock/idxDaily',   // 朝の予定一覧（ダッシュボードが、取り込んだCSVにない便を追加する）
    DAILY_HOUR: 8,                 // この時刻（時）を過ぎたら、その日に1回だけ送る
    DAILY_REQ_PATH: 'dock/idxDailyReq', // ダッシュボードの「IDX確認・追加」ボタンからの依頼（予定一覧を今すぐ送り直す）
    DAILY_REQ_MAX_AGE: 5 * 60000,  // これより古い依頼は実行しない
    IMPORT_REQ_PATH: 'dock/idxImportReq', // ドックダッシュボード・着車プランの「IDXから取込」の依頼 {at, date, code, site, by}
    IMPORT_PATH: 'dock/idxImport',   // 取り込んだ一覧（CSVと同じ列名・書き方）dock/idxImport/<YYYY-MM-DD> = {at, date, by, auto, headers, rows}
    IMPORT_AUTO_HOUR: 0,             // この時刻（時）を過ぎたら、その日の一覧を1回だけ自動で取り込む（ドックダッシュボードが反映する）
    IMPORT_MORNING_HOUR: 8,          // この時刻（時）を過ぎたら、その日の一覧をもう1回取り込む（前の「IDX確認・追加」の代わり。1.59.0〜）
    IMPORT_NEXT_HOUR: 23,            // この時刻（時）を過ぎたら、翌日・翌々日の一覧を1回だけ取り込み、このスクリプトが着車プランへ入れる（1.61.0〜。前は22時に翌日分だけ）
    DOOR_FOLLOW_MS: 3 * 60000,     // 着車プランのドック反映を全部終えてから、この時間がたったら今日の予定一覧を送り直す（追加・キャンセル・時刻の変更をダッシュボードへ）
    MASTER_STALE: 5 * 60000,       // マスターの生存確認がこれだけ途絶えたら空きとみなす
    BEAT_SEC: 60,                  // 生存確認を書く間隔（秒）
    RESEND_H: 48,                 // 送信済み記録の保持時間（時間）
    // CLOSED のみ連携する（CANCEL は完了ではないため送らない）。
    // APPOINTMENT_CLOSED のようにアンダースコアで連結された値にも当たるようにしている
    CLOSED_RE: /(^|[^A-Za-z])CLOSED?([^A-Za-z]|$)/i,
  };
  // ========================================

  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const UI_ID = 'isa-overdue-banner';
  const DRAWER_ID = 'isa-detail-drawer';
  const ID_RE = /^\d{10,12}$/;
  const ID_IN_TEXT_RE = /(?<!\d)\d{10,12}(?!\d)/g;
  const TIME_RE = /^(\d{1,2}):(\d{2})$/;
  const DOOR_RE = /^\d{3,4}$/;
  const apiData = new Map(); // ISA -> {id, start, end, status, carrier, door}
  const log = (...a) => { if (CONFIG.DEBUG) console.log('[End超過]', ...a); };
  const isTarget = () => location.pathname.includes('day-schedule');
  // 動いているスクリプトの版（パネルと診断に出す。入れ替えできているかの確認用）
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '不明';
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // ---------- サイト・設定 ----------
  // URL の /en_US/XJK1/day-schedule・/en_US/HFO1/day-schedule からサイトコードを取得（取れなければ空）
  function getSite() {
    const m = location.pathname.match(/^\/[^/]+\/([A-Za-z0-9]{3,6})\/day-schedule/);
    return m ? m[1].toUpperCase() : '';
  }
  const siteKey = (k) => `${k}:${getSite() || '_'}`;
  const sitePrefix = () => (getSite() ? `[${getSite()}] ` : '');
  const SLACK_URL_RE = /^https:\/\/hooks\.slack\.com\/\S+$/;

  function getSlack() { return GM_getValue(siteKey('slack'), { url: '', enabled: false }); }
  function setSlack(v) { GM_setValue(siteKey('slack'), v); }
  function slackActive() {
    const c = getSlack();
    return !!c.enabled && SLACK_URL_RE.test(c.url || '');
  }
  let lastSlackError = '';

  // ---------- ドックダッシュボード連携 ----------
  // 対象サイト（HFO1）でのみ設定を表示し、既定はオフ
  const dockAvailable = () => getSite() === DOCK.SITE;
  function getDockCfg() {
    const v = GM_getValue(siteKey('dock'), {});
    return { enabled: false, dom: false, ...(v && typeof v === 'object' ? v : {}) };
  }
  function setDockCfg(v) { GM_setValue(siteKey('dock'), v); }
  const dockActive = () => dockAvailable() && !!getDockCfg().enabled;

  let lastDockError = '';
  let lastDockResult = '';               // 直近の送信結果（診断表示用）
  let lastDailyResult = '';              // 朝の予定一覧の送信結果（診断表示用）
  let dailyBusy = false;
  let lastDailyReqResult = '';           // 手動確認（ダッシュボードのボタン）の結果（診断表示用）
  let lastDiag = null;                   // 直近のチェック結果（診断表示用）
  let dockSentCount = 0;                 // このタブで送信した件数
  let dockBusy = false;                  // 送信中の二重実行防止
  let dockRetryAt = 0;                   // 失敗後はしばらく再試行しない
  let dockAuth = { token: '', exp: 0 };  // IDトークン（約1時間で失効。メモリのみ保持）

  // Firebaseの匿名認証。refreshTokenだけ保存し、2回目以降はトークン更新で使い回す
  function dockToken(cb) {
    if (dockAuth.token && Date.now() < dockAuth.exp - 120000) { cb(dockAuth.token); return; }
    const done = (idToken, refresh, expSec) => {
      dockAuth = { token: idToken, exp: Date.now() + (+expSec || 3600) * 1000 };
      if (refresh) GM_setValue('dockRefresh', refresh);
      cb(idToken);
    };
    const signUp = () => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${DOCK.API_KEY}`,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({ returnSecureToken: true }),
        timeout: 15000,
        onload: (r) => {
          try {
            const j = JSON.parse(r.responseText);
            if (j.idToken) { done(j.idToken, j.refreshToken, j.expiresIn); return; }
            cb(null, (j.error && j.error.message) || `HTTP ${r.status}`);
          } catch (e) { cb(null, `応答を解析できません (HTTP ${r.status})`); }
        },
        onerror: () => cb(null, '通信エラー'),
        ontimeout: () => cb(null, 'タイムアウト'),
      });
    };
    const rt = GM_getValue('dockRefresh', '');
    if (!rt) { signUp(); return; }
    GM_xmlhttpRequest({
      method: 'POST',
      url: `https://securetoken.googleapis.com/v1/token?key=${DOCK.API_KEY}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: `grant_type=refresh_token&refresh_token=${encodeURIComponent(rt)}`,
      timeout: 15000,
      onload: (r) => {
        try {
          const j = JSON.parse(r.responseText);
          if (j.id_token) { done(j.id_token, j.refresh_token, j.expires_in); return; }
        } catch (e) { /* 下でサインインし直す */ }
        GM_setValue('dockRefresh', '');   // 失効していたので取り直す
        signUp();
      },
      onerror: () => cb(null, '通信エラー'),
      ontimeout: () => cb(null, 'タイムアウト'),
    });
  }

  // Realtime Database へのREST呼び出し（PATCHは指定キーのみ更新するので他の項目を壊さない）
  // 1.60.1〜：Firebase との通信は、まずブラウザの通常の通信（fetch）で行う。
  //   Tampermonkey 経由（GM_xmlhttpRequest）は中身が拡張機能を通り、Firefox では拡張機能のメモリがたまり続ける
  //   （タブのリロードでは減らない）。fetch ならタブの中で片付く。fetch が使えない環境なら Tampermonkey 経由に戻す
  let dockFetchNg = false;
  function dockFetch(method, url, body, cb) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const tm = setTimeout(() => { if (ac) ac.abort(); }, 20000);
    const opt = { method, credentials: 'omit', cache: 'no-store', headers: body != null ? { 'Content-Type': 'application/json' } : {} };
    if (ac) opt.signal = ac.signal;
    if (body != null) opt.body = JSON.stringify(body);
    // 通信の失敗だけを呼び出し元に返す（cb の中で起きたエラーで二重に呼ばないように）
    return fetch(url, opt).then((r) => r.text().then((t) => ({ r, t })), (e) => { clearTimeout(tm); throw e; })
      .then(({ r, t }) => {
        clearTimeout(tm);
        if (r.status === 401) dockAuth = { token: '', exp: 0 };
        setTimeout(() => cb(r.ok, r.ok ? (t || '') : `HTTP ${r.status} ${(t || '').slice(0, 120)}`), 0);
      });
  }
  function dockRequest(method, path, body, cb) {
    dockToken((tok, err) => {
      if (!tok) { cb(false, `認証失敗: ${err || '不明なエラー'}`); return; }
      if (!dockFetchNg && typeof fetch === 'function') {
        const i = path.indexOf('?'); const p = i < 0 ? path : path.slice(0, i); const q = i < 0 ? '' : path.slice(i + 1) + '&';
        const url = `${DOCK.DB}/${p}.json?${q}auth=${encodeURIComponent(tok)}`;
        dockFetch(method, url, body, cb).catch((e) => {
          if (e && e.name === 'AbortError') { cb(false, 'タイムアウト'); return; }
          // 通信そのものが止められた（ページの制限など）→ 以後は Tampermonkey 経由にする
          dockFetchNg = true;
          console.warn('[End超過] Firebase への直接の通信ができないため、Tampermonkey 経由に切り替えます', e);
          dockRequest(method, path, body, cb);
        });
        return;
      }
      // PATCHはPOST＋X-HTTP-Method-Override で送る（拡張やプロキシがPATCHを通さない環境への対策）
      const override = method === 'PATCH';
      const headers = { 'Content-Type': 'application/json' };
      if (override) headers['X-HTTP-Method-Override'] = 'PATCH';
      const req = {
        method: override ? 'POST' : method,
        url: (() => { const i = path.indexOf('?'); const p = i < 0 ? path : path.slice(0, i); const q = i < 0 ? '' : path.slice(i + 1) + '&';
          return `${DOCK.DB}/${p}.json?${q}auth=${encodeURIComponent(tok)}`; })(),
        headers,
        timeout: 20000,
        onload: (r) => {
          if (r.status >= 200 && r.status < 300) { cb(true, r.responseText || ''); return; }
          if (r.status === 401) dockAuth = { token: '', exp: 0 };   // 次回は取り直す
          cb(false, `HTTP ${r.status} ${(r.responseText || '').slice(0, 120)}`);
        },
        onerror: () => cb(false, '通信エラー'),
        ontimeout: () => cb(false, 'タイムアウト'),
      };
      if (body != null) req.data = JSON.stringify(body);
      GM_xmlhttpRequest(req);
    });
  }

  // CLOSEDになったAppointment Idを送信。送信済みはサイトごとに記録して二重送信しない
  function dockSync(closed) {
    if (!dockActive() || dockBusy || Date.now() < dockRetryAt) return;
    const now = Date.now();
    const sent = GM_getValue(siteKey('dockSent'), {});
    let pruned = false;
    for (const k of Object.keys(sent)) {
      if (now - sent[k] > DOCK.RESEND_H * 3600000) { delete sent[k]; pruned = true; }
    }
    const fresh = closed.filter((a) => ID_RE.test(String(a.id)) && !sent[a.id]);
    if (!fresh.length) { if (pruned) GM_setValue(siteKey('dockSent'), sent); return; }

    const payload = {};
    for (const a of fresh) {
      payload[a.id] = {
        status: 'CLOSED',
        at: now,
        site: getSite(),
        raw: String(a.status ?? ''),
        carrier: a.carrier == null ? null : String(a.carrier),
        door: a.door == null ? null : String(a.door),
        end: a.end ? a.end.getTime() : null,
      };
    }
    dockBusy = true;
    dockRequest('PATCH', DOCK.PATH, payload, (ok, info) => {
      dockBusy = false;
      if (ok) {
        for (const a of fresh) sent[a.id] = now;
        GM_setValue(siteKey('dockSent'), sent);
        dockSentCount += fresh.length;
        lastDockError = '';
        lastDockResult = `成功 ${fmtTime(new Date())} ${fresh.length}件（${fresh.map((a) => a.id).join(', ')}）`;
        log(`ドック連携 ${fresh.length}件送信`, fresh.map((a) => a.id));
      } else {
        lastDockError = info;
        lastDockResult = `失敗 ${fmtTime(new Date())} ${info}`;
        dockRetryAt = Date.now() + 5 * 60000;   // 5分は再試行しない
        console.warn('[End超過] ドック連携の送信に失敗', info);
      }
      scheduleCheck();
    });
  }

  // IDXの現在のステータスをダッシュボードへ共有する（変わったものだけ送る）。
  // CLOSEDは自動完了の判定に使われるため status は 'CLOSED' に正規化し、生の表記は raw に入れる。
  let statusBusy = false;
  // いま実際に入っているドック番号を着車プランへ返す（変わったものだけ送る）
  let doorStateBusy = false;
  function syncDoorState(map) {
    if (doorStateBusy || !map || !map.size) return;
    if (!getRevCfg().doors) return;            // 「着車プランの『ドック反映』を受け付ける」がオンの端末だけ返す
    const prev = GM_getValue(siteKey('doorStateSent'), {});
    const payload = {};
    let n = 0;
    for (const [id, door] of map) {
      if (!ID_RE.test(String(id)) || !/^\d{3,6}$/.test(String(door))) continue;
      if (prev[id] === door) continue;
      payload[id] = { door: String(door), at: Date.now(), site: getSite(), by: 'idx' };
      if (++n >= 100) break;
    }
    if (!n) return;
    doorStateBusy = true;
    dockRequest('PATCH', DOCK.STATE_PATH, payload, (ok, info) => {
      doorStateBusy = false;
      if (!ok) { log('ドック番号の共有に失敗', info); return; }
      const cur = GM_getValue(siteKey('doorStateSent'), {});
      Object.keys(payload).forEach((id) => { cur[id] = payload[id].door; });
      GM_setValue(siteKey('doorStateSent'), cur);
      log(`ドック番号を${n}件共有`);
    });
  }

  // 反映を実行した直後に、確認できた番号をそのまま返す（画面の読み取りを待たない）
  function pushDoorState(id, door) {
    if (!ID_RE.test(String(id)) || !/^\d{3,6}$/.test(String(door))) return;
    dockRequest('PATCH', DOCK.STATE_PATH, { [id]: { door: String(door), at: Date.now(), site: getSite(), by: 'plan' } }, (ok) => {
      if (!ok) return;
      const cur = GM_getValue(siteKey('doorStateSent'), {});
      cur[id] = String(door);
      GM_setValue(siteKey('doorStateSent'), cur);
    });
  }

  function dockSyncStatuses(map) {
    if (!dockActive() || statusBusy || !map || !map.size) return;
    const prev = GM_getValue(siteKey('dockStatusSent'), {});
    const payload = {};
    let n = 0;
    for (const [id, text] of map) {
      if (!ID_RE.test(String(id)) || !text || prev[id] === text) continue;
      const closed = DOCK.CLOSED_RE.test(text) && !/CANCEL/i.test(text);
      payload[id] = {
        status: closed ? 'CLOSED' : text, raw: text, at: Date.now(), site: getSite(),
        carrier: null, door: null, end: null,
      };
      if (++n >= 100) break;
    }
    if (!n) return;
    statusBusy = true;
    dockRequest('PATCH', DOCK.PATH, payload, (ok, info) => {
      statusBusy = false;
      if (!ok) { log('ステータスの共有に失敗', info); return; }
      const cur = GM_getValue(siteKey('dockStatusSent'), {});
      Object.keys(payload).forEach((id) => { cur[id] = payload[id].raw; });
      GM_setValue(siteKey('dockStatusSent'), cur);
      log(`ステータスを${n}件共有`);
    });
  }

  // 1件だけ即時にCLOSEDとして書き込む（サイドパネルでの検知・手動送信で使用）
  // force=false のときは送信済みなら何もしない
  function dockPush(id, raw, force, cb) {
    const sent = GM_getValue(siteKey('dockSent'), {});
    if (!force && sent[id]) { cb(true, 'すでに送信済みです'); return; }
    const payload = {};
    payload[id] = { status: 'CLOSED', at: Date.now(), site: getSite(), raw: String(raw || ''), carrier: null, door: null, end: null };
    dockRequest('PATCH', DOCK.PATH, payload, (ok, info) => {
      const label = force ? '手動' : 'パネル';
      if (ok) {
        const cur = GM_getValue(siteKey('dockSent'), {});
        cur[id] = Date.now();
        GM_setValue(siteKey('dockSent'), cur);
        dockSentCount++;
        lastDockError = '';
        lastDockResult = `成功（${label}）${fmtTime(new Date())} ${id}`;
      } else {
        lastDockError = info;
        lastDockResult = `失敗（${label}）${fmtTime(new Date())} ${info}`;
      }
      renderDiag();
      cb(ok, info);
    });
  }
  function dockSendManual(id, cb) { dockPush(id, '手動送信', true, cb); }

  // ---------- 逆連携（ダッシュボードの操作でIDXのステータスを変更する） ----------
  // ダッシュボードが /dock/idxCommands に指示を書き、このスクリプトが詳細画面の＜＞ボタンを
  // 自動で押して目的のステータスまで進める。連携コードが一致する端末だけが実行する。
  // このブラウザに固定のID（マスターの識別に使う。リロードしても変わらない）
  const NODE_ID = (() => {
    let v = GM_getValue('nodeId', '');
    if (!v) { v = Math.random().toString(36).slice(2, 10); GM_setValue('nodeId', v); }
    return v;
  })();
  // タブごとのID（同じ指示を2つのタブが実行しないための確保に使う）
  const TAB_ID = Math.random().toString(36).slice(2, 10);

  function getRevCfg() {
    const v = GM_getValue(siteKey('rev'), {});
    return {
      enabled: false, code: '', arrive: 'CHECKED_IN', done: 'CLOSED', label: '', takeover: false, doors: false, po: false,
      ...(v && typeof v === 'object' ? v : {}),
    };
  }
  function setRevCfg(v) { GM_setValue(siteKey('rev'), v); }
  function revActive() {
    const c = getRevCfg();
    return dockAvailable() && !!c.enabled && !!c.code;
  }
  let revBusy = false;
  let revBusyAt = 0;          // 実行を始めた時刻（固まったときの自動解除用）
  let revBusyWhat = '';
  let revState = '';          // パネルに出す進捗・結果
  let doorQueue = { n: 0, at: 0, why: '' };   // 未処理のドック指示（パネル表示用）

  // 実行中のまま止まってしまったときに、次の指示を受け付けられるようにする
  const REV_BUSY_MAX = 7 * 60000;
  function setRevBusy(on, what) {
    revBusy = !!on;
    revBusyAt = on ? Date.now() : 0;
    revBusyWhat = on ? (what || '') : '';
  }
  function checkRevBusy() {
    if (!revBusy || !revBusyAt) return;
    if (Date.now() - revBusyAt < REV_BUSY_MAX) return;
    setRevBusy(false);
    revState = `${revBusyWhat || '前の指示'}の実行が終わらないため、受付を再開しました`;
    scheduleCheck();
  }

  const normStatus = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
  function sameStatus(a, b) {
    const x = normStatus(a);
    const y = normStatus(b);
    return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
  }

  // 詳細画面のURLを決める。画面上のカードのリンク → 以前開いたURLの形、の順で探す
  function detailUrlFor(id) {
    const b = lastBlocks.get(id);
    if (b && b.isConnected) {
      const u = linkOf(b);
      if (u) return u;
    }
    const tpl = GM_getValue(siteKey('detailTpl'), '');
    if (tpl && tpl.includes('{ID}')) return tpl.replace('{ID}', id);
    // 既定の形（DockMaster）: /en_US/HFO1/appointment/view/<ISA>/appointmentDetail
    const site = getSite();
    const loc = (location.pathname.match(/^\/([^/]+)\//) || [])[1] || 'en_US';
    return site ? `${location.origin}/${loc}/${site}/appointment/view/${id}/appointmentDetail` : '';
  }

  // 見えないiframeで詳細画面を開き、目的のステータスになるまで＜＞を押す
  function runCommand(cmd, done) {
    const cfg = getRevCfg();
    const target = cmd.target === 'CHECKED_IN' ? cfg.arrive : cfg.done;
    const url = detailUrlFor(cmd.id);
    if (!url) { done(false, '詳細画面のURLが分かりません（一度パネルからAppointment Idを開いてください）'); return; }

    const frame = h('iframe', { src: url, referrerpolicy: 'same-origin', class: 'isa-work-frame' });
    document.body.appendChild(frame);
    let finished = false;
    const finish = (ok, msg) => {
      if (finished) return;
      finished = true;
      try { frame.remove(); } catch (e) { /* 無視 */ }
      done(ok, msg);
    };
    const t0 = Date.now();
    setTimeout(() => finish(false, 'タイムアウトしました（90秒）'), 90000);

    frame.addEventListener('load', () => {
      let steps = 0;
      let dir = 'next';
      let switched = false;
      let seen = [];
      let orig = '';            // 開いたときのステータス（失敗したらここへ戻す）
      let lastText = '';        // 直前に読んだステータス
      let awaitingConfirm = false;  // 矢印を押した直後（確認ダイアログを待っている）
      let confWait = 0;             // ダイアログの表示待ち回数
      let noChange = 0;         // 押しても変わらなかった回数
      let useInner = true;      // Shadow DOM内の本体を押すか、外側の要素を押すか
      let phase = 'run';        // run → restore
      let failMsg = '';
      let back = 0;
      const startRestore = (msg) => {
        failMsg = msg;
        if (!orig || !steps) { finish(false, msg); return; }   // まだ何も押していない
        phase = 'restore';
        revState = `${cmd.id}: 変更できないため ${orig} に戻しています…`;
        scheduleCheck();
      };
      const tick = () => {
        if (finished) return;
        let doc = null;
        try { doc = frame.contentDocument; } catch (e) { doc = null; }
        // 矢印を押した直後だけ、確認ダイアログを探してConfirmを押す
        // （常にDOMにある隠れたダイアログを押し続けないよう、押した直後に限定する）
        if (doc && doc.body && awaitingConfirm) {
          const conf = findConfirmButton(doc);
          if (conf) {
            revState = `${cmd.id}: 確認ダイアログを承認しています…`;
            scheduleCheck();
            awaitingConfirm = false;
            clickEl(shadowClickable(conf) || conf);
            setTimeout(tick, 1300);
            return;
          }
          if (++confWait < 3) { setTimeout(tick, 700); return; }   // ダイアログの表示待ち
          awaitingConfirm = false;                                  // 確認なしで進む画面とみなす
        }
        const box = doc && doc.body ? findStatusBox(doc) : null;
        if (!box || (!box.select && !box.next)) {
          // 透明のままだと描画しない画面があるため、8秒待っても見つからなければ一時的に表示する
          if (Date.now() - t0 > 8000 && !frame.classList.contains('show')) {
            frame.classList.add('show');
            revState = `${cmd.id}: 画面を表示して操作しています…`;
            scheduleCheck();
          }
          if (Date.now() - t0 > 45000) {
            const len = doc && doc.body ? (doc.body.innerText || '').trim().length : 0;
            const nb = doc && doc.body ? doc.querySelectorAll('button').length : 0;
            finish(false, `ステータスの変更ボタンが見つかりません（表示 ${(box && box.text) || '不明'} / 本文${len}文字 / button${nb}個 / タブ${document.visibilityState === 'visible' ? '前面' : '背面'}）`);
            return;
          }
          setTimeout(tick, 700);
          return;
        }
        if (!orig) orig = box.text;

        // セレクトの場合は選ぶだけで済む
        if (box.select) {
          if (sameStatus(box.text, target)) { finish(true, `${box.text} に変更しました`); return; }
          const opt = [...box.select.options].find((o) => sameStatus(o.textContent, target) || sameStatus(o.value, target));
          if (!opt) { finish(false, `選択肢に ${target} がありません（現在 ${box.text}）`); return; }
          box.select.value = opt.value;
          box.select.dispatchEvent(new Event('input', { bubbles: true }));
          box.select.dispatchEvent(new Event('change', { bubbles: true }));
          setTimeout(() => {
            let d2 = null;
            try { d2 = frame.contentDocument; } catch (e) { d2 = null; }
            const b2 = d2 && d2.body ? findStatusBox(d2) : null;
            finish(!!(b2 && sameStatus(b2.text, target)),
              b2 && sameStatus(b2.text, target) ? `${b2.text} に変更しました` : `選択しましたが ${target} になりません（現在 ${(b2 && b2.text) || '不明'}）`);
          }, 1500);
          return;
        }

        if (phase === 'restore') {
          if (sameStatus(box.text, orig)) { finish(false, `${failMsg}。元の ${orig} に戻しました`); return; }
          if (back >= DOCK.CMD_MAX_STEPS * 2) { finish(false, `${failMsg}。元に戻せませんでした（現在 ${box.text}）`); return; }
          back++;
          const back0 = dir === 'next' ? box.prev : box.next;
          const backInner = shadowClickable(back0);
          if (!clickEl(useInner && backInner ? backInner : back0)) { finish(false, `${failMsg}（元に戻せませんでした）`); return; }
          awaitingConfirm = true; confWait = 0;
          setTimeout(tick, 900);
          return;
        }

        if (sameStatus(box.text, target)) { finish(true, `${box.text} に変更しました`); return; }
        if (steps >= DOCK.CMD_MAX_STEPS) { startRestore(`${steps}回操作しましたが ${target} になりません（現在 ${box.text}）`); setTimeout(tick, 600); return; }

        // 押したのにステータスが変わらない場合は、押す対象を変えて（Shadow DOM内の本体⇄外側）やり直す
        if (steps > 0 && box.text === lastText) {
          noChange++;
          if (noChange === 1) { useInner = !useInner; }
          else if (noChange === 2 && !switched) { switched = true; dir = dir === 'next' ? 'prev' : 'next'; }
          else if (noChange >= 3) { startRestore(`ボタンを押してもステータスが変わりません（現在 ${box.text}）`); setTimeout(tick, 600); return; }
        } else {
          noChange = 0;
          // 同じステータスに戻ってきた＝一周した。向きを変えて一度だけやり直す
          if (seen.includes(box.text)) {
            if (switched) { startRestore(`${target} というステータスが見つかりません`); setTimeout(tick, 600); return; }
            switched = true;
            dir = dir === 'next' ? 'prev' : 'next';
            seen = [];
          }
          seen.push(box.text);
        }
        lastText = box.text;
        revState = `${cmd.id}: ${box.text} → ${target} に変更中（${steps + 1}回目）`;
        scheduleCheck();
        steps++;
        const arrow = dir === 'next' ? box.next : box.prev;
        const inner = shadowClickable(arrow);
        if (!clickEl(useInner && inner ? inner : arrow)) { startRestore('ボタンを押せませんでした'); setTimeout(tick, 600); return; }
        awaitingConfirm = true; confWait = 0;
        setTimeout(tick, 900);
      };
      setTimeout(tick, 1500);
    });
  }

  // 指示を1件だけ確保して実行する（同じ指示を複数タブが実行しないよう、確保後に読み直して確認）
  function claimAndRun(key, cmd) {
    // 1.61.2：手で追加したカード（横持ちなど。ID が M で始まり数字でない）は IDX に無い便なので、開かずに片づける
    //         （詳細画面が開けずに90秒待ち、ほかの指示が後ろで待たされるのを防ぐ。失敗にするとダッシュボードが送り直すので「済み」にする）
    if (cmd && !/^\d{6,}$/.test(String(cmd.id || '').trim())) {
      dockRequest('PATCH', `${DOCK.CMD_PATH}/${key}`, { state: 'done', skipped: 1, doneAt: Date.now(), message: 'IDX の便ではないため送りません（手で追加したカード）', by: TAB_ID }, () => {});
      setTimeout(pollCommands, 300);
      return;
    }
    setRevBusy(true, cmd && cmd.id ? String(cmd.id) : '');
    dockRequest('PATCH', `${DOCK.CMD_PATH}/${key}`, { state: 'running', claimedBy: TAB_ID, claimAt: Date.now() }, (ok, info) => {
      if (!ok) { setRevBusy(false); revState = `指示を受け取れませんでした: ${info}`; scheduleCheck(); return; }
      setTimeout(() => {
        dockRequest('GET', `${DOCK.CMD_PATH}/${key}`, null, (ok2, text) => {
          let c = null;
          try { c = JSON.parse(text || 'null'); } catch (e) { c = null; }
          if (!ok2 || !c || c.claimedBy !== TAB_ID) { setRevBusy(false); return; }  // 別のタブが実行中
          revState = `${cmd.id} を ${cmd.target} に変更しています…`;
          scheduleCheck();
          runCommand(cmd, (done, msg) => {
            revState = `${cmd.id} ${done ? '変更しました' : '変更できませんでした'}: ${msg}`;
            if (done) {
              const cfg = getRevCfg();
              const st = cmd.target === 'CHECKED_IN' ? cfg.arrive : cfg.done;
              apiData.set(cmd.id, { ...(apiData.get(cmd.id) || { id: cmd.id }), status: st });
              // 変更後のIDXのステータスをダッシュボードにも残す（どのPCからでも確認できるように）
              dockRequest('PATCH', DOCK.PATH, {
                [cmd.id]: { status: cmd.target === 'CLOSED' ? 'CLOSED' : st, at: Date.now(), site: getSite(), raw: st, carrier: null, door: null, end: null },
              }, () => {});
              if (cmd.target === 'CLOSED') {          // ダッシュボードから来た指示なので送り返さない
                const sent = GM_getValue(siteKey('dockSent'), {});
                sent[cmd.id] = Date.now();
                GM_setValue(siteKey('dockSent'), sent);
              }
            }
            dockRequest('PATCH', `${DOCK.CMD_PATH}/${key}`, {
              state: done ? 'done' : 'error', doneAt: Date.now(), message: msg, by: TAB_ID,
            }, () => {});
            setRevBusy(false);
            scheduleCheck();
            setTimeout(pollCommands, 1200);      // 順番待ちを続けて片づける
          });
        });
      }, 400 + Math.floor(Math.random() * 600));
    });
  }

  // ---------- ドック番号(Dock Door Number)の変更 ----------
  // 着車プランが /dock/doorCommands に {id, door} を書き、ここで編集画面を開いて変更する。
  // 編集画面: /{locale}/{site}/appointment/edit/{ISA}
  // DockMaster 3.0 の入力欄は素のselectとは限らないため、
  // ①ネイティブselect（Shadow DOM内も探す） ②クリックで開くカスタムの選択欄、の両方に対応する。
  const DOOR_LABEL_RE = /dock\s*door\s*number/i;
  const DOOR_PLACEHOLDER_RE = /select\s*door|選択|未設定/i;
  const selText = (s) => ((s.selectedOptions && s.selectedOptions[0] ? s.selectedOptions[0].textContent : s.value) || '').trim();
  const txtOf = (el) => ((el && (el.textContent || el.value)) || '').trim();

  function editUrlFor(id) {
    const site = getSite();
    const loc = (location.pathname.match(/^\/([^/]+)\//) || [])[1] || 'en_US';
    return site ? `${location.origin}/${loc}/${site}/appointment/edit/${id}` : '';
  }

  // Shadow DOM の中も辿って要素を集める
  function deepAll(root, sel, out, depth) {
    out = out || []; depth = depth || 0;
    if (!root || depth > 5) return out;
    try { root.querySelectorAll(sel).forEach((e) => out.push(e)); } catch (e) { /* 無視 */ }
    try {
      root.querySelectorAll('*').forEach((e) => { if (e.shadowRoot) deepAll(e.shadowRoot, sel, out, depth + 1); });
    } catch (e) { /* 無視 */ }
    return out;
  }
  function shadowHosts(doc) {
    const h = [];
    try { doc.querySelectorAll('*').forEach((e) => { if (e.shadowRoot) h.push(e.tagName.toLowerCase()); }); } catch (e) { /* 無視 */ }
    return h;
  }
  // 「Dock Door Number」というラベルを探す（文字が複数の要素に分かれていても拾う）
  function findDoorLabel(doc) {
    const tw = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) {
      const t = tw.currentNode.nodeValue.trim();
      if (t && t.length <= 40 && DOOR_LABEL_RE.test(t)) return tw.currentNode;
    }
    for (const e of deepAll(doc, 'label,legend,span,div,p,td,th,h1,h2,h3,h4,h5')) {
      const t = txtOf(e);
      if (!t || t.length > 40 || !DOOR_LABEL_RE.test(t)) continue;
      if (!innerMost(e, t)) continue;
      return e;
    }
    return null;
  }
  // いちばん内側の要素だけを残す（親子で同じ文字を持つときは子を採る）
  const innerMost = (el, t) => ![...el.children].some((c) => txtOf(c) === t);

  // 編集画面の下にある「Day Schedule View」の表は、ドック番号（4桁）が並ぶため誤認しやすい。
  // その表の枠を見つけて、探索から外す。
  const SCHED_RE = /day\s*schedule\s*view|^(hide|show)\s*schedule$/i;
  function schedRegion(doc) {
    let mark = null;
    for (const e of deepAll(doc, 'button,div,span,h1,h2,h3,h4,p,td,th,a')) {
      const t = txtOf(e);
      if (!t || t.length > 40 || !SCHED_RE.test(t)) continue;
      if (!innerMost(e, t)) continue;
      mark = e; break;
    }
    if (!mark) return null;
    // 番号が6個以上並んでいて、かつ「Dock Door Number」の欄を含まない枠だけを表とみなす
    const looksGrid = (n) => {
      if (!n || DOOR_LABEL_RE.test(n.textContent || '')) return false;
      let c = 0;
      for (const x of deepAll(n, 'th,td,div,span')) { if (/^\d{3,6}$/.test(txtOf(x))) c++; if (c >= 6) break; }
      return c >= 6;
    };
    for (const e of deepAll(doc, 'table,div,section,ul,tbody')) {      // 見出しより後ろにある表
      let after = false;
      try { after = !!(mark.compareDocumentPosition(e) & 4); } catch (x) { after = false; }
      if (after && looksGrid(e)) return e;
    }
    let n = mark.parentElement;
    for (let i = 0; i < 8 && n; i++, n = n.parentElement) if (looksGrid(n)) return n;
    return null;
  }
  const inRegion = (reg, el) => !!(reg && (reg === el || reg.contains(el)));

  // 編集画面は下までスクロールされた状態で開くことがあるので、いちど上へ戻す
  function scrollToTop(doc) {
    try {
      const win = doc.defaultView;
      if (win && win.scrollTo) win.scrollTo(0, 0);
      [doc.scrollingElement, doc.documentElement, doc.body].forEach((e) => { if (e) e.scrollTop = 0; });
      let n = 0;
      for (const e of deepAll(doc, 'div,main,section')) {
        if (e.clientHeight < 300 || e.scrollTop <= 0) continue;
        if (e.scrollHeight <= e.clientHeight + 4) continue;
        e.scrollTop = 0;
        if (++n >= 5) break;
      }
    } catch (e) { /* 無視 */ }
  }

  // ネイティブselectを探す
  function findDoorSelect(doc) {
    const sels = deepAll(doc, 'select').filter(isShown);
    if (!sels.length) return null;
    for (const s of sels) {
      const key = [s.name, s.id, s.getAttribute('aria-label'), s.getAttribute('data-testid')].filter(Boolean).join(' ');
      if (/type/i.test(key)) continue;
      if (/door/i.test(key) && /(number|num|no\b)/i.test(key)) return s;
    }
    const label = findDoorLabel(doc);
    if (label) {
      const after = sels.filter((s) => { try { return (label.compareDocumentPosition(s) & 4) !== 0; } catch (e) { return false; } });
      if (after.length) return after[0];
    }
    const numeric = sels.filter((s) => {
      const o = [...s.options].map((x) => (x.textContent || '').trim()).filter(Boolean);
      return o.length >= 2 && o.filter((x) => /^\d{3,5}$/.test(x)).length >= Math.max(2, Math.floor(o.length * 0.7));
    });
    return numeric[0] || null;
  }

  // 値らしい表示（番号 or「Select door...」）の要素を集める
  function doorValueCandidates(doc) {
    const out = [];
    const reg = schedRegion(doc);
    for (const e of deepAll(doc, '[role="combobox"],[aria-haspopup],button,input,div,span,p,td')) {
      const t = txtOf(e);
      if (!t || t.length > 24) continue;
      if (!/^\d{3,6}$/.test(t) && !DOOR_PLACEHOLDER_RE.test(t)) continue;
      if (!isShown(e)) continue;
      if (inRegion(reg, e)) continue;          // 下のDay Scheduleの表は対象外
      if (!innerMost(e, t)) continue;
      out.push(e);
      if (out.length >= 40) break;
    }
    return out;
  }
  // クリックで開くカスタムの選択欄を探す。
  // ラベルと同じ枠（先祖）に入っているものを最優先し、無ければラベルより後ろの最初の候補を使う。
  function findDoorCombo(doc) {
    const cands = doorValueCandidates(doc);
    for (const e of cands) {
      let n = e.parentElement;
      for (let i = 0; i < 5 && n; i++, n = n.parentElement) {
        const tt = n.textContent || '';
        if (tt.length > 400) break;             // 大きすぎる枠は手がかりにならない
        if (DOOR_LABEL_RE.test(tt)) return e;
      }
    }
    const label = findDoorLabel(doc);
    if (label) {
      for (const e of cands) {
        try { if (label.compareDocumentPosition(e) & 4) return e; } catch (x) { /* 無視 */ }
      }
    }
    return null;
  }

  // 入力欄（selectでもカスタムでも同じように扱う）
  function findDoorControl(doc) {
    const s = findDoorSelect(doc);
    if (s) return { kind: 'select', el: s, text: selText(s) };
    const c = findDoorCombo(doc);
    if (c) return { kind: 'combo', el: c, text: txtOf(c) };
    return null;
  }
  const ctrlText = (c) => (c.kind === 'select' ? selText(c.el) : txtOf(c.el));

  // 開いた一覧から、指定の番号の行を探す
  function findDoorOption(doc, target) {
    const reg = schedRegion(doc);
    // 1.61.3：一覧の行（role="option"）を先に探す（画面のほかの場所の同じ番号を押さないように）
    for (const e of deepAll(doc, '[role="option"]')) {
      if (isShown(e) && (txtOf(e) === target || txtOf(e).split(/\s+/)[0] === target)) return e;
    }
    for (const e of deepAll(doc, '[role="option"],li,button,div,span,td,p')) {
      const t = txtOf(e);
      if (t !== target) continue;
      if (!isShown(e)) continue;
      if (inRegion(reg, e)) continue;
      if (!innerMost(e, t)) continue;
      return e;
    }
    return null;
  }
  // 開いた一覧に並んでいる番号（3〜6桁の数字）を集める。skip は入力欄そのもの
  function listDoorOptions(doc, skip) {
    const seen = [];
    const reg = schedRegion(doc);
    for (const e of deepAll(doc, '[role="option"],li,button,div,span,td,p')) {
      if (skip && (e === skip || e.contains(skip) || skip.contains(e))) continue;
      const t = txtOf(e);
      if (!/^\d{3,6}$/.test(t)) continue;
      if (!isShown(e)) continue;
      if (inRegion(reg, e)) continue;
      if (!innerMost(e, t)) continue;
      if (!seen.includes(t)) seen.push(t);
    }
    return seen;
  }
  // 番号が並んでいる、スクロールできる枠を探す
  function findOptionBox(doc) {
    const reg = schedRegion(doc);
    for (const e of deepAll(doc, 'div,ul,ol,tbody,section')) {
      if (e.scrollHeight <= e.clientHeight + 4) continue;
      if (!isShown(e)) continue;
      if (inRegion(reg, e)) continue;
      let n = 0;
      for (const c of e.children) if (/^\d{3,6}$/.test(txtOf(c))) n++;
      if (n >= 3) return e;
    }
    return null;
  }
  // 一覧を下まで送りながら番号を集める。done(全部読めたか)
  function scrollOptions(doc, skip, seen, done) {
    listDoorOptions(doc, skip).forEach((t) => { if (!seen.includes(t)) seen.push(t); });
    const box = findOptionBox(doc);
    if (!box) { done(seen.length > 0); return; }
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) { done(true); return; }
    box.scrollTop += Math.max(40, box.clientHeight - 24);
    setTimeout(() => scrollOptions(doc, skip, seen, done), 160);
  }

  // 保存を断られたときに画面へ出る文言を拾う（重複・時間帯の競合など）
  const ALERT_RE = /(already|in use|occupied|conflict|overlap|not available|unavailable|cannot|can't|failed|invalid|required|error|重複|使用中|できません|失敗|エラー|選択してください|必須)/i;
  function findAlertText(doc) {
    const out = [];
    const cands = deepAll(doc, '[role="alert"],[role="alertdialog"],[aria-live],.error,.alert,.danger,.warning,[class*="error"],[class*="alert"],[class*="danger"]');
    for (const e of cands) {
      const t = txtOf(e);
      if (!t || t.length < 5 || t.length > 300) continue;
      if (!ALERT_RE.test(t)) continue;
      if (!isShown(e)) continue;
      if (!out.includes(t)) out.push(t);
      if (out.length >= 2) break;
    }
    return out.join(' / ');
  }

  // 保存の前後で本文を比べ、新しく出た短い行を「画面の表示」として拾う
  function bodyLines(doc) {
    const t = (doc.body && doc.body.innerText) || '';
    return t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  }
  function newLines(before, doc) {
    const had = new Set(before || []);
    const out = [];
    for (const l of bodyLines(doc)) {
      if (had.has(l) || l.length < 5 || l.length > 200) continue;
      if (/^\d{1,2}:\d{2}$/.test(l) || /^\d{3,6}$/.test(l)) continue;   // 時刻やドア番号は除く
      if (!out.includes(l)) out.push(l);
      if (out.length >= 3) break;
    }
    return out.join(' / ');
  }

  function findSaveButton(doc) {
    const cands = [];
    for (const el of deepAll(doc, 'button,[role="button"],input[type="submit"],alchemy-button,a')) {
      const t = ((el.textContent || el.value || '')).trim();
      if (!/^(save|保存|save\s+changes|update)$/i.test(t)) continue;
      if (!isShown(el)) continue;
      if ([...el.children].some((ch) => /^(save|保存)$/i.test((ch.textContent || '').trim()))) continue;
      cands.push(el);
    }
    if (!cands.length) return null;
    return cands.find((el) => el.parentElement && /cancel|キャンセル/i.test(el.parentElement.textContent || '')) || cands[0];
  }

  // 詳細画面の「Dock Door」の値を読む（編集画面では空が返る）
  function readDoorText(doc) {
    const tw = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let after = false, n = 0;
    while (tw.nextNode()) {
      const t = tw.currentNode.nodeValue.trim();
      if (!t) continue;
      if (!after) { if (/^dock\s*door\s*:?$/i.test(t)) after = true; continue; }
      if (/^(current|last|location|status|barcode|details|shipment|audit)/i.test(t)) return '';
      if (/^\d{3,6}$/.test(t)) return t;
      if (++n > 6) return '';
    }
    return '';
  }

  // Reactの制御下でも値が入るように、ネイティブのsetterで設定してからイベントを送る
  function setSelectValue(sel, val) {
    const win = sel.ownerDocument.defaultView || window;
    const opt = [...sel.options].find((o) => (o.value || '').trim() === val || (o.textContent || '').trim() === val);
    if (!opt) return false;
    try {
      const d = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value');
      if (d && d.set) d.set.call(sel, opt.value); else sel.value = opt.value;
    } catch (e) { sel.value = opt.value; }
    const Ev = win.Event || Event;
    sel.dispatchEvent(new Ev('input', { bubbles: true }));
    sel.dispatchEvent(new Ev('change', { bubbles: true }));
    return true;
  }

  // 選択肢の一覧を、着車プランが照合できるように保存する
  function saveDoorOptions(list, cb) {
    const l = (list || []).map(String).filter((t) => /^\d{3,6}$/.test(t));
    if (!l.length) { if (cb) cb(false, '数字の選択肢が見つかりません'); return; }
    dockRequest('PUT', DOCK.OPT_PATH, { list: l, at: Date.now(), site: getSite(), by: myLabel() },
      (ok, info) => { if (cb) cb(ok, ok ? `${l.length}件を保存しました: ${l.join(', ')}` : `保存に失敗: ${info}`); });
  }

  // 見えないiframeで編集画面を開き、Dock Door Number を変更して保存する
  function runDoorCommand(cmd, done) {
    // 第1候補（cmd.door）が使えなければ、同じフロアの次の候補（cmd.alts）を順に試す
    const cands = [cmd.door].concat(Array.isArray(cmd.alts) ? cmd.alts : [])
      .map((x) => String(x == null ? '' : x).trim())
      .filter((x) => /^\d{3,6}$/.test(x))
      .filter((x, i, arr) => arr.indexOf(x) === i)
      .slice(0, 5);
    if (!cands.length) { done(false, `ドック番号が不正です（${cmd.door || '空'}）`); return; }
    let ci = 0, target = cands[0];
    const tried = [];
    const url = editUrlFor(cmd.id);
    if (!url) { done(false, '編集画面のURLが分かりません'); return; }

    const frame = h('iframe', { src: url, referrerpolicy: 'same-origin', class: 'isa-work-frame' });
    document.body.appendChild(frame);
    let finished = false;
    const finish = (ok, msg, used) => {
      if (finished) return;
      finished = true;
      try { frame.remove(); } catch (e) { /* 無視 */ }
      done(ok, msg, used);
    };
    const t0 = Date.now();
    setTimeout(() => finish(false, 'タイムアウトしました（5分）'), 300000);

    let phase = 'open';        // open → verify
    let orig = '', alertMsg = '', beforeLines = null;
    let setCount = 0, saveWait = 0, saveAt = 0, reloaded = false;
    let comboOpen = false, comboAt = 0, comboTries = 0, optsSaved = false; let optPicks = 0;   // 1.61.3
    let comboScrolls = 0; let seenOpts = [];

    // いまの候補が使えないとき、同じフロアの次の候補へ移る
    const tryNext = (reason) => {
      tried.push(`${target}（${reason}）`);
      if (ci + 1 >= cands.length) {
        finish(false, `同じフロア・同じ時間に空いているドアがありません。試した番号: ${tried.join(' / ')}`
          + (cands.length === 1 ? '（代わりの候補が無い状態で送られています）' : ''));
        return;
      }
      ci++; target = cands[ci];
      phase = 'open';
      setCount = 0; saveWait = 0; saveAt = 0; reloaded = false; alertMsg = '';
      comboOpen = false; comboAt = 0; comboTries = 0; comboScrolls = 0; seenOpts = []; optPicks = 0;
      revState = `${cmd.id}: ${cands[ci - 1]} が使えないため ${target} を試します…`;
      scheduleCheck();
      try { frame.src = url; } catch (e) { /* 無視 */ }
      setTimeout(tick, 2500);
    };

    const tick = () => {
      if (finished) return;
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body || !(doc.body.innerText || '').trim()) {
        if (Date.now() - t0 > 60000) { finish(false, '編集画面を開けませんでした'); return; }
        setTimeout(tick, 700);
        return;
      }

      if (phase === 'verify') {
        if (!reloaded && !alertMsg) alertMsg = findAlertText(doc) || newLines(beforeLines, doc);   // 断られた理由が画面に出ていれば拾う
        const shown = readDoorText(doc);
        if (shown) {
          if (shown === target) {
            finish(true, `${orig || '不明'} → ${target} に変更しました`
              + (ci ? `（${cands.slice(0, ci).join(', ')} は使えませんでした）` : ''), target);
            return;
          }
          tryNext(alertMsg || `${shown} のまま`);
          return;
        }
        if (!reloaded && Date.now() - saveAt > 9000) {
          reloaded = true;
          revState = `${cmd.id}: 保存しました。結果を確認しています…`;
          scheduleCheck();
          try { frame.src = detailUrlFor(cmd.id); } catch (e) { /* 無視 */ }
          setTimeout(tick, 3000);
          return;
        }
        if (Date.now() - t0 > 140000) { finish(false, '保存の結果を確認できませんでした'); return; }
        setTimeout(tick, 1000);
        return;
      }

      let ctrl = findDoorControl(doc);
      if (!ctrl) {
        scrollToTop(doc);                 // 下までスクロールされた状態で開くことがある
        ctrl = findDoorControl(doc);
      }
      if (!ctrl) {
        // 透明のままだと描画しない画面があるため、8秒待っても見つからなければ一時的に表示する
        if (Date.now() - t0 > 8000 && !frame.classList.contains('show')) {
          frame.classList.add('show');
          revState = `${cmd.id}: 画面を表示して操作しています…`;
          scheduleCheck();
        }
        if (Date.now() - t0 > 60000) {
          finish(false, `Dock Door Number の欄が見つかりません（select ${deepAll(doc, 'select').length}個 / ラベル ${findDoorLabel(doc) ? 'あり' : 'なし'} / shadow ${shadowHosts(doc).length}個 / 本文${(doc.body.innerText || '').trim().length}文字）`);
          return;
        }
        setTimeout(tick, 700);
        return;
      }
      const cur = ctrlText(ctrl);
      if (!orig) orig = cur;

      if (cur === target) {
        const save = findSaveButton(doc);
        if (!save) {
          if (++saveWait < 10) { setTimeout(tick, 700); return; }
          finish(false, 'Saveボタンが見つかりません');
          return;
        }
        revState = `${cmd.id}: ${orig} → ${target} を保存しています…`;
        scheduleCheck();
        phase = 'verify';
        saveAt = Date.now();
        beforeLines = bodyLines(doc);          // 保存前の本文を控える
        try { save.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* 無視 */ }
        clickEl(shadowClickable(save) || save);
        setTimeout(tick, 2500);
        return;
      }

      if (ctrl.kind === 'select') {
        if (!optsSaved) { optsSaved = true; saveDoorOptions([...ctrl.el.options].map((o) => (o.textContent || '').trim())); }
        if (![...ctrl.el.options].some((o) => (o.textContent || '').trim() === target || (o.value || '').trim() === target)) {
          tryNext('選択肢にない');
          return;
        }
        if (++setCount > 3) { finish(false, `${target} を選んでも戻されます（現在 ${cur}）`); return; }
        if (!setSelectValue(ctrl.el, target)) { finish(false, `${target} を選べませんでした`); return; }
        setTimeout(tick, 900);
        return;
      }

      // カスタムの選択欄：クリックで開いて、一覧から選ぶ
      if (!comboOpen) {
        if (++comboTries > 4) { finish(false, `選択欄を開けませんでした（表示 ${cur}）`); return; }
        revState = `${cmd.id}: 選択欄を開いています…`;
        scheduleCheck();
        try { ctrl.el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* 無視 */ }
        const cEl = shadowClickable(ctrl.el) || ctrl.el;
        if (comboTries === 1) clickEl(cEl);   // 前の画面（クリックで開く）にも対応
        if (!comboExpanded(ctrl.el)) openCombo(ctrl.el, comboTries);
        comboOpen = true; comboAt = Date.now();
        setTimeout(tick, 900);
        return;
      }
      listDoorOptions(doc, ctrl.el).forEach((t) => { if (!seenOpts.includes(t)) seenOpts.push(t); });
      const opt = findDoorOption(doc, target);
      if (opt) {
        revState = `${cmd.id}: ${orig} → ${target} を選んでいます…`;
        scheduleCheck();
        const oEl = shadowClickable(opt) || opt;
        if (++optPicks <= 1) mouseTo(oEl);
        else {
          // マウスで選べなかったとき：↓キーで目的の行まで送って Enter
          let k = 0;
          keyTo(ctrl.el, 'ArrowDown', 'ArrowDown', 40);
          if (activeOptText(doc, ctrl.el)) {   // 選ばれかけている行が読めるときだけ（読めないまま送ると違う行で Enter してしまう）
            while (k++ < 120 && activeOptText(doc, ctrl.el) !== target) keyTo(ctrl.el, 'ArrowDown', 'ArrowDown', 40);
            if (activeOptText(doc, ctrl.el) === target) keyTo(ctrl.el, 'Enter', 'Enter', 13);
          }
        }
        if (optPicks > 3) { finish(false, `${target} を選べませんでした（一覧は開けました）`); return; }
        comboOpen = false;
        setTimeout(tick, 1200);
        return;
      }
      // 一覧が長いときは下へ送りながら探す
      const box = findOptionBox(doc);
      if (box && box.scrollTop + box.clientHeight < box.scrollHeight - 2 && ++comboScrolls <= 40) {
        box.scrollTop += Math.max(40, box.clientHeight - 24);
        setTimeout(tick, 200);
        return;
      }
      if (Date.now() - comboAt > 8000 || (box && comboScrolls)) {
        if (seenOpts.length) {
          if (!optsSaved) { optsSaved = true; saveDoorOptions(seenOpts); }   // 最後まで送ったので全件
          tryNext('選択肢にない');
          return;
        }
        comboOpen = false; comboScrolls = 0;   // 開けていなかったとみなして押し直す
      }
      setTimeout(tick, 700);
    };
    setTimeout(tick, 1800);
  }

  // 編集画面の構造を調べる（保存はしない。選択欄は開くだけ）
  function analyzeEdit(id, cb, wantOptions) {
    const url = editUrlFor(id);
    if (!url) { cb('編集画面のURLが分かりません'); return; }
    const frame = h('iframe', { src: url, referrerpolicy: 'same-origin', class: 'isa-work-frame' });
    document.body.appendChild(frame);
    let done2 = false;
    const finish = (msg, opts) => { if (done2) return; done2 = true; try { frame.remove(); } catch (e) { /* 無視 */ } cb(msg, opts); };
    const t0 = Date.now();
    setTimeout(() => finish('タイムアウトしました（60秒）'), 60000);
    let opened = false, openAt = 0;
    const tick = () => {
      if (done2) return;
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body || !(doc.body.innerText || '').trim()) {
        if (Date.now() - t0 > 40000) { finish('編集画面を開けませんでした'); return; }
        setTimeout(tick, 800); return;
      }
      let ctrl = findDoorControl(doc);
      if (!ctrl) { scrollToTop(doc); ctrl = findDoorControl(doc); }
      if (!ctrl && Date.now() - t0 < 25000) { setTimeout(tick, 800); return; }
      if (ctrl && !opened) {
        if (!frame.classList.contains('show')) frame.classList.add('show');   // 描画されないことがあるため表示する
        try { ctrl.el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* 無視 */ }
        clickEl(shadowClickable(ctrl.el) || ctrl.el);
        if (!comboExpanded(ctrl.el)) openCombo(ctrl.el, 1);
        opened = true; openAt = Date.now();
        setTimeout(tick, 1200);
        return;
      }
      const sels = deepAll(doc, 'select');
      const L = [`スクリプト v${VER}`, `URL: ${url}`];
      L.push(`本文 ${(doc.body.innerText || '').trim().length}文字 / select ${sels.length}個 / shadow ${shadowHosts(doc).length}個${shadowHosts(doc).length ? `（${[...new Set(shadowHosts(doc))].slice(0, 8).join(',')}）` : ''}`);
      L.push(`「Dock Door Number」のラベル: ${findDoorLabel(doc) ? 'あり' : 'なし'} / 下のDay Scheduleの表: ${schedRegion(doc) ? '除外しました' : 'なし'}`);
      sels.forEach((sx, i) => {
        const o = [...sx.options].map((x) => (x.textContent || '').trim()).filter(Boolean);
        L.push(`  select[${i}] name=${sx.name || '-'} id=${sx.id || '-'} 現在=${selText(sx)} 選択肢${o.length}件: ${o.slice(0, 12).join(',')}${o.length > 12 ? '…' : ''}`);
      });
      const desc = (el) => {
        const cls = (el.className && el.className.baseVal != null ? el.className.baseVal : el.className) || '';
        return `<${el.tagName.toLowerCase()}> "${txtOf(el).slice(0, 20)}" role=${el.getAttribute('role') || '-'} class=${String(cls).slice(0, 40) || '-'}`;
      };
      if (ctrl) {
        L.push(`入力欄: ${ctrl.kind === 'select' ? 'select' : 'カスタム'} 現在=${ctrlText(ctrl)} ${desc(ctrl.el)}`);
      } else {
        L.push('入力欄: 見つかりません');
        const body = doc.body.innerText || '';
        L.push(`本文に含まれる語: Dock Door Number=${/dock\s*door\s*number/i.test(body) ? 'あり' : 'なし'} / Dock Location=${/dock\s*location/i.test(body) ? 'あり' : 'なし'} / Select door=${/select\s*door/i.test(body) ? 'あり' : 'なし'}`);
        const cands = doorValueCandidates(doc);
        L.push(`値らしい表示の候補: ${cands.length}件`);
        cands.slice(0, 12).forEach((e, i) => L.push(`  候補[${i}] ${desc(e)}`));
        const near = [];
        for (const e of deepAll(doc, 'div,span,label,p,td')) {
          const t = txtOf(e);
          if (!t || t.length > 30 || !/door/i.test(t)) continue;
          if (!innerMost(e, t)) continue;
          if (!near.includes(t)) near.push(t);
          if (near.length >= 10) break;
        }
        L.push(`「door」を含む短い文字: ${near.join(' / ') || 'なし'}`);
      }
      const report = (opts, full) => {
        L.push(`選択肢として読めた番号: ${opts.length}件${full ? '' : '（途中まで）'}${opts.length ? ` — ${opts.join(', ')}` : '（開いた一覧が読めませんでした）'}`);
        const sv = findSaveButton(doc);
        L.push(`Saveボタン: ${sv ? `見つかりました（${(sv.textContent || '').trim()}）` : '見つかりません'}`);
        finish(L.join('\n'), wantOptions && full ? opts : (wantOptions ? [] : undefined));
      };
      if (ctrl && ctrl.kind === 'select') {
        report([...ctrl.el.options].map((o) => (o.textContent || '').trim()).filter((t) => /^\d{3,6}$/.test(t)), true);
        return;
      }
      const seen = [];
      scrollOptions(doc, ctrl ? ctrl.el : null, seen, (full) => report(seen, full));
    };
    setTimeout(tick, 2200);
  }

  // 指示を1件だけ確保して実行する
  function claimAndRunDoor(key, cmd) {
    setRevBusy(true, cmd && cmd.id ? String(cmd.id) : '');
    dockRequest('PATCH', `${DOCK.DOOR_PATH}/${key}`, { state: 'running', claimedBy: TAB_ID, claimAt: Date.now() }, (ok, info) => {
      if (!ok) { setRevBusy(false); revState = `指示を受け取れませんでした: ${info}`; scheduleCheck(); return; }
      setTimeout(() => {
        dockRequest('GET', `${DOCK.DOOR_PATH}/${key}`, null, (ok2, text) => {
          let c = null;
          try { c = JSON.parse(text || 'null'); } catch (e) { c = null; }
          if (!ok2 || !c || c.claimedBy !== TAB_ID) { setRevBusy(false); return; }   // 別のタブが実行中
          revState = `${cmd.id} のドックを ${cmd.door} に変更しています…`;
          scheduleCheck();
          runDoorCommand(cmd, (done2, msg, used) => {
            if (done2) pushDoorState(cmd.id, used || cmd.door);     // 実際に入った番号を着車プランへ返す
            GM_setValue(siteKey('doorRanAt'), Date.now());           // ドック反映のあとの一覧の送り直し（pollDoorCommands で）
            if (cmd.date && /^\d{4}-\d{2}-\d{2}$/.test(String(cmd.date))) GM_setValue(siteKey('doorRanDate'), String(cmd.date));   // 反映した計画の日付（着車プラン 12/7〜）
            revState = `${cmd.id} ドック${done2 ? '変更しました' : '変更できませんでした'}: ${msg}`;
            dockRequest('PATCH', `${DOCK.DOOR_PATH}/${key}`, {
              state: done2 ? 'done' : 'error', doneAt: Date.now(), message: msg, usedDoor: used || null, by: TAB_ID,
            }, () => {});
            setRevBusy(false);
            scheduleCheck();
            setTimeout(pollDoorCommands, 1500);     // 続きをすぐ実行する
          });
        });
      }, 400 + Math.floor(Math.random() * 600));
    });
  }

  let doorPolling = false;
  let doorIndexOk = true;
  let doorCleanAt = 0;
  // 古いドック番号指示を削除（マスターPCだけが10分に1回。1回300件まで、残っていれば続けて実行）
  function cleanupDoorCommands(force) {
    if (!isMaster || !doorIndexOk) return;
    const now = Date.now();
    if (!force && now - doorCleanAt < 10 * 60000) return;
    doorCleanAt = now;
    const cutoff = now - DOCK.DOOR_KEEP_H * 3600000;
    const q = `${DOCK.DOOR_PATH}?orderBy=${encodeURIComponent('"at"')}&endAt=${cutoff}&limitToFirst=300`;
    dockRequest('GET', q, null, (ok, text) => {
      if (!ok) { console.warn('[End超過] 古いドック指示の確認に失敗', text); return; }
      let old = null;
      try { old = JSON.parse(text || 'null'); } catch (e) { old = null; }
      const keys = old && typeof old === 'object' ? Object.keys(old) : [];
      if (!keys.length) return;
      const upd = {};
      keys.forEach((k) => { upd[k] = null; });
      dockRequest('PATCH', DOCK.DOOR_PATH, upd, (ok2, info2) => {
        if (!ok2) { console.warn('[End超過] 古いドック指示の削除に失敗', info2); return; }
        log(`古いドック指示を ${keys.length}件 削除`);
        if (keys.length >= 300) setTimeout(() => cleanupDoorCommands(true), 3000);
      });
    });
  }
  function pollDoorCommands() {
    if (doorPolling) return;
    const cfg = getRevCfg();
    if (!cfg.doors) { doorQueue = { n: 0, at: Date.now(), why: '「着車プランのドック反映を受け付ける」がオフです' }; return; }
    if (!revActive()) { doorQueue = { n: 0, at: Date.now(), why: '逆連携がオフ、または連携コードが未入力です' }; return; }
    if (!isTarget()) { doorQueue = { n: 0, at: Date.now(), why: 'Day Scheduleの画面ではありません' }; return; }
    if (!isMaster) { doorQueue = { n: 0, at: Date.now(), why: 'このPCはマスターではありません' }; return; }
    if (revBusy) { doorQueue = { n: doorQueue.n, at: Date.now(), why: `実行中です（${revBusyWhat || '前の指示'}）` }; return; }
    doorPolling = true;
    // 未処理(pending)の指示だけを読む（全件を読むと通信量が膨らむため）。要インデックス: dock/doorCommands の .indexOn ["state","at"]
    const q = doorIndexOk ? `${DOCK.DOOR_PATH}?orderBy=${encodeURIComponent('"state"')}&equalTo=${encodeURIComponent('"pending"')}` : DOCK.DOOR_PATH;
    dockRequest('GET', q, null, (ok, text) => {
      doorPolling = false;
      if (!ok && doorIndexOk && /index/i.test(text || '')) {
        doorIndexOk = false;                    // ルールにインデックスが無い → 全件読みに戻す（Firebaseのルール追加が必要）
        console.warn('[End超過] dock/doorCommands にインデックスがありません。Realtime Databaseのルールに .indexOn ["state","at"] を追加してください');
        setTimeout(pollDoorCommands, 500);
        return;
      }
      if (!ok) { doorQueue = { n: 0, at: Date.now(), why: `指示を読めません: ${text}` }; return; }
      cleanupDoorCommands();
      let all = null;
      try { all = JSON.parse(text || 'null'); } catch (e) { all = null; }
      if (!all || typeof all !== 'object') { doorQueue = { n: 0, at: Date.now(), why: '未処理の指示はありません' }; return; }
      const now = Date.now();
      const ng = { code: 0, site: 0, old: 0 };
      const keys = Object.keys(all).filter((k) => {
        const c = all[k];
        if (!c || c.state !== 'pending') return false;
        if (c.code !== cfg.code) { ng.code++; return false; }
        if (c.site && c.site !== getSite()) { ng.site++; return false; }
        if (now - (c.at || 0) >= DOCK.DOOR_MAX_AGE) { ng.old++; return false; }
        return true;
      }).sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      const skipped = [ng.code ? `連携コード違い ${ng.code}件` : '', ng.site ? `サイト違い ${ng.site}件` : '', ng.old ? `期限切れ ${ng.old}件` : '']
        .filter(Boolean).join(' / ');
      doorQueue = { n: keys.length, at: Date.now(), why: keys.length ? '' : (skipped || '未処理の指示はありません') };
      if (keys.length) claimAndRunDoor(keys[0], all[keys[0]]);
      else doorFollowUp(cfg);
    });
  }

  // ドック反映を全部終えて DOOR_FOLLOW_MS たったら、反映した日の一覧を自動で取り込む（1.59.0〜）
  //   今日の分 → ドックダッシュボードが取り込む／翌日の分 → 着車プラン（閉じていればドックダッシュボード）が翌日分に取り込む
  //   今日の分のときは、前のドックダッシュボード向けに「IDX確認・追加」と同じ依頼も出す（新しいドックダッシュボードは使わない）
  function doorFollowUp(cfg) {
    const ran = GM_getValue(siteKey('doorRanAt'), 0);
    if (!ran || Date.now() - ran < DOCK.DOOR_FOLLOW_MS || importBusy) return;
    GM_setValue(siteKey('doorRanAt'), 0);
    const today = ymd(new Date());
    let date = GM_getValue(siteKey('doorRanDate'), '') || today;
    GM_setValue(siteKey('doorRanDate'), '');
    if (date < today) date = today;
    importBusy = true;
    runImport(date, 'ドック反映のあと（自動）', true).then((n) => {
      importState = `${fmtTime(new Date())} ドック反映のあと ${date} を自動で取込（${n}便）`;
    }).catch((e) => { importState = `${fmtTime(new Date())} ドック反映のあとの取込ができず: ${e.message}`; })
      .finally(() => { importBusy = false; scheduleCheck(); });
    if (date === today) dockRequest('PUT', DOCK.DAILY_REQ_PATH, { at: Date.now(), by: 'ドック反映のあと（自動）', code: cfg.code, site: getSite() }, () => {});
  }

  // ---------- IDX から取込（CSV の代わり） ----------
  // 予定一覧の通信（/v1/appointments/search/<サイト>?startDate=&endDate=）を日付を指定して呼び、
  // CSV と同じ列名・書き方の表にして /dock/idxImport/<日付> に置く。反映（予約の入れ替え・履歴）はドックダッシュボード・着車プランが行う
  const IMPORT_HEADERS = ['Appointment Id', 'Load Type', 'Type', 'Carrier', 'CRDD', 'Schedule Date', 'Expected Arrival Date', 'CUT (Critical Unload Time)',
    'Status', 'Pallets', 'Cartons', 'Units', 'Dock', 'Creation Date', 'Trailer Id', 'Freight Type', 'Freight Flags', 'Created By',
    'Arrival Date', 'CheckIn Date', 'Closed Date'];
  const impDt = (x) => (x && x.date ? `${x.date} ${String(x.hour).padStart(2, '0')}:${String(x.minute).padStart(2, '0')} ${x.timeZoneAbbr || 'JST'}` : '');
  const impAttr = (o, k) => (o.attributes && o.attributes[k] && o.attributes[k].value) || '';
  const titleCase = (v) => String(v || '').toLowerCase().replace(/(^|[\s_-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  function impRow(o) {
    const sd = o.appointmentScheduleDates || {};
    const st = impDt(sd.localStartDate), en = impDt(sd.localEndDate);
    const v = {
      'Appointment Id': String(o.inboundShipmentAppointmentId || ''),
      'Load Type': titleCase(impAttr(o, 'CARRIER_LOAD_TYPE')),            // LIVE → Live（CSVと同じ）
      'Type': o.appointmentType || o.isaType || '',
      'Carrier': (o.standardCarrierAlphaCode ? `[${o.standardCarrierAlphaCode}]` : '') + (o.carrierName || ''),
      'CRDD': impDt(o.carrierRequestDeliveryDate),
      'Schedule Date': st + (en ? ' - ' + en : ''),
      'Expected Arrival Date': st,                                           // CSV は予定の開始時刻
      'CUT (Critical Unload Time)': impDt(o.processingDeadline),
      'Status': o.status || '',
      'Pallets': o.palletCount != null ? String(o.palletCount) : '',
      'Cartons': o.cartonCount != null ? String(o.cartonCount) : '',
      'Units': o.unitCount != null ? String(o.unitCount) : '',
      'Dock': o.doorNumber != null && o.doorNumber !== '' ? `${o.doorNumber}[${o.doorTypeId != null ? o.doorTypeId : 1}]` : '',   // 6021[1]（CSVと同じ）
      'Creation Date': impDt(o.creationDate),
      'Trailer Id': o.trailerNumber || '',
      'Freight Type': o.freightType || impAttr(o, 'FreightType'),
      'Freight Flags': /^y/i.test(impAttr(o, 'IS_PALLETIZED')) ? 'Palletized' : '',
      'Created By': o.createdBy || '',
      'Arrival Date': impDt(o.arrivalDate),
      'CheckIn Date': impDt(o.checkInDates && o.checkInDates.localStartDate),
      'Closed Date': impDt(o.closeDate),
    };
    return IMPORT_HEADERS.map((h) => v[h] == null ? '' : String(v[h]));
  }
  function impFind(j) {   // 返ってきた中身から、便（inboundShipmentAppointmentId を持つ物）を集める
    const out = [];
    const walk = (o, d) => {
      if (!o || typeof o !== 'object' || d > 8) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      if (o.inboundShipmentAppointmentId && ID_RE.test(String(o.inboundShipmentAppointmentId))) { out.push(o); return; }
      Object.keys(o).forEach((k) => walk(o[k], d + 1));
    };
    walk(j, 0);
    return out;
  }
  // IDX の通信先。amazon.dev の IDX（idx-website）は画面と通信の場所が違う（idx-backend）。画面の通信を見ていればその場所
  function apiOrigin() {
    if (searchUrl) { try { return new URL(searchUrl, location.href).origin; } catch (e) { /* 下へ */ } }
    return /idx-website/.test(location.hostname) ? `${location.protocol}//${location.hostname.replace('idx-website', 'idx-backend')}` : location.origin;
  }
  function impUrl(date) {
    const q = `criteriaName=SCHEDULE_DATE_RANGE&startDate=${date}&endDate=${date}&isStartInRange=false&includeMilkRun=true`;
    if (searchUrl) return searchUrl.replace(/startDate=[\d-]+/, `startDate=${date}`).replace(/endDate=[\d-]+/, `endDate=${date}`);
    // まだ画面の通信を見ていないとき：amazon.dev の IDX は idx-backend、それ以外は同じ場所
    return `${apiOrigin()}/v1/appointments/search/${getSite() || 'HFO1'}?${q}`;
  }
  let importBusy = false;
  let importState = '';
  async function runImport(date, by, auto, opt) {
    const r = await window.fetch(impUrl(date), { credentials: 'include', headers: { accept: 'application/json', 'content-type': 'application/json' } });
    const t = await r.text();
    if (!r.ok) throw new Error(`IDX の予定一覧を読めません（HTTP${r.status}）`);
    const items = impFind(JSON.parse(t));
    const seen = new Set(), rows = [];
    // ドック9999の便（入荷の作業用に IDX が作る受け皿。運送会社なし・数量0・丸1日の枠で、作られたときから CLOSED のことが多い）は入れない（前の「IDX確認・追加」と同じ）
    const iDk = IMPORT_HEADERS.indexOf('Dock'), is9999 = (row) => /(^|\D)9999(\D|$)/.test(String(row[iDk] || '').trim());
    items.forEach((o) => { const row = impRow(o); if (!row[0] || seen.has(row[0]) || is9999(row)) return; seen.add(row[0]); rows.push(row); });
    const body = { at: Date.now(), date, by: by || myLabel(), auto: !!auto, site: getSite(), ver: VER, headers: IMPORT_HEADERS, rows };
    if (opt && opt.apply) { body.appliedAt = body.at; body.appliedBy = `IDXスクリプト ${VER}`; }   // このスクリプトが入れるので、画面は取り込まない
    const w = await new Promise((res) => dockRequest('PUT', `${DOCK.IMPORT_PATH}/${date}`, body, (ok, info) => res({ ok, info })));
    if (!w.ok) throw new Error(`取り込んだ一覧を保存できません: ${w.info}`);
    if (opt && opt.apply) await applyPlanImport(date, body, opt.apply === 'next');
    return rows.length;
  }
  // 着車プランへ直接入れる（1.61.0〜。23時の翌日・翌々日分）。着車プラン・ドックダッシュボードが開いていなくても入る。
  //   /dock/planMasters/<日付>（着車プランの日付ごとの予約）、翌日分は /dock/nextMaster も。取込の履歴 /dock/importLog/<日付> も残す
  //   （着車プランの取込と同じ形：前の取込と比べた 追加・キャンセル・時刻・ドア・数量）。キャンセル済みの便は入れない。割当（/dock/plans）はさわらない
  async function applyPlanImport(date, body, isNext) {
    const H = body.headers, iSt = H.indexOf('Status'), iId = H.indexOf('Appointment Id');
    const rows = body.rows.filter((r) => !/CANCEL/i.test(String(r[iSt] || '')));
    const name = `${body.by} ${fmtTime(new Date(body.at))}`;
    // 前の取込（同じ日付の planMasters、無ければ翌日分の nextMaster）と比べる
    let prev = jsonOf((await dockP('GET', `dock/planMasters/${date}`)).t);
    if ((!prev || !prev.headers) && isNext) prev = jsonOf((await dockP('GET', 'dock/nextMaster')).t);
    const obj = (HH, RR) => { const hi = Object.values(HH || {}).map(String), ii = hi.indexOf('Appointment Id'); return new Map(Object.values(RR || {}).filter((r) => r && typeof r === 'object').map((r) => [String(r[ii] || ''), Object.fromEntries(hi.map((h, i) => [h, r[i] == null ? '' : String(r[i])]))]).filter(([k]) => k)); };
    const hist = { at: body.at, date, src: 'idx', by: `IDX ${body.by}`, name, count: rows.length, first: false, add: [], cancel: [], time: [], dock: [], qty: [] };
    const a = prev && prev.headers ? obj(prev.headers, prev.rows) : null, b = obj(H, rows);
    // 前の取込が別の日付（翌日分に前日の分が残っている）なら、この日の最初の取込
    const sameDay = a && [...a.values()].some((r) => String(r['Schedule Date'] || '').includes(date.replace(/-/g, '/')) || String(r['Schedule Date'] || '').includes(date));
    if (!a || !a.size || !sameDay) hist.first = true;
    else {
      const sk = (v) => { const m = String(v || '').match(/(\d{1,2}):(\d{2})[^\d]*(?:.*?(\d{1,2}):(\d{2}))?/); return m ? m[1].padStart(2, '0') + ':' + m[2] + (m[3] ? '-' + m[3].padStart(2, '0') + ':' + m[4] : '') : ''; };
      const dk = (v) => { const m = String(v || '').split('[')[0].trim().match(/(\d{3})([12])(?!\d)/); return m ? m[1] + (m[2] === '1' ? 'A' : 'B') : ''; };
      const q = (o) => [o.Pallets, o.Cartons, o.Units].map((v) => String(v || '0')).join('/');
      b.forEach((r, id) => {
        const p = a.get(id); if (!p) { hist.add.push(id); return; }
        const x = sk(p['Schedule Date']), y = sk(r['Schedule Date']); if (x && y && x !== y) hist.time.push({ id, from: x, to: y });
        const dx = dk(p.Dock), dy = dk(r.Dock); if (dy && dx !== dy) hist.dock.push({ id, from: dx, to: dy });
        if (q(p) !== q(r)) hist.qty.push({ id, from: q(p), to: q(r) });
      });
      a.forEach((p, id) => { if (!b.has(id)) hist.cancel.push(id); });
    }
    const M = { headers: H, rows, name, savedAt: body.at, date, from: 'idx' };
    const up = {};
    up[`planMasters/${date}`] = M;
    if (isNext) up.nextMaster = { from: 'idx', headers: H, rows, name, savedAt: body.at };
    if (hist.first) up[`importLog/${date}`] = { [String(hist.at)]: hist }; else up[`importLog/${date}/${hist.at}`] = hist;
    const w = await dockP('PATCH', 'dock', up);
    if (!w.ok) throw new Error(`着車プランへ入れられません: ${w.t}`);
    if (iId < 0) throw new Error('一覧に Appointment Id がありません');
  }
  // 依頼（/dock/idxImportReq）を見て取り込む。マスターPCだけ
  function pollImportReq() {
    if (!revActive() || !isTarget() || !isMaster || importBusy) return;
    dockRequest('GET', DOCK.IMPORT_REQ_PATH, null, (ok, text) => {
      if (!ok) return;
      let q = null; try { q = JSON.parse(text || 'null'); } catch (e) { q = null; }
      if (!q || !q.at || q.state === 'done' || q.state === 'error' || q.state === 'running') return;
      if (Date.now() - q.at > 5 * 60000) return;   // 古い依頼
      if (q.code !== getRevCfg().code || (q.site && q.site !== getSite())) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(q.date || ''))) return;
      importBusy = true;
      dockRequest('PATCH', DOCK.IMPORT_REQ_PATH, { state: 'running', claimAt: Date.now(), claimedBy: myLabel() }, () => {
        runImport(q.date, q.by || myLabel(), false).then((n) => {
          importState = `${fmtTime(new Date())} ${q.date} を取込（${n}便・${q.by || ''}）`;
          dockRequest('PATCH', DOCK.IMPORT_REQ_PATH, { state: 'done', doneAt: Date.now(), count: n }, () => {});
        }).catch((e) => {
          importState = `${fmtTime(new Date())} 取込できず: ${e.message}`;
          dockRequest('PATCH', DOCK.IMPORT_REQ_PATH, { state: 'error', doneAt: Date.now(), message: e.message }, () => {});
        }).finally(() => { importBusy = false; scheduleCheck(); });
      });
    });
  }
  // 自動の取込（5分ごとに見て、それぞれ1日1回。失敗したら5分後にやり直し）
  //   0時  … 今日の分（ドックダッシュボードが反映。閉じていれば次に開いたときに反映）
  //   8時  … 今日の分をもう1回（前の「IDX確認・追加」の代わり。朝までの変更とCSVとの違いが履歴に残る）
  //   22時 … 翌日の分（着車プランの翌日分。着車プランが閉じていればドックダッシュボードが翌日分に入れる）
  function autoImport() {
    if (!revActive() || !isTarget() || !isMaster || importBusy) return;
    const now = new Date(), today = ymd(now), h = now.getHours();
    const dd = (n) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
    const slots = [
      { key: 'autoImportDone', hour: DOCK.IMPORT_AUTO_HOUR, date: today, by: '0時の自動取込' },
      { key: 'autoImportMorning', hour: DOCK.IMPORT_MORNING_HOUR, date: today, by: '8時の自動取込' },
    ];
    // 今日の分（0時・8時）を先に。遅れていたら一番新しい分だけ
    const s = slots.filter((x) => h >= x.hour && GM_getValue(siteKey(x.key), '') !== today).pop();
    if (s) {
      importBusy = true;
      runImport(s.date, s.by, true).then((n) => {
        slots.forEach((x) => { if (x.hour <= s.hour) GM_setValue(siteKey(x.key), today); });   // 前の時間帯の分は、もう取り込まない
        importState = `${fmtTime(new Date())} ${s.by} ${s.date}（${n}便）`;
      }).catch((e) => { importState = `${fmtTime(new Date())} ${s.by}ができず: ${e.message}（5分後にやり直し）`; })
        .finally(() => { importBusy = false; scheduleCheck(); });
      return;
    }
    // 23時：翌日・翌々日の一覧を読み、このスクリプトが着車プランへ入れる（画面が開いていなくても入る）
    // 23時に動けなかったとき（マスターPCが止まっていた・23時直前に入れ替えた等）は、朝6時までにやり直す（0時を過ぎたら、新しい翌日・翌々日の分）
    // 印は「どの夜の分か」（23時台は今日、0〜5時は前日の日付）。前の版の22時の印（autoImportNext）とは別にする
    const H = DOCK.IMPORT_NEXT_HOUR, late = h < DOCK.PF_NIGHT_TO;
    if (!(h >= H || late)) return;
    const night = h >= H ? today : dd(-1), key = siteKey('autoImportPlan');
    if (GM_getValue(key, '') === night) return;
    const d1 = dd(1), d2 = dd(2), by = `${H}時の自動取込（翌日・翌々日）${late ? '（遅れて）' : ''}`;
    importBusy = true;
    (async () => {
      const a = await runImport(d1, by, true, { apply: 'next' });
      const b = await runImport(d2, by, true, { apply: 'saved' });
      return `${d1.slice(5)} ${a}便・${d2.slice(5)} ${b}便`;
    })().then((n) => {
      GM_setValue(key, night);
      importState = `${fmtTime(new Date())} ${by}（${n}）`;
    }).catch((e) => { importState = `${fmtTime(new Date())} ${by}ができず: ${e.message}（5分後にやり直し）`; })
      .finally(() => { importBusy = false; scheduleCheck(); });
  }

  // ---------- 商品（FCリサーチ）の確認 ----------
  // 依頼：/dock/poReq/<ISA>（着車プランの小窓の「確認」、CSV取り込み後のまとめての依頼 bulk:true）
  //   → IDX の予約の情報（API）で PO を読む → FCリサーチの商品発注書を直接読む → /dock/poInfo/<ISA> = {at, pos, tables, err, by, sec}
  // 画像：/dock/imgReq/<ASIN>（小窓で商品を押したとき）→ FCリサーチの「製品」欄 → /dock/poImg/<ASIN> = {i: 画像のファイル名, at}
  // IDX も FCリサーチも読むだけ。画面には触らないので、ステータス変更と同時に動いても邪魔しない
  // マスターPCのブラウザが FCリサーチにログインしていれば、FCリサーチのタブは閉じていてよい
  let poBusy = false;
  let poState = '';
  let imgBusy = false, imgSeenAt = 0, imgTick = 0;
  const PO_FCR_LOGIN = 'FCリサーチにログインしていません（マスターPCで FCリサーチを開いてログインし直してください）';
  const dockP = (m, path, body) => new Promise((res) => dockRequest(m, path, body, (ok, t) => res({ ok, t })));
  const jsonOf = (t) => { try { return JSON.parse(t || 'null'); } catch (e) { return null; } };
  const fcrPost = (kind, s) => new Promise((res) => {
    GM_xmlhttpRequest({
      method: 'POST', url: `${FCR.ORIGIN}/${getSite() || 'HFO1'}/results/${kind}`, data: `s=${encodeURIComponent(s)}`, timeout: 30000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      onload: (r) => res({ st: r.status, text: r.responseText || '', to: r.finalUrl || '' }),
      onerror: () => res({ st: 0, text: '', err: '通信エラー' }),
      ontimeout: () => res({ st: 0, text: '', err: 'タイムアウト' }),
    });
  });
  // ログインが切れているときは、ログイン画面に飛ばされる（または表の代わりにログインの案内が返る）
  const fcrLoginGone = (r) => /midway|sign.?in|login/i.test(r.to || '') || (!/<table/i.test(r.text) && /midway/i.test(r.text.slice(0, 6000)));

  // IDX の予約の情報から PO を読む（画面と同じログインで読める。1件 0.1秒ほど）
  async function idxPos(id) {
    try {
      const r = await window.fetch(`${apiOrigin()}/v1/appointment-shipment-summary/${getSite() || 'HFO1'}/${id}`, { credentials: 'include', headers: { accept: 'application/json' } });
      const j = jsonOf(await r.text());
      if (!r.ok || !j) return { ok: false, err: `IDX で PO を読めません（HTTP${r.status}）` };
      return { ok: true, pos: [...new Set([].concat(j.purchaseOrders || []).map(String).filter(Boolean))] };
    } catch (e) { return { ok: false, err: `IDX で PO を読めません（${e && e.message}）` }; }
  }
  // 商品発注書の表。見出しの行と中身の行が別の表に分かれていることがあるので、列数で合わせる
  function parsePoItems(html) {
    const d = new DOMParser().parseFromString(html || '', 'text/html');
    const all = [...d.querySelectorAll('table')];
    let head = null;
    for (const t of all) {
      for (const tr of t.querySelectorAll('tr')) {
        const c = [...tr.cells].map((x) => fcrClean(x.textContent));
        if (c.some((x) => /^SKU$/i.test(x)) && c.some((x) => /受領|残数|タイトル/.test(x))) { head = c; break; }
      }
      if (head) break;
    }
    const rows = [];
    for (const t of all) for (const tr of t.querySelectorAll('tr')) {
      const c = [...tr.cells].map((x) => fcrClean(x.textContent));
      if (head && c.length === head.length && /^[0-9A-Z]{6,12}$/.test(c[0]) && /^[0-9A-Z]{10}$/.test(c[1] || '')) rows.push(c);
    }
    return { head: head || [], rows };
  }
  async function runPoReq(id, st) {
    const by = `${myLabel()} ${VER}`;
    const say = st || ((t) => { poState = t; });
    say(`${id}: PO を読んでいます…`);
    const a = await idxPos(id);
    if (!a.ok) return { at: Date.now(), pos: [], tables: [], err: a.err, by };
    if (!a.pos.length) return { at: Date.now(), pos: [], tables: [], err: 'この便には PO がありません', by };
    const tables = [], errs = [];
    for (const po of a.pos.slice(0, 12)) {
      say(`${id}: FCリサーチで ${po} を調べています…`);
      const r = await fcrPost('purchase-order-item', po);
      if (fcrLoginGone(r)) return { login: true };
      const t = parsePoItems(r.text);
      if (t.rows.length) tables.push({ po, title: '商品発注書', cols: t.head, rows: t.rows.slice(0, 200) });
      else errs.push(`${po}: ${r.err || (r.st !== 200 ? 'HTTP' + r.st : '商品の表がありません')}`);
    }
    return { at: Date.now(), pos: a.pos, tables, err: tables.length ? '' : errs.join(' / '), by };
  }

  // 依頼が溜まっていれば続けて調べる。小窓で押した分（bulk なし）を先に、CSV取り込み後のまとめての分は後で
  async function pollPoReq() {
    const cfg = getRevCfg();
    if (!cfg.po || !revActive() || !isTarget() || !isMaster || poBusy) return;
    poBusy = true;
    try {
      cleanupPo().catch(() => {});
      for (let n = 0; n < 200; n++) {
        if (n && Date.now() - loadedAt > CONFIG.RELOAD_MIN * 60000 + 20 * 60000) break;   // リロードが遅れているときは手を離す
        const g = await dockP('GET', DOCK.PO_REQ_PATH);
        if (!g.ok) { poState = `依頼を読めません: ${g.t}`; break; }
        const all = jsonOf(g.t) || {};
        const now = Date.now(), drop = {};
        const mine = Object.keys(all).filter((k) => {
          const c = all[k];
          if (!c || typeof c !== 'object') return false;
          if (c.code !== cfg.code || (c.site && c.site !== getSite())) return false;
          if (now - (c.at || 0) >= DOCK.PO_MAX_AGE) { drop[k] = null; return false; }   // 期限切れは消す
          if (c.bulk) { drop[k] = null; return false; }   // 取込のあとのまとめての依頼（1.59 までの画面）は受けない。1.60.0〜は先読みで集める
          if (c.state === 'error') return false;
          if (c.state === 'running' && now - (c.claimAt || 0) < 3 * 60000) return false; // 別のタブが実行中
          return /^\d{10,12}$/.test(k);
        }).sort((x, y) => ((all[x].bulk ? 1 : 0) - (all[y].bulk ? 1 : 0)) || ((all[x].at || 0) - (all[y].at || 0)));
        if (Object.keys(drop).length) await dockP('PATCH', DOCK.PO_REQ_PATH, drop);
        if (!mine.length) { if (!n) poState = poState && !/調べて|読んで/.test(poState) ? poState : '依頼はありません'; break; }
        const id = mine[0], atReq = all[id].at || 0;
        const c1 = await dockP('PATCH', `${DOCK.PO_REQ_PATH}/${id}`, { state: 'running', claimedBy: TAB_ID, claimAt: Date.now() });
        if (!c1.ok) break;
        const t0 = Date.now();
        const res = await runPoReq(id);
        if (res.login) {
          // ログイン切れ：残りを全部失敗させずに、この1件だけ知らせて止める（ログインし直せば押し直しで動く）
          await dockP('PATCH', `${DOCK.PO_REQ_PATH}/${id}`, { state: 'error', message: PO_FCR_LOGIN, doneAt: Date.now() });
          poState = `${fmtTime(new Date())} ${PO_FCR_LOGIN}`;
          break;
        }
        res.sec = Math.round((Date.now() - t0) / 100) / 10;
        const w = await dockP('PUT', `${DOCK.PO_INFO_PATH}/${id}`, res);
        if (w.ok) {
          const cur = jsonOf((await dockP('GET', `${DOCK.PO_REQ_PATH}/${id}`)).t);
          if (cur && (cur.at || 0) > atReq) await dockP('PATCH', `${DOCK.PO_REQ_PATH}/${id}`, { state: 'pending' });   // 調べている間に押し直された
          else await dockP('DELETE', `${DOCK.PO_REQ_PATH}/${id}`);
        } else await dockP('PATCH', `${DOCK.PO_REQ_PATH}/${id}`, { state: 'error', message: `結果を保存できません: ${w.t}`, doneAt: Date.now() });
        const left = mine.length - 1;
        poState = `${fmtTime(new Date())} ${id}: ${res.err ? `確認できず（${res.err}）` : `PO ${res.pos.join('・')} ${res.tables.reduce((k, t) => k + t.rows.length, 0)}品目`}（${res.sec}秒）${left ? ` / 残り${left}便` : ''}`;
        scheduleCheck();
      }
    } catch (e) { poState = `商品確認のエラー: ${e && e.message}`; } finally { poBusy = false; }
  }

  // 在庫（FCリサーチの「在庫」欄）：BIN（コンテナ）ごとに数量を合計する。引当（消費者が UNOWNED 以外）の数も数える
  //   → [[BIN, 数量, 引当], ...]（数量の多い順・40か所まで）
  function parseInv(html) {
    const d = new DOMParser().parseFromString(html || '', 'text/html');
    let head = null;
    const rows = [];
    for (const tr of d.querySelectorAll('tr')) {
      const c = [...tr.cells].map((x) => fcrClean(x.textContent));
      if (!head) { if (c.includes('コンテナ') && c.includes('数量')) head = c; continue; }
      if (c.length === head.length) rows.push(c);
    }
    if (!head) return [];
    const ib = head.indexOf('コンテナ'), iq = head.indexOf('数量'), ic = head.indexOf('消費者');
    const m = new Map();
    rows.forEach((r) => {
      const b = r[ib], q = parseInt(String(r[iq]).replace(/,/g, ''), 10) || 0;
      if (!b) return;
      const o = m.get(b) || [b, 0, 0];
      o[1] += q;
      if (ic >= 0 && r[ic] && r[ic] !== 'UNOWNED') o[2] += q;
      m.set(b, o);
    });
    return [...m.values()].sort((x, y) => y[1] - x[1]).slice(0, 40);
  }

  // 商品画像と在庫：押された商品だけ。6件まで同時に
  async function pollImgReq() {
    const cfg = getRevCfg();
    if (!cfg.po || !revActive() || !isTarget() || !isMaster || imgBusy) return;
    imgBusy = true;
    try {
      const g = await dockP('GET', DOCK.IMG_REQ_PATH);
      if (!g.ok) return;
      const all = jsonOf(g.t) || {};
      const now = Date.now(), drop = {};
      const asins = Object.keys(all).filter((k) => {
        const c = all[k];
        if (!c || typeof c !== 'object' || c.code !== cfg.code || (c.site && c.site !== getSite())) return false;
        if (now - (c.at || 0) >= 5 * 60000) { drop[k] = null; return false; }
        return /^[0-9A-Z]{10}$/.test(k);
      }).slice(0, 6);
      if (Object.keys(drop).length) await dockP('PATCH', DOCK.IMG_REQ_PATH, drop);
      if (asins.length) imgSeenAt = Date.now();
      await Promise.all(asins.map(async (asin) => {
        const [r, ri] = await Promise.all([fcrPost('product', asin), fcrPost('inventory', asin)]);
        if (fcrLoginGone(r)) { await dockP('DELETE', `${DOCK.IMG_REQ_PATH}/${asin}`); return; }   // 画像は答えず、着車プラン側は「返事がありません」になる
        const m = r.text.match(/m\.media-amazon\.com\/images\/I\/([A-Za-z0-9+%_-]{6,40})\./);
        const v = { i: m ? m[1] : '', at: Date.now() };
        if (ri.st === 200 && !fcrLoginGone(ri)) { v.inv = parseInv(ri.text); v.invAt = Date.now(); }   // 在庫の欄（BIN ごとの数量）
        if (r.st === 200 || m) await dockP('PUT', `${DOCK.PO_IMG_PATH}/${asin}`, v);
        await dockP('DELETE', `${DOCK.IMG_REQ_PATH}/${asin}`);
      }));
    } catch (e) { /* 次の回にやり直す */ } finally { imgBusy = false; }
  }

  // 古い確認結果・画像を消す（マスターPCだけが1日1回）
  //   1.60.0〜：確認結果（poInfo・poSig）は今日・明日の予約にある便だけ残す（最大2日分）。
  //   画像のファイル名は、今日・明日の便の商品は残し、それ以外は PF_IMG_KEEP_D 日で消す。予約が読めないときは何も消さない
  async function cleanupPo() {
    const now = Date.now();
    if (now - GM_getValue(siteKey('poCleanAt'), 0) < 86400000) return;
    const T = await pfTargets();
    if (!T || !T.todayN) return;   // 今日の予約が読めない（まだ取り込んでいない）ときは消さない
    GM_setValue(siteKey('poCleanAt'), now);
    const keys = Object.keys(jsonOf((await dockP('GET', `${DOCK.PO_INFO_PATH}?shallow=true`)).t) || {});
    const upd = {};
    keys.forEach((k) => { if (!T.ids.has(k)) upd[k] = null; });
    if (Object.keys(upd).length) await dockP('PATCH', DOCK.PO_INFO_PATH, upd);
    const sig = jsonOf((await dockP('GET', DOCK.PO_SIG_PATH)).t) || {};
    const us = {}, keep = new Set();
    Object.keys(sig).forEach((k) => { if (!T.ids.has(k)) us[k] = null; else ((sig[k] && sig[k].a) || []).forEach((x) => keep.add(x)); });
    if (Object.keys(us).length) await dockP('PATCH', DOCK.PO_SIG_PATH, us);
    const imgs = jsonOf((await dockP('GET', DOCK.PO_IMG_PATH)).t) || {};
    const oldImg = now - DOCK.PF_IMG_KEEP_D * 86400000, u2 = {};
    Object.keys(imgs).forEach((k) => { if (!keep.has(k) && !(imgs[k] && imgs[k].at > oldImg)) u2[k] = null; });
    if (Object.keys(u2).length) await dockP('PATCH', DOCK.PO_IMG_PATH, u2);
  }

  // ---------- 詳細の先読み（1.60.0〜） ----------
  //   今日・明日の予約（/dock/planMasters/<日付>）の便について、商品（FCリサーチ）の詳細と商品画像を前もって集めておく。
  //   ・自動で集めるのは夜間（23〜6時）だけ。日中の取込（8時・手動・CSV・ドック反映のあと）では集めない
  //   ・日中は着車プランの「詳細取得」（/dock/poJobReq）を押したときだけ集める
  //   ・集めるのは、まだ集めていない便と、数量（Pallets/Cartons/Units）が変わった便だけ（/dock/poSig の印と比べる）。
  //     失敗した便は PF_RETRY_MS たってから取り直す。今ある結果・画像は消さない
  //   ・便は PF_CHUNK 便、画像は PF_IMG_CHUNK 件ずつ区切り、区切るごとに手を離す（リロードでメモリを掃除できるように）。
  //     どこまで済んだかは Firebase に残るので、リロードしても続きから
  //   ・画像はファイル名だけ（在庫は時間で変わるので、押したときに読み直す）。画像そのものはダウンロードしない
  let pfBusy = false, pfState = '', pfCache = null, pfIdle = null;
  const pfIsNight = (d) => { const h = d.getHours(), a = DOCK.PF_NIGHT_FROM, b = DOCK.PF_NIGHT_TO; return a <= b ? (h >= a && h < b) : (h >= a || h < b); };
  const pfAsins = (info) => {
    const out = new Set();
    ((info && info.tables) || []).forEach((tb) => {
      const c = (tb.cols || []).findIndex((x) => /SKU|FNSKU|ASIN/i.test(x));
      (tb.rows || []).forEach((r) => { const v = String((r || [])[c >= 0 ? c : 0] || ''); if (/^[0-9A-Z]{10}$/.test(v)) out.add(v); });
    });
    return [...out].slice(0, 400);
  };
  // 今日・明日の便と数量の印。予約の保存時刻が変わっていなければ前の結果を使う
  async function pfTargets() {
    const now = new Date(), today = ymd(now), tm = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    const sv = await Promise.all([today, tm].map((d) => dockP('GET', `dock/planMasters/${d}/savedAt`)));
    const key = [today, tm, ...sv.map((x) => x.t)].join('|');
    if (pfCache && pfCache.key === key) return pfCache;
    const ids = new Map();
    let todayN = 0;
    for (const d of [today, tm]) {
      const g = await dockP('GET', `dock/planMasters/${d}`);
      const m = g.ok && jsonOf(g.t);
      if (!m || !m.headers) continue;
      const H = Object.values(m.headers).map(String), ix = (n) => H.indexOf(n);
      const iid = ix('Appointment Id'), ist = ix('Status'), q = ['Pallets', 'Cartons', 'Units'].map(ix);
      if (iid < 0) continue;
      Object.values(m.rows || {}).forEach((r) => {
        if (!r || typeof r !== 'object') return;
        const id = String(r[iid] || '').trim();
        if (!/^\d{10,12}$/.test(id) || (ist >= 0 && /CANCEL/i.test(String(r[ist] || '')))) return;
        ids.set(id, q.map((i) => String((i >= 0 && r[i]) || '0')).join('/'));
        if (d === today) todayN++;
      });
    }
    pfCache = { key, ids, todayN };
    return pfCache;
  }
  async function pfJob(o) { await dockP('PUT', DOCK.PO_JOB_PATH, Object.assign({ at: Date.now(), by: `${myLabel()} ${VER}` }, o)); }
  async function pollPrefetch() {
    const cfg = getRevCfg();
    if (!cfg.po || !revActive() || !isTarget() || !isMaster || pfBusy) return;
    pfBusy = true;
    try {
      const now = Date.now();
      // 「詳細取得」の依頼
      const rq = jsonOf((await dockP('GET', DOCK.PO_JOB_REQ_PATH)).t);
      if (rq && typeof rq === 'object') {
        if (rq.code === cfg.code && (!rq.site || rq.site === getSite()) && now - (rq.at || 0) < 30 * 60000) {
          GM_setValue(siteKey('pfManual'), now); pfIdle = null;
        }
        await dockP('DELETE', DOCK.PO_JOB_REQ_PATH);
      }
      const manual = now - GM_getValue(siteKey('pfManual'), 0) < DOCK.PF_MANUAL_MS;
      const night = pfIsNight(new Date());
      if (!night && !manual) { pfState = `夜間（${DOCK.PF_NIGHT_FROM}〜${DOCK.PF_NIGHT_TO}時）に自動で集めます`; return; }
      const mode = night ? 'night' : 'manual';
      const T = await pfTargets();
      // 前の回で何も残っておらず、予約も変わっていなければ、10分は見に行かない（夜間の通信を抑える）
      if (pfIdle && pfIdle.key === T.key && now - pfIdle.at < 10 * 60000 && !manual) return;
      if (!T.ids.size) { pfState = '今日・明日の予約がありません'; GM_setValue(siteKey('pfManual'), 0); pfIdle = { key: T.key, at: now }; return; }
      const sig = jsonOf((await dockP('GET', DOCK.PO_SIG_PATH)).t) || {};
      const need = [], adopt = [];
      T.ids.forEach((s, id) => {
        const o = sig[id];
        if (!o) adopt.push(id);   // 印が無い：1.59 までに集めた結果があれば、それを使う（取り直さない）
        else if (o.s !== s || (o.e && now - (o.at || 0) > DOCK.PF_RETRY_MS)) need.push(id);
      });
      // 1.59 までの結果に印を付ける（中身から商品の一覧を拾う）
      for (const id of adopt.slice(0, 30)) {
        const info = jsonOf((await dockP('GET', `${DOCK.PO_INFO_PATH}/${id}`)).t);
        if (info && info.at && !info.err) {
          const v = { s: T.ids.get(id), at: info.at, a: pfAsins(info) };
          sig[id] = v; await dockP('PUT', `${DOCK.PO_SIG_PATH}/${id}`, v);
        } else need.push(id);
      }
      const left0 = need.length + Math.max(0, adopt.length - 30);
      const startAt = GM_getValue(siteKey('pfStartAt'), 0) || now;
      if (!GM_getValue(siteKey('pfStartAt'), 0)) GM_setValue(siteKey('pfStartAt'), now);
      // 詳細（便）
      if (need.length) {
        let done = T.ids.size - left0;
        for (const id of need.slice(0, DOCK.PF_CHUNK)) {
          pfState = `詳細 ${done}/${T.ids.size}便`;
          await pfJob({ state: 'running', mode, total: T.ids.size, done, left: T.ids.size - done, startAt });
          const t0 = Date.now();
          const res = await runPoReq(id, (t) => { pfState = `詳細 ${done}/${T.ids.size}便 ${t}`; });
          if (res.login) { pfState = `${fmtTime(new Date())} ${PO_FCR_LOGIN}`; await pfJob({ state: 'error', mode, total: T.ids.size, done, left: T.ids.size - done, msg: PO_FCR_LOGIN, startAt }); GM_setValue(siteKey('pfManual'), 0); pfIdle = { key: T.key, at: now }; return; }
          res.sec = Math.round((Date.now() - t0) / 100) / 10;
          await dockP('PUT', `${DOCK.PO_INFO_PATH}/${id}`, res);
          const v = { s: T.ids.get(id), at: Date.now(), a: pfAsins(res) };
          if (res.err) v.e = 1;
          await dockP('PUT', `${DOCK.PO_SIG_PATH}/${id}`, v);
          done++;
        }
        await pfJob({ state: 'running', mode, total: T.ids.size, done, left: T.ids.size - done, startAt });
        return;   // 区切り。続きは次の回
      }
      // 商品画像（ファイル名だけ）
      const want = new Set();
      T.ids.forEach((s, id) => ((sig[id] && sig[id].a) || []).forEach((x) => want.add(x)));
      const have = new Set(Object.keys(jsonOf((await dockP('GET', `${DOCK.PO_IMG_PATH}?shallow=true`)).t) || {}));
      const miss = [...want].filter((x) => !have.has(x));
      if (miss.length) {
        const imgDone = want.size - miss.length;
        pfState = `詳細 ${T.ids.size}/${T.ids.size}便・画像 ${imgDone}/${want.size}`;
        await pfJob({ state: 'running', mode, total: T.ids.size, done: T.ids.size, left: 0, imgTotal: want.size, imgDone, startAt });
        const part = miss.slice(0, DOCK.PF_IMG_CHUNK);
        let gone = false;
        for (let i = 0; i < part.length && !gone; i += 6) {
          await Promise.all(part.slice(i, i + 6).map(async (asin) => {
            const r = await fcrPost('product', asin);
            if (fcrLoginGone(r)) { gone = true; return; }
            const m = r.text.match(/m\.media-amazon\.com\/images\/I\/([A-Za-z0-9+%_-]{6,40})\./);
            if (r.st === 200 || m) await dockP('PATCH', `${DOCK.PO_IMG_PATH}/${asin}`, { i: m ? m[1] : '', at: Date.now() });   // 在庫（inv）があれば残す
          }));
        }
        if (gone) { pfState = `${fmtTime(new Date())} ${PO_FCR_LOGIN}`; await pfJob({ state: 'error', mode, total: T.ids.size, done: T.ids.size, left: 0, msg: PO_FCR_LOGIN, startAt }); GM_setValue(siteKey('pfManual'), 0); pfIdle = { key: T.key, at: now }; return; }
        await pfJob({ state: 'running', mode, total: T.ids.size, done: T.ids.size, left: 0, imgTotal: want.size, imgDone: Math.min(want.size, imgDone + part.length), startAt });
        return;
      }
      // 全部そろった
      if (GM_getValue(siteKey('pfStartAt'), 0) || manual) {
        await pfJob({ state: 'done', mode, total: T.ids.size, done: T.ids.size, left: 0, imgTotal: want.size, imgDone: want.size, startAt, endAt: Date.now() });
      }
      GM_setValue(siteKey('pfStartAt'), 0); GM_setValue(siteKey('pfManual'), 0);
      pfState = `${fmtTime(new Date())} そろっています（${T.ids.size}便・画像 ${want.size}件）`;
      pfIdle = { key: T.key, at: now };
    } catch (e) { pfState = `先読みのエラー: ${e && e.message}`; } finally { pfBusy = false; }
  }

  // ---- マスターの登録（実行するのは常に1台だけ） ----
  let isMaster = false;
  let masterInfo = null;     // 現在のマスター（自分でない場合も入る）
  let masterMsg = '';

  const myLabel = () => getRevCfg().label || `PC-${NODE_ID}`;

  // マスターを確認し、空いていれば自分を登録する。cb(自分がマスターか)
  function ensureMaster(force, cb) {
    const cfg = getRevCfg();
    dockRequest('GET', DOCK.MASTER_PATH, null, (ok, text) => {
      if (!ok) { isMaster = false; masterMsg = `マスターの確認に失敗: ${text}`; cb(false); return; }
      let m = null;
      try { m = JSON.parse(text || 'null'); } catch (e) { m = null; }
      masterInfo = m;
      const now = Date.now();
      // 他のPCが登録済みなら、原則として横取りしない。
      // 失効していても、自動引き継ぎをオンにしたPCか、手動操作（force）のときだけ引き継ぐ。
      const other = !!(m && m.tabId && m.tabId !== NODE_ID);
      const otherAlive = other && m.at && (now - m.at) < DOCK.MASTER_STALE;
      // 同じ名前で応答が止まっている登録は、このPCの古い登録とみなして引き継ぐ
      const sameName = other && !otherAlive && m.label && m.label === myLabel();
      if (other && !force && !sameName && (otherAlive || !cfg.takeover)) {
        isMaster = false;
        masterMsg = otherAlive
          ? `マスターは別のPC（${m.label || m.tabId}）です。このPCは待機します`
          : `マスター（${m.label || m.tabId}）が応答していません。引き継ぐには「このPCをマスターにする」を押してください`;
        cb(false);
        return;
      }
      const body = {
        tabId: NODE_ID, label: myLabel(), code: cfg.code, site: getSite(),
        at: now, since: (m && m.tabId === NODE_ID && m.since) || now,
      };
      dockRequest('PATCH', DOCK.MASTER_PATH, body, (ok2, info2) => {
        if (!ok2) { isMaster = false; masterMsg = `マスターの登録に失敗: ${info2}`; cb(false); return; }
        // 同時に登録した端末がいないか、少し待ってから読み直して確認する
        setTimeout(() => {
          dockRequest('GET', DOCK.MASTER_PATH, null, (ok3, t3) => {
            let m3 = null;
            try { m3 = JSON.parse(t3 || 'null'); } catch (e) { m3 = null; }
            masterInfo = m3;
            isMaster = !!(m3 && m3.tabId === NODE_ID);
            masterMsg = isMaster
              ? 'このPCがマスターです'
              : `別のPC（${(m3 && m3.label) || '不明'}）がマスターになりました。このPCは待機します`;
            cb(isMaster);
          });
        }, 500 + Math.floor(Math.random() * 700));
      });
    });
  }

  // 生存確認（待機中の端末も一覧に載せる。マスターなら登録も更新する）
  function revHeartbeat() {
    if (!revActive()) {
      isMaster = false;
      return;
    }
    const cfg = getRevCfg();
    dockRequest('PATCH', `${DOCK.WORKER_PATH}/${NODE_ID}`, {
      at: Date.now(), site: getSite(), code: cfg.code, busy: revBusy,
      label: myLabel(), master: isMaster,
    }, () => {});
    ensureMaster(false, () => { scheduleCheck(); });
  }

  // 指示一覧を軽く読む: まずキー一覧だけ(shallow)取り、未取得・未処理(pending/running)のキーだけ中身を読む。
  // 処理済みの指示は覚えておき、2回目以降は読まない（全件を10秒ごとに読むと通信量が膨らむため）
  const liteMemo = {};
  function dockGetLite(path, cb) {
    dockRequest('GET', `${path}?shallow=true`, null, (ok, text) => {
      if (!ok) { cb(false, text); return; }
      let ks = [];
      try { ks = Object.keys(JSON.parse(text || 'null') || {}); } catch (e) { ks = []; }
      const memo = liteMemo[path] || (liteMemo[path] = {});
      const has = new Set(ks);
      Object.keys(memo).forEach((k) => { if (!has.has(k)) delete memo[k]; });
      const need = ks.filter((k) => !memo[k] || memo[k].state === 'pending' || memo[k].state === 'running').slice(0, 40);
      if (!need.length) { cb(true, JSON.stringify(memo)); return; }
      let left = need.length;
      need.forEach((k) => {
        dockRequest('GET', `${path}/${k}`, null, (ok2, t2) => {
          if (ok2) {
            let v = null;
            try { v = JSON.parse(t2 || 'null'); } catch (e) { v = null; }
            if (v && typeof v === 'object') memo[k] = v; else delete memo[k];
          }
          if (--left === 0) cb(true, JSON.stringify(memo));
        });
      });
    });
  }

  function pollCommands() {
    if (!revActive() || revBusy || !isTarget()) return;
    if (!isMaster) { ensureMaster(false, () => {}); return; }   // マスターでなければ実行しない
    dockGetLite(DOCK.CMD_PATH, (ok, text) => {
      if (!ok) { revState = `指示の確認に失敗: ${text}`; pollDoorCommands(); return; }
      let all = null;
      try { all = JSON.parse(text || 'null'); } catch (e) { all = null; }
      if (!all || typeof all !== 'object') { pollDoorCommands(); return; }   // 指示が無くてもドック指示は見る
      const cfg = getRevCfg();
      const now = Date.now();
      const mine = Object.keys(all).filter((k) => {
        const c = all[k];
        return c && c.state === 'pending' && c.code === cfg.code && (!c.site || c.site === getSite());
      });
      const old = mine.filter((k) => now - (all[k].at || 0) >= DOCK.CMD_MAX_AGE);
      old.slice(0, 20).forEach((k) => {           // 期限切れは黙って捨てず、理由を残す
        dockRequest('PATCH', `${DOCK.CMD_PATH}/${k}`, {
          state: 'error', doneAt: now, by: TAB_ID,
          message: '順番待ちのまま期限切れになりました（もう一度カードを動かしてください）',
        }, () => {});
      });
      const keys = mine.filter((k) => now - (all[k].at || 0) < DOCK.CMD_MAX_AGE)
        .sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      if (keys.length) { claimAndRun(keys[0], all[keys[0]]); return; }
      pollDoorCommands();
    });
  }

  // ---------- 診断表示 ----------
  function diagText() {
    const cfg = getDockCfg();
    const sent = GM_getValue(siteKey('dockSent'), {});
    const sentIds = Object.keys(sent);
    const L = [];
    L.push(`サイト: ${getSite() || '(不明)'} / 連携: ${cfg.enabled ? 'ON' : 'OFF'}${cfg.dom ? ' / 画面推定: ON' : ''}`);
    if (!lastDiag) {
      L.push('まだ画面をチェックしていません（数秒待ってから開き直してください）');
      return L.join('\n');
    }
    L.push(`読み取り: ${lastDiag.items}件（${fmtTime(new Date(lastDiag.at))} 時点）`);
    L.push('ステータス内訳:');
    Object.keys(lastDiag.status).sort().forEach((k) => L.push(`  ${k} … ${lastDiag.status[k]}件`));
    L.push(`CLOSED判定（ステータス）: ${lastDiag.closedByStatus.length}件 ${lastDiag.closedByStatus.slice(0, 10).join(', ')}`);
    L.push(`CLOSED判定（画面から推定）: ${lastDiag.closedByDom.length}件 ${lastDiag.closedByDom.slice(0, 10).join(', ')}`);
    L.push(`送信済み記録: ${sentIds.length}件 ${sentIds.slice(0, 10).join(', ')}`);
    L.push(`直近の送信: ${lastDockResult || '(まだ送っていません)'}`);
    L.push(`朝の予定一覧（${DOCK.DAILY_HOUR}:00〜）: ${lastDailyResult || (GM_getValue(siteKey('dailySent'), '') === ymd(new Date()) ? '本日分は送信済み' : '(まだ送っていません)')}`);
    L.push(`ダッシュボードからの手動確認: ${lastDailyReqResult || '(まだありません)'}`);
    return L.join('\n');
  }

  // 枠の表示内容: 'diag'（定期更新する診断）/ 'report'（解析結果。上書きしない）
  let diagMode = 'diag';
  function renderDiag() {
    const el = document.getElementById('isa-diag');
    if (el && el.classList.contains('open') && diagMode === 'diag') el.textContent = diagText();
  }

  // ---------- アラート設定（サイトごとに保存） ----------
  // threshold: 超過しきい値(分) / repeat: 再通知間隔(分, 0で再通知なし) / from・to: 通知する時間帯("HH:MM"、空なら常時)
  const THRESHOLD_CHOICES = Array.from({ length: 16 }, (_, i) => (i + 1) * 15); // 15分〜240分
  const REPEAT_CHOICES = [0, 15, 30, 45, 60, 90, 120];

  function getAlertCfg() {
    const d = { threshold: CONFIG.THRESHOLD_MIN, repeat: CONFIG.SLACK_REPEAT_MIN, from: '', to: '' };
    const v = GM_getValue(siteKey('alert'), {});
    return { ...d, ...(v && typeof v === 'object' ? v : {}) };
  }
  function setAlertCfg(v) { GM_setValue(siteKey('alert'), v); }
  const thresholdMin = () => getAlertCfg().threshold;
  const repeatMin = () => getAlertCfg().repeat;

  const hmToMin = (s) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const n = +m[1] * 60 + +m[2];
    return n >= 0 && n < 1440 ? n : null;
  };

  // 通知する時間帯の中か（終了が開始より前なら日をまたぐ扱い。未設定なら常に true）
  function inAlertWindow(d = new Date()) {
    const c = getAlertCfg();
    const f = hmToMin(c.from);
    const t = hmToMin(c.to);
    if (f == null || t == null || f === t) return true;
    const n = d.getHours() * 60 + d.getMinutes();
    return f < t ? (n >= f && n < t) : (n >= f || n < t);
  }

  function alertWindowLabel() {
    const c = getAlertCfg();
    if (hmToMin(c.from) == null || hmToMin(c.to) == null) return '';
    return `${c.from}-${c.to}`;
  }

  // ---------- 画面スリープ防止（Screen Wake Lock API） ----------
  // タブが前面に表示されている間だけ有効。別タブ・最小化で自動解除され、戻ると再取得する
  const keepAwakeEnabled = () => GM_getValue('keepAwake', true);
  let wakeLock = null;
  let wakePending = false;
  let wakeState = '';   // on / paused / unsupported / error / ''

  async function acquireWake() {
    if (!keepAwakeEnabled() || !isTarget()) { releaseWake(); return; }
    const nav = navigator;
    if (!nav.wakeLock) { wakeState = 'unsupported'; return; }
    if (document.visibilityState !== 'visible') { if (!wakeLock) wakeState = 'paused'; return; }
    if (wakeLock || wakePending) return;
    wakePending = true;
    try {
      const lock = await nav.wakeLock.request('screen');
      wakeLock = lock;
      wakeState = 'on';
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
        wakeState = keepAwakeEnabled() ? 'paused' : '';
      });
      log('画面スリープ防止を開始');
      scheduleCheck(); // パネルの表示を更新
    } catch (e) {
      wakeState = 'error';
      log('画面スリープ防止に失敗', e);
    } finally {
      wakePending = false;
    }
  }

  function releaseWake() {
    const lock = wakeLock;
    wakeLock = null;
    wakeState = '';
    if (lock) lock.release().catch(() => {});
  }

  function wakeBadge() {
    return {
      on: '画面ON維持',
      paused: '画面ON維持: 停止中',
      unsupported: '画面ON維持: 非対応',
      error: '画面ON維持: 失敗',
    }[wakeState] || '';
  }

  // ---------- 時刻パース ----------
  function parseTime(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) {
      let n = Number(v);
      if (n < 1e12) n *= 1000; // 秒 → ミリ秒
      const d = new Date(n);
      return isNaN(d) ? null : d;
    }
    const s = String(v).trim();
    // タイムゾーン無しの "2026/09/18 10:30" / "2026-09-18T10:30:00" はローカル時刻として扱う
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    const d = new Date(s);
    return isNaN(d) ? null : d;
  }

  // ---------- API応答の解析（通信を横取りしてJSONからアポイント情報を拾う） ----------
  const KEY = {
    id: /^(isa|isa_?id|isa_?number|appointment_?id|id)$/i,
    start: /^(scheduled_?|appointment_?|slot_?|planned_?)?start_?(date|time|date_?time|at|timestamp)?(_?utc|_?local)?$/i,
    end: /^(scheduled_?|appointment_?|slot_?|planned_?)?end_?(date|time|date_?time|at|timestamp)?(_?utc|_?local)?$/i,
    status: /^(appointment_?)?status$/i,
    carrier: /^carrier(_?(name|id|code))?$/i,
    door: /^(dock_?)?door(_?(name|id|number))?$/i,
  };

  function pick(o, re) {
    for (const k of Object.keys(o)) {
      if (!re.test(k)) continue;
      const v = o[k];
      if (v == null) continue;
      if (typeof v !== 'object') return v;
      const inner = v.name ?? v.code ?? v.id ?? v.value;
      if (inner != null && typeof inner !== 'object') return inner;
    }
    return undefined;
  }

  function findId(o) {
    for (const k of Object.keys(o)) {
      if (!KEY.id.test(k)) continue;
      const v = o[k];
      if ((typeof v === 'string' || typeof v === 'number') && ID_RE.test(String(v))) return String(v);
    }
    return null;
  }

  let searchUrl = '';   // IDX の画面が予定一覧を取るときの通信（日付を変えて呼ぶため）
  function scanJson(root, src) {
    if (/\/v1\/appointments\/search\//.test(String(src || ''))) searchUrl = String(src);
    let n = 0;
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 10) return;
      if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
      const id = findId(o);
      if (id) {
        const end = parseTime(pick(o, KEY.end));
        if (end) {
          const prev = apiData.get(id) || {};
          apiData.set(id, {
            id,
            end,
            start: parseTime(pick(o, KEY.start)) || prev.start,
            status: pick(o, KEY.status) ?? prev.status,
            carrier: pick(o, KEY.carrier) ?? prev.carrier,
            door: pick(o, KEY.door) ?? prev.door,
          });
          n++;
        }
      }
      for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') walk(o[k], depth + 1);
    };
    walk(root, 0);
    if (n) {
      log(`API取得 ${n}件`, src, [...apiData.values()]);
      scheduleCheck();
    }
  }

  // Chrome: ページの fetch / XHR を直接差し替える
  function hookNetworkChrome() {
    try {
      const origFetch = W.fetch;
      if (origFetch) {
        W.fetch = function (...args) {
          const p = origFetch.apply(this, args);
          p.then((res) => {
            const ct = (res.headers && res.headers.get('content-type')) || '';
            if (!ct.includes('json') || /firebasedatabase\.app/.test(res.url || '')) return;   // 自分の Firebase の通信は見ない
            res.clone().json().then((j) => scanJson(j, res.url)).catch(() => {});
          }).catch(() => {});
          return p;
        };
      }
    } catch (e) { log('fetchフック失敗', e); }

    try {
      const XP = W.XMLHttpRequest.prototype;
      const open = XP.open;
      const send = XP.send;
      XP.open = function (m, u) { this.__endAlertUrl = u; return open.apply(this, arguments); };
      XP.send = function () {
        this.addEventListener('load', function () {
          try {
            let j = null;
            if (this.responseType === 'json') j = this.response;
            else if (this.responseType === '' || this.responseType === 'text') {
              const t = this.responseText;
              if (t && /^\s*[[{]/.test(t)) j = JSON.parse(t);
            }
            if (j) scanJson(j, this.__endAlertUrl);
          } catch (e) { /* JSON以外は無視 */ }
        });
        return send.apply(this, arguments);
      };
    } catch (e) { log('XHRフック失敗', e); }
  }

  // Firefox: スクリプトとページの領域が分かれているため exportFunction でページ側に関数を渡す
  function hookNetworkFirefox() {
    const xray = (o) => (typeof XPCNativeWrapper === 'function' ? XPCNativeWrapper(o) : o);

    try {
      const pageFetch = W.fetch;
      exportFunction(function (...args) {
        const p = pageFetch.apply(this, args);
        try {
          xray(p).then((res) => {
            const ct = (res.headers && res.headers.get('content-type')) || '';
            if (!ct.includes('json')) return;
            const url = res.url;
            if (/firebasedatabase\.app/.test(url || '')) return;   // 自分の Firebase の通信は見ない
            res.clone().text().then((t) => scanJson(JSON.parse(t), url)).catch(() => {});
          }, () => {});
        } catch (e) { log('fetch監視失敗', e); }
        return p;
      }, W, { defineAs: 'fetch' });
    } catch (e) { log('fetchフック失敗(Firefox)', e); }

    try {
      const proto = W.XMLHttpRequest.prototype;
      const pageOpen = proto.open;
      const pageSend = proto.send;
      const urls = new WeakMap();
      exportFunction(function (...args) {
        try { urls.set(this, String(args[1])); } catch (e) { /* 無視 */ }
        return pageOpen.apply(this, args);
      }, proto, { defineAs: 'open' });
      exportFunction(function (...args) {
        const xhr = this;
        try {
          xhr.addEventListener('load', () => {
            try {
              const rt = xhr.responseType;
              let t = null;
              if (rt === '' || rt === 'text') t = xhr.responseText;
              else if (rt === 'json') t = JSON.stringify(xhr.response);
              if (t && /^\s*[[{]/.test(t)) scanJson(JSON.parse(t), urls.get(xhr));
            } catch (e) { /* JSON以外は無視 */ }
          });
        } catch (e) { log('XHR監視失敗', e); }
        return pageSend.apply(this, args);
      }, proto, { defineAs: 'send' });
    } catch (e) { log('XHRフック失敗(Firefox)', e); }
  }

  function hookNetwork() {
    const isFirefox = typeof exportFunction === 'function' && W !== window;
    log(`通信監視: ${isFirefox ? 'Firefox' : 'Chrome'}方式`);
    if (isFirefox) hookNetworkFirefox();
    else hookNetworkChrome();
  }

  // ---------- 画面(グリッド)からの読み取り（API取得できない項目の補完） ----------
  function cellOf(node) {
    const t = node.textContent.trim();
    let c = node;
    while (c.parentElement && c.parentElement !== document.body && c.parentElement.textContent.trim() === t) {
      c = c.parentElement;
    }
    return c;
  }

  function scanDom() {
    const rows = [];
    const seen = new Set();
    const idEls = [];
    const doorLabels = [];
    const panel = document.getElementById(UI_ID);
    const drawer = document.getElementById(DRAWER_ID);
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) {
      const t = tw.currentNode.nodeValue.trim();
      if (!t || t.length > 12) continue;
      const parent = tw.currentNode.parentElement;
      if (!parent || (panel && panel.contains(parent)) || (drawer && drawer.contains(parent))) continue;
      if (ID_RE.test(t)) { idEls.push(parent); continue; }
      const m = t.match(TIME_RE);
      if (m) {
        const min = +m[1] * 60 + +m[2];
        if (seen.has(min)) continue;
        const r = cellOf(parent).getBoundingClientRect();
        if (!r.height) continue;
        seen.add(min);
        rows.push({ min, top: r.top });
        continue;
      }
      if (DOOR_RE.test(t)) {
        const r = parent.getBoundingClientRect();
        if (r.width) doorLabels.push({ text: t, left: r.left, right: r.right });
      }
    }
    rows.sort((a, b) => a.top - b.top);
    const diffs = [];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].min - rows[i - 1].min === 15) diffs.push(rows[i].top - rows[i - 1].top);
    }
    diffs.sort((a, b) => a - b);
    const rowH = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0; // 15分あたりのpx
    return { rows, rowH, idEls, doorLabels };
  }

  function yToMin(y, rows, rowH) {
    let base = rows[0];
    for (const r of rows) {
      if (r.top <= y + 1) base = r;
      else break;
    }
    const min = base.min + ((y - base.top) / rowH) * 15;
    return Math.round(min / 5) * 5;
  }

  // ブロックと同じ列に並んでいる薄いドア番号(501等)からドアを推定
  function doorFromDom(rect, labels) {
    const cx = (rect.left + rect.right) / 2;
    const tally = new Map();
    for (const l of labels) {
      if (l.left <= cx && cx <= l.right) tally.set(l.text, (tally.get(l.text) || 0) + 1);
    }
    let best;
    let bestN = 2;
    for (const [t, n] of tally) if (n > bestN) { best = t; bestN = n; }
    return best;
  }

  function isOpaque(node) {
    const bg = getComputedStyle(node).backgroundColor;
    return !!bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg);
  }

  // ISA番号の要素から、背景色の付いたアポイントブロック本体を探す
  function findBlock(idEl) {
    let node = idEl;
    for (let i = 0; i < 8 && node && node !== document.body; i++, node = node.parentElement) {
      const ids = new Set(node.textContent.match(ID_IN_TEXT_RE) || []);
      if (ids.size > 1) break;
      const r = node.getBoundingClientRect();
      if (r.width > 320) break; // 詳細ポップアップ等の大きい要素は除外
      if (r.height >= 20 && isOpaque(node)) return node;
    }
    return null;
  }

  function carrierFromBlock(block, id) {
    const lines = (block.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const i = lines.indexOf(id);
    return i >= 0 && lines[i + 1] ? lines[i + 1] : undefined;
  }

  function viewDate() {
    const p = new URLSearchParams(location.search).get('date');
    const s = p && /^\d{4}-\d{2}-\d{2}$/.test(p) ? p : ymd(new Date());
    const [y, m, d] = s.split('-').map(Number);
    return { y, m, d, str: s };
  }

  // ---------- 判定 ----------
  let lastBlocks = new Map();

  function check() {
    if (!document.body) return;
    if (!isTarget()) { removePanel(); releaseWake(); return; }
    acquireWake();

    const now = Date.now();
    const vd = viewDate();
    const { rows, rowH, idEls, doorLabels } = scanDom();
    const useDom = rows.length >= 4 && rowH > 0;
    const items = new Map();

    for (const idEl of idEls) {
      const id = idEl.textContent.trim();
      if (items.has(id)) continue;
      const block = findBlock(idEl);
      if (!block) continue;
      const api = apiData.get(id) || {};
      const r = block.getBoundingClientRect();
      let start = api.start || null;
      let end = api.end || null;
      if (useDom) {
        if (!start) start = new Date(vd.y, vd.m - 1, vd.d, 0, yToMin(r.top, rows, rowH));
        if (!end) end = new Date(vd.y, vd.m - 1, vd.d, 0, yToMin(r.bottom, rows, rowH));
      }
      const attrText = Array.from(block.attributes, (a) => a.value).join(' ');
      items.set(id, {
        id,
        block,
        start,
        end,
        status: api.status,
        done: api.status == null && CONFIG.DONE_STATUS_RE.test(attrText),
        // ステータスがAPIから取れない場合の保険：ブロックの属性にCLOSEがあり、CANCELが無いもの
        attrClosed: api.status == null && DOCK.CLOSED_RE.test(attrText) && !/CANCEL/i.test(attrText),
        carrier: api.carrier ?? carrierFromBlock(block, id),
        door: api.door ?? doorFromDom(r, doorLabels),
        doorApi: api.door != null,        // APIで取れた番号か（画面からの推定は着車プランへ返さない）
        src: api.end ? 'API' : '画面',
      });
    }
    // 画面に出ていないがAPIで取得できたもの
    for (const [id, a] of apiData) {
      if (!items.has(id)) items.set(id, { ...a, block: null, src: 'API' });
    }

    const overdue = [];
    const active = [];
    const upcoming = [];
    const closed = [];            // ドックダッシュボード連携用（CLOSEDのみ。キャンセルは含めない）
    const statusMap = new Map();  // ダッシュボードに表示するための現在のステータス
    const doorMap = new Map();    // 着車プランへ返す、いまのドック番号
    const stat = { total: 0, api: 0, dom: 0, done: 0 };
    const diag = { at: now, items: items.size, status: {}, closedByStatus: [], closedByDom: [] };
    const th = thresholdMin() * 60000;

    for (const a of items.values()) {
      // 診断用の集計（ステータスが取れているかどうかをここで見る）
      const stText = a.status == null || a.status === '' ? '(取得できず)' : String(a.status);
      diag.status[stText] = (diag.status[stText] || 0) + 1;

      if (a.status != null && String(a.status).trim()) statusMap.set(a.id, String(a.status).trim());
      if (a.doorApi && a.door != null && /^\d{3,6}$/.test(String(a.door).trim())) doorMap.set(a.id, String(a.door).trim());
      // End Dateが取れないものも連携対象にするため、ここで先に拾う
      if (a.status != null && DOCK.CLOSED_RE.test(String(a.status))) {
        diag.closedByStatus.push(a.id);
        closed.push(a);
      } else if (a.status == null && a.attrClosed) {
        diag.closedByDom.push(a.id);
        if (getDockCfg().dom) closed.push(a);   // 「画面から推定」を有効にしたときだけ送る
      }
      if (!a.end) continue;
      stat.total++;
      if (a.src === 'API') stat.api++; else stat.dom++;
      const done = a.done || (a.status != null && CONFIG.DONE_STATUS_RE.test(String(a.status)));
      if (done) { stat.done++; continue; }

      const endT = a.end.getTime();
      const startT = (a.start || a.end).getTime();
      if (now >= endT + th) {
        const overMin = Math.floor((now - endT) / 60000);
        if (overMin <= CONFIG.MAX_OVERDUE_MIN) overdue.push({ ...a, overMin });
      } else if (now >= startT) {
        active.push({ ...a, warnIn: Math.ceil((endT + th - now) / 60000) });
      } else if (startT - now <= CONFIG.UPCOMING_MIN * 60000) {
        upcoming.push({ ...a, startIn: Math.ceil((startT - now) / 60000) });
      }
    }
    overdue.sort((a, b) => b.overMin - a.overMin);
    active.sort((a, b) => a.warnIn - b.warnIn);
    upcoming.sort((a, b) => a.startIn - b.startIn);

    // ブロックのハイライト
    lastBlocks = new Map([...items.values()].map((a) => [a.id, a.block]));
    const red = new Set(overdue.map((a) => a.block).filter(Boolean));
    const orange = new Set(active.filter((a) => a.warnIn <= CONFIG.SOON_MIN).map((a) => a.block).filter(Boolean));
    document.querySelectorAll('.isa-overdue').forEach((n) => { if (!red.has(n)) n.classList.remove('isa-overdue'); });
    document.querySelectorAll('.isa-soon').forEach((n) => { if (!orange.has(n)) n.classList.remove('isa-soon'); });
    red.forEach((n) => n.classList.add('isa-overdue'));
    orange.forEach((n) => n.classList.add('isa-soon'));
    applyFocus();   // 画面が描き直されても選択中の枠を保つ

    lastDiag = diag;
    renderPanel({ overdue, active, upcoming: upcoming.slice(0, CONFIG.UPCOMING_MAX), stat, now, vd });
    notify(overdue);
    dockSync(closed);
    dockSyncStatuses(statusMap);
    syncDoorState(doorMap);
    dockDaily(items, vd, idEls);
    renderDiag();
    log(`チェック: 取得${stat.total}件(API${stat.api}/画面${stat.dom}) 超過${overdue.length} 進行中${active.length} 予定${upcoming.length} 時刻行${rows.length} rowH=${rowH}`);
  }

  // ---------- 朝の予定一覧（ドックダッシュボードへの追加用） ----------
  // 毎朝 DAILY_HOUR 時を過ぎたら、今日の画面に出ている予定を1回だけ /dock/idxDaily に送る。
  // ダッシュボードは、取り込んだCSVにない Appointment Id（同じ日付）だけをカードに追加する。
  // あわせて、CSVにあってこの一覧に無い便（ドックマスターの画面から消えた便）は、ダッシュボードでキャンセルの印を付ける。
  // 送るのはドック連携がONのPCで、その日まだ誰も送っていないとき（1日1回）。列名はCSVと同じ
  const csvTime = (d) => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} JST`;
  function blockNums(block) {
    const t = block ? (block.innerText || '') : '';
    const g = (k) => { const m = t.match(new RegExp('(?:^|\\n)\\s*' + k + '\\s*:\\s*([\\d,]+)')); return m ? m[1].replace(/,/g, '') : ''; };
    return { P: g('P'), C: g('C'), U: g('U') };
  }
  function csvCarrier(v) {
    const s = String(v || '').replace(/\s+/g, ' ').trim();
    if (!s || /^\[/.test(s)) return s;
    const m = s.match(/^([A-Z0-9]{3,6})\s+(.+)$/);   // 画面の表示「AISK4 株式会社…」→ CSVと同じ「[AISK4]株式会社…」
    return m ? `[${m[1]}]${m[2]}` : s;
  }
  function dockDaily(items, vd, idEls) {
    if (!dockActive() || dailyBusy) return;
    const now = new Date(), today = ymd(now);
    // ダッシュボードの「IDX確認・追加」からの依頼があれば、時刻・送信済みに関係なく今の画面の内容を送る
    let req = GM_getValue(siteKey('dailyReqPending'), null);
    if (req && (!req.at || Date.now() - req.at >= DOCK.DAILY_REQ_MAX_AGE)) { GM_setValue(siteKey('dailyReqPending'), null); req = null; }
    if (req && vd.str !== today) {
      GM_setValue(siteKey('dailyReqPending'), null);
      ackDailyReq(req, { state: 'error', message: `IDXの画面が今日以外（${vd.str || '不明'}）を表示しています。今日のDay Scheduleを開いてください` });
      return;
    }
    if (!req) {
      if (now.getHours() < DOCK.DAILY_HOUR || vd.str !== today) return;   // 8:00前、または今日以外を表示中
      if (GM_getValue(siteKey('dailySent'), '') === today) return;         // このPCで送信済み
    }
    const rows = [];
    for (const a of items.values()) {
      if (!a.id || !a.start || ymd(a.start) !== today) continue;
      const n = blockNums(a.block);
      rows.push({
        'Appointment Id': String(a.id),
        'Carrier': csvCarrier(a.carrier),
        'Schedule Date': `${csvTime(a.start)}${a.end ? ' - ' + csvTime(a.end) : ''}`,
        'Expected Arrival Date': csvTime(a.start),
        'Dock': a.door != null ? String(a.door) : '',
        'Status': a.status != null ? String(a.status) : '',
        'Pallets': n.P, 'Cartons': n.C, 'Units': n.U,
      });
    }
    if (rows.length < 3) return;   // 画面の読み込みが終わっていない
    // 画面にIDが見えている便すべて（短い便でブロックとして読めなかったものも含む）。ダッシュボードが誤ってキャンセル扱いしないため
    const ids = [...new Set([...items.keys(), ...apiData.keys(), ...(idEls || []).map((e) => e.textContent.trim())].filter((x) => ID_RE.test(String(x))))];
    dailyBusy = true;
    if (req) {
      // 手動の確認：ほかのPCの送信済みに関係なく送る。8:00前なら date を入れない（8:00の自動送信を止めないため）
      const body = { at: Date.now(), by: myLabel(), rows, ids, manual: true, reqAt: req.at, viewDate: today };
      if (now.getHours() >= DOCK.DAILY_HOUR) body.date = today;
      dockRequest('PUT', DOCK.DAILY_PATH, body, (ok2, info) => {
        dailyBusy = false;
        GM_setValue(siteKey('dailyReqPending'), null);
        if (ok2) {
          if (body.date) GM_setValue(siteKey('dailySent'), today);
          lastDailyReqResult = `成功 ${fmtTime(new Date())} ${rows.length}件（ID ${ids.length}件）`;
          ackDailyReq(req, { state: 'sent', rows: rows.length });
        } else {
          lastDailyReqResult = `失敗 ${fmtTime(new Date())} ${info}`;
          ackDailyReq(req, { state: 'error', message: `予定一覧を送れませんでした（${info}）` });
        }
        renderDiag();
      });
      return;
    }
    // ほかのPCが今日の分を送っていないか確認してから送る
    dockRequest('GET', `${DOCK.DAILY_PATH}/date`, null, (ok, text) => {
      let d = null; try { d = JSON.parse(text || 'null'); } catch (e) { d = null; }
      if (ok && d === today) { GM_setValue(siteKey('dailySent'), today); lastDailyResult = '本日分はほかのPCが送信済み'; dailyBusy = false; return; }
      dockRequest('PUT', DOCK.DAILY_PATH, { date: today, at: Date.now(), by: myLabel(), rows, ids }, (ok2, info) => {
        dailyBusy = false;
        if (ok2) { GM_setValue(siteKey('dailySent'), today); lastDailyResult = `成功 ${fmtTime(new Date())} ${rows.length}件（ID ${ids.length}件）`; }
        else lastDailyResult = `失敗 ${fmtTime(new Date())} ${info}`;
        renderDiag();
      });
    });
  }

  // ---------- ダッシュボードの「IDX確認・追加」ボタンからの依頼 ----------
  // /dock/idxDailyReq に {at, by, code, site} が書かれたら、画面を読み直して予定一覧を /dock/idxDaily に送る。
  // 逆連携をオンにしているときはマスターPCだけ、オフのときはドック連携がONのPCが応答する
  function ackDailyReq(req, v) {
    dockRequest('PATCH', DOCK.DAILY_REQ_PATH, Object.assign({ reqAt: req.at, ackAt: Date.now(), ackBy: myLabel() }, v), () => {});
  }
  function pollDailyReq() {
    if (!dockActive() || !isTarget() || dailyBusy) return;
    if (revActive() && !isMaster) return;
    if (GM_getValue(siteKey('dailyReqPending'), null)) return;   // 処理中
    dockRequest('GET', DOCK.DAILY_REQ_PATH, null, (ok, text) => {
      if (!ok) return;
      let r = null; try { r = JSON.parse(text || 'null'); } catch (e) { r = null; }
      if (!r || !r.at || r.reqAt === r.at) return;                           // 依頼なし／処理済み
      if (Date.now() - r.at >= DOCK.DAILY_REQ_MAX_AGE) return;                // 古い依頼
      if (r.site && r.site !== getSite()) return;
      if (revActive() && r.code && r.code !== getRevCfg().code) return;
      if (GM_getValue(siteKey('dailyReqDone'), 0) >= r.at) return;            // このPCで受付済み
      GM_setValue(siteKey('dailyReqDone'), r.at);
      const req = { at: r.at, by: r.by || '' };
      GM_setValue(siteKey('dailyReqPending'), req);
      // 誰も操作していなければ画面を読み直して最新の一覧を取る（読み直し後の check() で送る）
      const canReload = !drawerOpen() && !revBusy && Date.now() - lastInteract >= 60000;
      ackDailyReq(req, { state: canReload ? 'reloading' : 'accepted' });
      lastDailyReqResult = `受付 ${fmtTime(new Date())}（${r.by || '担当者不明'}）`;
      if (canReload) setTimeout(() => location.reload(), 300);
      else scheduleCheck();
    });
  }

  let checkTimer = null;
  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(check, 1500);
  }

  // ---------- 表示 ----------
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const c of kids) if (c != null) e.append(c);
    return e;
  }

  function fmtTime(d) {
    if (!d) return '-';
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return ymd(d) === ymd(new Date()) ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
  }

  function fmtDur(min) {
    if (min < 60) return `${min}分`;
    return `${Math.floor(min / 60)}時間${pad(min % 60)}分`;
  }

  // ---------- 選択中のアポイントを目立たせる ----------
  let focusId = '';        // 一覧で選択中のAppointment Id（枠を付け続ける）
  let focusPulseTimer = null;

  function applyFocus() {
    const target = focusId ? lastBlocks.get(focusId) : null;
    document.querySelectorAll('.isa-focus').forEach((n) => {
      if (n !== target) { n.classList.remove('isa-focus'); n.classList.remove('isa-focus-new'); }
    });
    if (target && target.isConnected) target.classList.add('isa-focus');
    // 一覧側の行も反転させる（次の再描画を待たずに反映）
    document.querySelectorAll(`#${UI_ID} tr[data-id]`).forEach((tr) => {
      tr.classList.toggle('sel', tr.dataset.id === focusId);
    });
  }

  function setFocus(id) {
    focusId = focusId === id ? '' : id;   // 同じ行をもう一度押したら選択解除
    applyFocus();
    const b = focusId ? lastBlocks.get(focusId) : null;
    if (b && b.isConnected) {
      b.classList.add('isa-focus-new');   // 数秒だけ強く点滅させる
      clearTimeout(focusPulseTimer);
      focusPulseTimer = setTimeout(() => b.classList.remove('isa-focus-new'), 3200);
    }
  }

  function jump(id) {
    setFocus(id);
    const b = lastBlocks.get(id);
    if (b && b.isConnected) b.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }

  // カード内のリンクを探す（カード自体が <a> のこともある）
  function linkOf(block) {
    const a = block.matches('a[href]') ? block : (block.querySelector('a[href]') || block.closest('a[href]'));
    if (!a) return null;
    const href = a.getAttribute('href') || '';
    if (!href || href === '#' || /^javascript:/i.test(href)) return null;
    return a.href;
  }

  // ISAクリック：詳細ページをサイドパネル（iframe）で開く。リンクが無ければカードのクリックを再現する
  function openDetail(id) {
    if (focusId !== id) setFocus(id);   // 詳細を開いたカードにも枠を付ける
    const b = lastBlocks.get(id);
    if (!b || !b.isConnected) { jump(id); return; }
    const url = linkOf(b);
    if (url) { openDrawer(id, url); return; }
    b.scrollIntoView({ block: 'center', inline: 'center' });
    const r = b.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      try {
        const ev = type.startsWith('pointer')
          ? new PointerEvent(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true })
          : new MouseEvent(type, base);
        b.dispatchEvent(ev);
      } catch (e) { log('クリック再現に失敗', type, e); }
    }
  }

  // ---------- 詳細サイドパネル ----------
  const drawerOpen = () => !!document.getElementById(DRAWER_ID);

  let drawerTimer = null;

  function closeDrawer() {
    clearInterval(drawerTimer);
    drawerTimer = null;
    const d = document.getElementById(DRAWER_ID);
    if (d) d.remove();
  }

  // 「＜ CLOSED ＞」の表示を探す。text（現在のステータス）と前後送りボタンを返す
  const STATUS_TOKEN_RE = /^[A-Z][A-Z0-9_ -]{2,30}$/;
  const ARROW_RE = /^[<>‹›◀▶←→«»⟨⟩]$/;

  // Web Component（alchemy-button等）は本体のボタンがShadow DOMの中にあることがある
  function shadowClickable(el) {
    let n = el;
    for (let i = 0; i < 3; i++) {
      const sr = n && n.shadowRoot;
      if (!sr) break;
      const inner = sr.querySelector('button,[role="button"],a,[tabindex],div,span');
      if (!inner) break;
      n = inner;
    }
    return n === el ? null : n;
  }

  // button以外（divやspan、svgアイコン）でもクリックできるように、実イベントを送る
  function clickEl(el) {
    if (!el) return false;
    try { if (typeof el.click === 'function') { el.click(); return true; } } catch (e) { /* 下でイベントを送る */ }
    try {
      const r = el.getBoundingClientRect();
      const base = { bubbles: true, cancelable: true, view: el.ownerDocument.defaultView, button: 0,
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const ev = type.startsWith('pointer')
          ? new PointerEvent(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true })
          : new MouseEvent(type, base);
        el.dispatchEvent(ev);
      }
      return true;
    } catch (e) { return false; }
  }

  // 1.61.3：DockMaster の選択欄（role="combobox"）は click() では開かなくなった（2026-12-17）。
  //   ↓キーで開き、一覧の行はマウスのボタン操作（押す・離す）で選ぶ。それでも選べなければ↓キーで目的の行まで送って Enter。
  //   Firefox では view を付けたイベントが作れないため、view は付けない
  function keyTo(el, key, code, kc, extra) {
    const o = Object.assign({ key, code, keyCode: kc, which: kc, bubbles: true, cancelable: true }, extra || {});
    try { el.dispatchEvent(new KeyboardEvent('keydown', o)); el.dispatchEvent(new KeyboardEvent('keyup', o)); } catch (e) { /* 無視 */ }
  }
  function mouseTo(el) {
    try {
      const r = el.getBoundingClientRect();
      const base = { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        let ev;
        try { ev = type.startsWith('pointer') ? new PointerEvent(type, Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, base)) : new MouseEvent(type, base); }
        catch (e) { ev = new MouseEvent(type.replace('pointer', 'mouse'), base); }
        el.dispatchEvent(ev);
      }
    } catch (e) { /* 無視 */ }
  }
  const comboExpanded = (el) => String(el.getAttribute && el.getAttribute('aria-expanded')) === 'true';
  function openCombo(el, n) {
    try { el.focus(); } catch (e) { /* 無視 */ }
    if (n % 2 === 1) keyTo(el, 'ArrowDown', 'ArrowDown', 40);   // 1回目・3回目：↓キー
    else mouseTo(el);                                           // 2回目・4回目：マウスのボタン操作
  }
  // 一覧で今選ばれかけている行の文字（aria-activedescendant か、aria-selected の行）
  function activeOptText(doc, el) {
    const id = el.getAttribute('aria-activedescendant');
    let a = id ? doc.getElementById(id) : null;
    if (!a) a = deepAll(doc, '[role="option"][aria-selected="true"],[role="option"][data-highlighted],[role="option"].highlighted').find((e) => isShown(e));
    return a ? txtOf(a) : '';
  }

  // ステータス値の近くにある「前後送り」を探す。
  // 横並び・縦並びのどちらでも拾えるように、位置ではなくラベルとDOMの並び順で向きを決める。
  const PREV_HINT_RE = /(^|[^a-z])(prev|previous|left|back|before|decrement)([^a-z]|$)|[<‹◀←«]/i;
  const NEXT_HINT_RE = /(^|[^a-z])(next|right|forward|after|increment)([^a-z]|$)|[>›▶→»]/i;

  function labelOf(el) {
    const cls = el.className && el.className.baseVal != null ? el.className.baseVal : el.className;
    return [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title'),
      el.getAttribute('data-testid'), cls, el.id].filter(Boolean).join(' ');
  }

  // DockMaster 3.0 は role も tabindex も無い素のdiv/spanにクリック処理を付けているため、
  // タグではなく「中身が矢印記号だけの、いちばん内側の要素」を探す。
  // イベントは上に伝わるので、内側を押せば外側の枠に付いた処理も動く。
  function arrowsAround(valueEl) {
    const vr = valueEl.getBoundingClientRect();
    if (!vr.width && !vr.height) return null;
    const vcx = vr.left + vr.width / 2;
    const vcy = vr.top + vr.height / 2;
    let node = valueEl;
    for (let up = 0; up < 5 && node && node.parentElement; up++) {
      node = node.parentElement;
      const cands = [];
      for (const el of node.querySelectorAll('*')) {
        if (el === valueEl || el.contains(valueEl) || valueEl.contains(el)) continue;
        if (/^(svg|path|rect|g|script|style)$/i.test(el.tagName)) continue;
        const t = (el.textContent || '').trim();
        const label = labelOf(el);
        const byText = ARROW_RE.test(t);
        const byLabel = !t && (PREV_HINT_RE.test(label) || NEXT_HINT_RE.test(label));  // アイコンのみ
        if (!byText && !byLabel) continue;
        // 同じ矢印を含む親は飛ばし、いちばん内側だけを候補にする
        if (byText && [...el.children].some((ch) => ARROW_RE.test((ch.textContent || '').trim()))) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.width > 400 || r.height > 400) continue;
        const dx = Math.abs(r.left + r.width / 2 - vcx);
        const dy = Math.abs(r.top + r.height / 2 - vcy);
        if (dx > 700 || dy > 300) continue;                       // ステータス欄の近くだけ
        cands.push({ el, t, label, d: dx + dy });
      }
      if (cands.length < 2) continue;
      cands.sort((a, b) => a.d - b.d);
      const near = cands.slice(0, 6);
      const prev = near.find((c) => PREV_HINT_RE.test(c.t) || PREV_HINT_RE.test(c.label));
      const next = near.find((c) => NEXT_HINT_RE.test(c.t) || NEXT_HINT_RE.test(c.label));
      if (prev && next && prev.el !== next.el) return { prev: prev.el, next: next.el };
      // 判別できなければDOMの並び順（先が戻る・後が進む）
      const two = near.slice(0, 2).sort((a, b) =>
        (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
      return { prev: two[0].el, next: two[1].el };
    }
    return null;
  }

  // 「Confirm update appointment status to ARRIVED?」のような確認ダイアログのボタンを探す。
  // こちらもbutton要素とは限らないため、文字が一致するいちばん内側の要素を使う。
  const CONFIRM_RE = /^(confirm|ok|yes|確認|はい|変更する)$/i;

  // 本当に表示されているか（SPAはダイアログを隠したままDOMに置くため、大きさだけでは判定できない）
  function isVisible(el, anyPos) {
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return false;
    let n = el;
    for (let i = 0; i < 14 && n && n.nodeType === 1; i++) {
      const cs = win.getComputedStyle(n);
      if (cs) {
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        if (parseFloat(cs.opacity || '1') === 0) return false;
      }
      if (n.getAttribute && (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert'))) return false;
      n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (anyPos) return true;          // 画面の外（スクロールの上など）でも「ある」とみなす
    // 画面外に追いやられている要素も除く
    return r.bottom > 0 && r.right > 0 && r.top < (win.innerHeight || 1080) + 200 && r.left < (win.innerWidth || 1920) + 200;
  }
  // 表示はされているが、いまの表示位置は問わない（編集画面は下までスクロールされた状態で開くため）
  const isShown = (el) => isVisible(el, true);

  function findConfirmButton(doc) {
    const cands = [];
    for (const el of doc.querySelectorAll('button,[role="button"],input[type="submit"],alchemy-button,div,span,a,p')) {
      const t = ((el.textContent || el.value || '')).trim();
      if (!CONFIRM_RE.test(t)) continue;
      if ([...el.children].some((ch) => CONFIRM_RE.test((ch.textContent || '').trim()))) continue;  // 内側優先
      if (!isVisible(el)) continue;
      cands.push(el);
    }
    if (!cands.length) return null;
    // ステータス変更のダイアログの中にあるものを優先する
    const inStatusDialog = cands.find((el) => {
      let n = el;
      for (let i = 0; i < 6 && n; i++) {
        const t = (n.textContent || '');
        if (/update\s+appointment\s+status|appointment\s+status/i.test(t)) return true;
        n = n.parentElement;
      }
      return false;
    });
    return inStatusDialog || cands[0];
  }

  // ステータス表示と、その前後送りボタンを探す。
  // ① セレクト ② 2つのbuttonに挟まれた表示 ③ Statusラベルの後ろの大文字の語＋左右の矢印
  function findStatusBox(doc) {
    // ① セレクト
    for (const s of doc.querySelectorAll('select[name*="status" i], select[id*="status" i], select[aria-label*="status" i]')) {
      const t = ((s.selectedOptions && s.selectedOptions[0] ? s.selectedOptions[0].textContent : s.value) || '').trim();
      if (t) return { el: s, text: t, select: s, via: 'select' };
    }
    // ② 2つのbuttonに挟まれた表示
    let best = null;
    for (const el of doc.querySelectorAll('div,span,p,td,section,li')) {
      const btns = el.querySelectorAll('button');
      if (btns.length !== 2) continue;
      const txt = el.textContent.replace(/[<>‹›◀▶←→«»]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!STATUS_TOKEN_RE.test(txt)) continue;
      if (!best || txt.length < best.text.length) best = { el, text: txt, prev: btns[0], next: btns[1], via: 'button' };
    }
    if (best) return best;
    // ③ 値の要素を見つけて、その左右から矢印を探す
    const ve = findStatusValueEl(doc);
    if (ve) {
      const ar = arrowsAround(ve.el);
      if (ar) return { el: ve.el, text: ve.text, prev: ar.prev, next: ar.next, via: '矢印' };
      return { el: ve.el, text: ve.text, prev: null, next: null, via: '表示のみ' };
    }
    return null;
  }

  // 「Status」ラベルの後ろにある大文字の語（＝ステータス値）の要素を返す
  function findStatusValueEl(doc) {
    const STATUS_WORD_RE = /(CLOSE|CANCEL|ARRIV|SCHEDUL|UNLOAD|LOAD|PROGRESS|OPEN|COMPLETE|CHECK|PEND|DELAY|NO_?SHOW)/i;
    const tw = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let afterLabel = false;
    const cand = [];
    while (tw.nextNode()) {
      const n = tw.currentNode;
      const t = n.nodeValue.trim();
      if (!t) continue;
      if (!afterLabel) {
        if (/^(appointment\s+)?(status|ステータス|状態)\s*:?$/i.test(t)) afterLabel = true;
        continue;
      }
      if (ARROW_RE.test(t)) continue;
      if (STATUS_TOKEN_RE.test(t) && n.parentElement) cand.push({ el: n.parentElement, text: t });
      if (cand.length >= 5) break;
    }
    return cand.find((c) => STATUS_WORD_RE.test(c.text)) || cand[0] || null;
  }

  // 詳細画面の構造を調べる（設定パネルの「画面を解析」用。データは変更しない）
  function analyzeDetail(id, cb) {
    const url = detailUrlFor(id);
    if (!url) { cb('詳細画面のURLが分かりません。一度パネルからAppointment Idを開いてください'); return; }
    const frame = h('iframe', { src: url, referrerpolicy: 'same-origin', class: 'isa-work-frame' });
    document.body.appendChild(frame);
    let done = false;
    const finish = (msg) => { if (done) return; done = true; try { frame.remove(); } catch (e) { /* 無視 */ } cb(msg); };
    setTimeout(() => finish('30秒待っても読み込めませんでした'), 30000);
    frame.addEventListener('load', () => {
      let tries = 20;
      const tick = () => {
        if (done) return;
        let doc = null;
        try { doc = frame.contentDocument; } catch (e) { doc = null; }
        if (!doc || !doc.body) { if (--tries > 0) { setTimeout(tick, 1000); return; } finish('中身を読み取れませんでした（別ドメインの可能性）'); return; }
        // 透明のままでは描画しない画面があるため、途中から表示して確かめる
        if (tries === 14) frame.classList.add('show');
        const box = findStatusBox(doc);
        if ((!box || (!box.select && !box.next)) && --tries > 0) { setTimeout(tick, 1000); return; }
        const txt = (doc.body.innerText || '').trim();
        const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

        // ステータス表示のまわりのHTMLを取り出す（どの要素で矢印が作られているかを見るため）
        let around = '(ステータス表記が見つかりません)';
        const ve = findStatusValueEl(doc);
        if (ve) {
          let n = ve.el;
          for (let i = 0; i < 4; i++) {
            const par = n.parentElement;
            if (!par || par === doc.body || par.tagName === 'HTML') break;
            n = par;
            if (n.querySelectorAll('button,[role="button"],a,[tabindex]').length >= 2) break;
            if (n.outerHTML.length > 2000) break;
          }
          around = clip(n.outerHTML.replace(/<svg[\s\S]*?<\/svg>/gi, '<svg…/>'), 1500);
        }
        // 見つけた矢印（押す対象）の詳細。実行前に安全確認するための情報
        const desc = (el) => {
          if (!el) return '(なし)';
          const cls = typeof el.className === 'string' ? el.className : '';
          const inner = shadowClickable(el);
          return `<${el.tagName.toLowerCase()}${cls ? ' class=' + clip(cls, 40) : ''}${el.getAttribute('aria-label') ? ' aria=' + clip(el.getAttribute('aria-label'), 25) : ''}> "${clip(el.textContent, 10)}"`
            + (inner ? ` [内部に${inner.tagName.toLowerCase()}あり]` : '');
        };
        const arrowInfo = box && (box.prev || box.next)
          ? `戻る: ${desc(box.prev)}\n  進む: ${desc(box.next)}`
          : '(見つかりません)';

        // クリックできそうな要素の一覧
        const clickables = [...doc.querySelectorAll('button,[role="button"],a,[tabindex],input')]
          .slice(0, 14)
          .map((el, i) => `  ${i + 1}. <${el.tagName.toLowerCase()}> "${clip(el.textContent, 18)}" role=${el.getAttribute('role') || '-'} aria=${clip(el.getAttribute('aria-label'), 20) || '-'} class=${clip(typeof el.className === 'string' ? el.className : '', 30) || '-'}`)
          .join('\n') || '  (なし)';

        const rep = [
          `URL: ${url}`,
          `タイトル: ${doc.title || '(なし)'}`,
          `本文 ${txt.length}文字 / 表示モード: ${frame.classList.contains('show') ? '表示あり' : '透明のまま'} / タブ${document.visibilityState === 'visible' ? '前面' : '背面'}`,
          `button ${doc.querySelectorAll('button').length} / select ${doc.querySelectorAll('select').length} / role=button ${doc.querySelectorAll('[role="button"]').length} / a ${doc.querySelectorAll('a').length} / svg ${doc.querySelectorAll('svg').length} / input ${doc.querySelectorAll('input').length} / div ${doc.querySelectorAll('div').length}`,
          `ステータス表記: ${(box && box.text) || readStatusText(doc) || '(見つからず)'}`,
          box ? `検出方式: ${box.via}${box.prev || box.select ? '（変更できます）' : '（変更ボタンが見つかりません）'}` : '変更ボタン: 見つかりません',
          `--- 押す対象 ---\n  ${arrowInfo}`,
          `確認ダイアログ: ${(() => {
            const all = [...doc.querySelectorAll('button,[role="button"],alchemy-button,div,span,a,p')]
              .filter((el) => CONFIRM_RE.test((el.textContent || el.value || '').trim())
                && ![...el.children].some((ch) => CONFIRM_RE.test((ch.textContent || '').trim())));
            const vis = all.filter(isVisible);
            return all.length ? `DOM上に${all.length}個（表示中 ${vis.length}個）` : '見つかりません（押した後に出る想定）';
          })()}`,
          `--- クリックできる要素 ---\n${clickables}`,
          `--- ステータス周辺のHTML ---\n${around}`,
          `--- 本文の先頭 ---\n${clip(txt, 400)}`,
        ].join('\n');
        console.log('[End超過] 詳細画面の解析\n' + rep);
        finish(rep);
      };
      setTimeout(tick, 1500);
    });
  }

  // サイドパネル（iframe）の中に表示されているステータスの文字列を読む
  function readStatusText(doc) {
    for (const s of doc.querySelectorAll('select[name*="status" i], select[id*="status" i]')) {
      const t = (s.selectedOptions && s.selectedOptions[0] ? s.selectedOptions[0].textContent : s.value) || '';
      if (t.trim()) return t.trim();
    }
    // 「＜ CLOSED ＞」のように前後送りボタンに挟まれた表示を優先して探す
    const TOKEN_RE = /^[A-Z][A-Z0-9_ -]{2,30}$/;
    const STATUS_WORD_RE = /(CLOSE|CANCEL|ARRIV|SCHEDUL|UNLOAD|LOAD|PROGRESS|OPEN|COMPLETE|CHECK|PEND|DELAY|NO_?SHOW)/i;
    const box = findStatusBox(doc);
    if (box) return box.text;
    // 見つからなければ「Status」ラベルの後ろにある大文字の語を拾う
    const tw = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let afterLabel = false;
    const cand = [];
    while (tw.nextNode()) {
      const t = tw.currentNode.nodeValue.trim();
      if (!t) continue;
      if (!afterLabel) {
        if (/^(appointment\s+)?(status|ステータス|状態)\s*:?$/i.test(t)) afterLabel = true;
        continue;
      }
      if (/^[<>‹›◀▶←→\-–—|]+$/.test(t)) continue;   // 前後の矢印ボタンなど
      if (TOKEN_RE.test(t)) cand.push(t);
      if (cand.length >= 5) break;
    }
    // ステータスらしい語を優先（隣の列の値を拾ってしまうのを避ける）
    return cand.find((t) => STATUS_WORD_RE.test(t)) || cand[0] || '';
  }

  // パネル内でステータスが変わったら、その場で取り込んでドックダッシュボードへ送る。
  // （Day Schedule側のデータは再読み込みまで古いままなので、ここで拾わないと連携が遅れる）
  function watchDrawerStatus(frame, id, note) {
    clearInterval(drawerTimer);
    let seen = '';
    drawerTimer = setInterval(() => {
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body) return;
      const t = readStatusText(doc);
      if (!t || t === seen) return;
      const first = !seen;
      seen = t;

      // 画面側のデータへ即時反映（パネルの一覧・警告判定にも効く）
      apiData.set(id, { ...(apiData.get(id) || { id }), status: t });
      scheduleCheck();

      const isClosed = DOCK.CLOSED_RE.test(t) && !/CANCEL/i.test(t);
      if (!isClosed) {
        note.textContent = first ? `現在のステータス: ${t}` : `ステータスを ${t} に変更しました`;
        return;
      }
      // 連携がオフでも気づけるように、その場で送れるボタンを出す
      if (!dockActive()) {
        note.textContent = `ステータス ${t} を確認しました。ドック連携がオフのため送信していません。 `;
        note.append(h('button', {
          onclick: () => {
            note.textContent = '送信中…';
            dockPush(id, t, true, (ok, info) => {
              note.textContent = ok ? `${id} をダッシュボードへ送信しました` : `送信に失敗しました: ${info}`;
            });
          },
        }, 'いま送信する'));
        return;
      }
      note.textContent = `ステータス ${t} を確認しました。ダッシュボードへ送信しています…`;
      // パネル内で実際に変更した場合は必ず送る（初回表示時だけ送信済みの記録を尊重する）
      dockPush(id, t, !first, (ok, info) => {
        note.textContent = ok
          ? (info === 'すでに送信済みです'
            ? `ステータス ${t}（このAppointment Idは送信済みです）`
            : `ステータス ${t} をダッシュボードへ送信しました（カードが完了へ移動します）`)
          : `ダッシュボードへの送信に失敗しました: ${info}`;
      });
    }, 1500);
  }

  function openDrawer(id, url) {
    // 詳細画面のURLの形を覚えておく（逆連携でカードが画面に無いときに使う）
    if (url && url.includes(id)) GM_setValue(siteKey('detailTpl'), url.replace(id, '{ID}'));
    closeDrawer();
    const note = h('div', { class: 'msg' }, '読み込み中…');
    const frame = h('iframe', { src: url, referrerpolicy: 'same-origin' });
    const box = h('div', { id: DRAWER_ID },
      h('div', { class: 'hd' },
        h('b', null, `ISA ${id}`),
        h('span', { class: 'sp' }),
        h('button', { onclick: () => scrollToStatus(frame, true) }, 'ステータス位置へ'),
        h('button', { onclick: () => window.open(url, '_blank', 'noopener') }, '別タブ'),
        h('button', { onclick: closeDrawer }, '閉じる')),
      note,
      frame);
    document.body.appendChild(box);

    let done = false;
    frame.addEventListener('load', () => {
      done = true;
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body || !doc.body.innerHTML.trim()) {
        note.textContent = 'この画面はiframeで開けませんでした。「別タブ」で開いてください。';
        return;
      }
      note.textContent = 'ステータス欄を探しています…';
      scrollToStatus(frame, false, (ok) => {
        note.textContent = ok
          ? 'ステータス欄までスクロールしました。この中で変更できます。'
          : 'ステータス欄を自動で特定できませんでした。パネル内をスクロールして操作してください。';
        watchDrawerStatus(frame, id, note);   // パネル内のステータス変更を監視
      });
    });
    setTimeout(() => {
      if (!done) note.textContent = '読み込みに時間がかかっています。開けない場合は「別タブ」で開いてください。';
    }, 12000);
  }

  // iframe内からステータス変更のUIを探して、その位置までスクロールする
  function findStatusEl(doc) {
    if (CONFIG.STATUS_SELECTOR) {
      const el = doc.querySelector(CONFIG.STATUS_SELECTOR);
      if (el) return el;
    }
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const sel = [
      'select[name*="status" i]', 'select[id*="status" i]', '[data-testid*="status" i]',
      '[aria-label*="status" i]', '[id*="appointment-status" i]', '[class*="statusSelect" i]',
      'select', '[role="combobox"]',
    ];
    for (const s of sel) {
      for (const el of doc.querySelectorAll(s)) if (visible(el)) return el;
    }
    // セレクタで見つからなければ "Status" / "ステータス" の文字を探す
    const tw = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) {
      const t = tw.currentNode.nodeValue.trim();
      if (t.length <= 20 && /^(appointment\s+)?(status|ステータス|状態)\s*:?$/i.test(t)) {
        const p = tw.currentNode.parentElement;
        if (p && visible(p)) return p;
      }
    }
    return null;
  }

  // SPAは描画が遅れるため、見つかるまで一定時間ポーリングする
  function scrollToStatus(frame, immediate, onDone) {
    let tries = immediate ? 1 : 20; // 0.5秒間隔で最大10秒
    const tick = () => {
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      const el = doc && doc.body ? findStatusEl(doc) : null;
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const prev = el.style.outline;
        el.style.outline = '3px solid #ff9100';
        setTimeout(() => { el.style.outline = prev; }, 4000);
        if (onDone) onDone(true);
        return;
      }
      if (--tries > 0) setTimeout(tick, 500);
      else if (onDone) onDone(false);
    };
    tick();
  }

  function removePanel() {
    const box = document.getElementById(UI_ID);
    if (box) box.remove();
    document.title = document.title.replace(/^【End超過\d+】/, '');
  }

  function section(title, cls, list, timeCol, restCol, emptyText) {
    const body = list.length
      ? h('table', null,
          h('tr', null, ...['ISA', 'Carrier', 'Door', timeCol[0], restCol[0], 'Status'].map((t) => h('th', null, t))),
          ...list.map((a) => h('tr', {
            'data-id': a.id,
            class: a.id === focusId ? 'sel' : '',
            onclick: () => jump(a.id),
            title: `取得元: ${a.src}（クリックで該当カードに枠を付けて移動）`,
          },
            h('td', { class: 'isa', title: 'クリックで詳細を開く', onclick: (e) => { e.stopPropagation(); openDetail(a.id); } }, a.id),
            h('td', null, String(a.carrier ?? '-')),
            h('td', null, String(a.door ?? '-')),
            h('td', null, timeCol[1](a)),
            h('td', { class: restCol[2] ? restCol[2](a) : '' }, restCol[1](a)),
            h('td', null, String(a.status ?? '不明')))))
      : h('div', { class: 'empty' }, emptyText);
    return h('div', { class: `sec ${cls}` }, h('div', { class: 'st' }, `${title}（${list.length}件）`), body);
  }

  // 設定欄（再描画しない。入力中に消えないよう独立させる）
  function buildSettings() {
    const site = getSite();
    const c = getSlack();
    const ac = getAlertCfg();

    // 超過しきい値（15分刻み）
    const th = h('select', null, ...THRESHOLD_CHOICES.map((v) => h('option', { value: v }, fmtDur(v))));
    th.value = String(THRESHOLD_CHOICES.includes(ac.threshold) ? ac.threshold : CONFIG.THRESHOLD_MIN);

    // 再通知間隔
    const rp = h('select', null, ...REPEAT_CHOICES.map((v) => h('option', { value: v }, v ? fmtDur(v) : '再通知しない')));
    rp.value = String(REPEAT_CHOICES.includes(ac.repeat) ? ac.repeat : CONFIG.SLACK_REPEAT_MIN);

    // 通知する時間帯
    const winOn = h('input', { type: 'checkbox' });
    winOn.checked = hmToMin(ac.from) != null && hmToMin(ac.to) != null;
    const from = h('input', { type: 'time', class: 'tm' });
    const to = h('input', { type: 'time', class: 'tm' });
    from.value = ac.from || '08:00';
    to.value = ac.to || '20:00';
    const syncWin = () => { from.disabled = to.disabled = !winOn.checked; };
    winOn.addEventListener('change', syncWin);
    syncWin();

    const amsg = h('span', { class: 'msg' });
    const asave = h('button', {
      onclick: () => {
        const use = winOn.checked;
        if (use && (hmToMin(from.value) == null || hmToMin(to.value) == null)) {
          amsg.textContent = '開始と終了の時刻を入力してください';
          return;
        }
        setAlertCfg({
          threshold: +th.value,
          repeat: +rp.value,
          from: use ? from.value : '',
          to: use ? to.value : '',
        });
        amsg.textContent = use && from.value === to.value
          ? '保存しました（開始と終了が同じため常時通知になります）'
          : '保存しました';
        check();
      },
    }, '保存');
    const url = h('input', { type: 'text', class: 'url', placeholder: 'https://hooks.slack.com/services/...' });
    url.value = c.url || '';
    const en = h('input', { type: 'checkbox' });
    en.checked = !!c.enabled;
    const msg = h('span', { class: 'msg' });

    const save = h('button', {
      onclick: () => {
        const v = url.value.trim();
        if (v && !SLACK_URL_RE.test(v)) { msg.textContent = 'https://hooks.slack.com/ で始まるURLを入力してください'; return; }
        if (en.checked && !v) { en.checked = false; msg.textContent = 'URLが空のためSlack送信はオフにしました'; }
        else msg.textContent = '保存しました';
        setSlack({ url: v, enabled: en.checked });
        lastSlackError = '';
        check();
      },
    }, '保存');

    const test = h('button', {
      onclick: () => {
        const v = url.value.trim();
        if (!SLACK_URL_RE.test(v)) { msg.textContent = 'https://hooks.slack.com/ で始まるURLを入力してください'; return; }
        msg.textContent = '送信中...';
        postSlack(v, `【テスト】${sitePrefix()}入荷監視からのテスト送信です`, (ok, info) => {
          msg.textContent = ok ? 'テスト送信に成功しました' : `送信失敗: ${info}`;
        });
      },
    }, 'テスト送信');

    // ドックダッシュボード連携（対象サイトでのみ表示）
    const dockRows = [];
    if (dockAvailable()) {
      const dcfg = getDockCfg();
      const den = h('input', { type: 'checkbox' });
      den.checked = !!dcfg.enabled;
      const dmsg = h('span', { class: 'msg' });
      const ddom = h('input', { type: 'checkbox' });
      ddom.checked = !!dcfg.dom;
      // チェックした時点で保存する（保存し忘れで連携がオフのままになるのを防ぐ）
      const saveDock = (msg) => {
        setDockCfg({ enabled: den.checked, dom: ddom.checked });
        lastDockError = '';
        dockRetryAt = 0;
        dmsg.textContent = msg;
        check();
      };
      den.addEventListener('change', () => saveDock(den.checked ? '連携をオンにしました（保存済み）' : '連携をオフにしました（保存済み）'));
      ddom.addEventListener('change', () => saveDock(ddom.checked ? '画面からの推定をオンにしました（保存済み）' : '画面からの推定をオフにしました（保存済み）'));
      const dsave = h('button', {
        onclick: () => saveDock(den.checked ? '保存しました（CLOSEDを自動で送ります）' : '保存しました（送信しません）'),
      }, '保存');
      const dtest = h('button', {
        onclick: () => {
          dmsg.textContent = '接続確認中...';
          dockRequest('GET', DOCK.PATH, null, (ok, info) => {
            dmsg.textContent = ok ? 'ダッシュボードのデータベースに接続できました' : `接続失敗: ${info}`;
          });
        },
      }, '接続テスト');
      const dclear = h('button', {
        onclick: () => {
          GM_setValue(siteKey('dockSent'), {});
          dockSentCount = 0;
          dockRetryAt = 0;
          dmsg.textContent = '送信済みの記録を消しました（次回チェックで送り直します）';
          check();
        },
      }, '送信済みをクリア');
      // 診断表示
      const diagBox = h('pre', { id: 'isa-diag', class: 'diag' });
      const ddiag = h('button', {
        onclick: () => {
          const open = diagBox.classList.toggle('open');
          diagMode = 'diag';
          if (open) renderDiag();
        },
      }, '診断');

      // 手動送信（連携の経路だけを試すためのテスト）
      const mid = h('input', { type: 'text', class: 'mid', placeholder: 'Appointment Id（11桁）' });
      const msend = h('button', {
        onclick: () => {
          const v = mid.value.trim();
          if (!ID_RE.test(v)) { dmsg.textContent = 'Appointment Idを数字だけで入力してください'; return; }
          dmsg.textContent = '送信中...';
          dockSendManual(v, (ok, info) => {
            dmsg.textContent = ok ? `${v} をCLOSEDとして送信しました（ダッシュボードを確認）` : `送信失敗: ${info}`;
          });
        },
      }, '手動送信');
      const meanalyze = h('button', {
        onclick: () => {
          const v = mid.value.trim();
          if (!ID_RE.test(v)) { dmsg.textContent = 'Appointment Idを数字だけで入力してください'; return; }
          dmsg.textContent = '編集画面を解析しています…（データは変更しません）';
          diagMode = 'report';
          diagBox.classList.add('open');
          diagBox.textContent = '解析中…';
          analyzeEdit(v, (msg) => { dmsg.textContent = '解析しました（下の枠を確認）'; diagMode = 'report'; diagBox.textContent = msg; });
        },
      }, '編集画面を解析');
      const mopts = h('button', {
        onclick: () => {
          const v = mid.value.trim();
          if (!ID_RE.test(v)) { dmsg.textContent = 'Appointment Idを数字だけで入力してください'; return; }
          dmsg.textContent = 'ドック番号の一覧を取得しています…（データは変更しません）';
          analyzeEdit(v, (msg, opts) => {
            if (!opts || !opts.length) { dmsg.textContent = '選択肢を読み取れませんでした（「編集画面を解析」の結果を確認してください）'; return; }
            saveDoorOptions(opts, (ok, info) => { dmsg.textContent = info; });
          }, true);
        },
      }, 'ドア番号一覧を保存');
      const manalyze = h('button', {
        onclick: () => {
          const v = mid.value.trim();
          if (!ID_RE.test(v)) { dmsg.textContent = 'Appointment Idを数字だけで入力してください'; return; }
          dmsg.textContent = '詳細画面を解析しています…（データは変更しません。20秒ほどかかります）';
          diagMode = 'report';                 // 定期更新で上書きしないようにする
          diagBox.classList.add('open');
          diagBox.textContent = '解析中…';
          analyzeDetail(v, (msg) => {
            dmsg.textContent = '解析しました（下の枠を確認）';
            diagMode = 'report';
            diagBox.textContent = msg;
          });
        },
      }, '画面を解析');
      const mcopy = h('button', {
        onclick: () => {
          const t = diagBox.textContent || '';
          if (!t.trim()) { dmsg.textContent = 'コピーする内容がありません'; return; }
          try {
            navigator.clipboard.writeText(t)
              .then(() => { dmsg.textContent = 'コピーしました'; })
              .catch(() => { dmsg.textContent = 'コピーできませんでした（枠内を選択してCtrl+Cでコピーしてください）'; });
          } catch (e) { dmsg.textContent = '枠内を選択してCtrl+Cでコピーしてください'; }
        },
      }, '結果をコピー');

      // 逆連携（ダッシュボードの操作でIDXのステータスを変える）
      const rcfg = getRevCfg();
      const ren = h('input', { type: 'checkbox' });
      ren.checked = !!rcfg.enabled;
      const rcode = h('input', { type: 'text', class: 'mid', placeholder: '連携コード（ダッシュボードと同じ文字列）' });
      rcode.value = rcfg.code || '';
      const rlabel = h('input', { type: 'text', class: 'mid', placeholder: 'このPCの名前（例: 事務所マスター）' });
      rlabel.value = rcfg.label || '';
      const rtake = h('input', { type: 'checkbox' });
      rtake.checked = !!rcfg.takeover;
      const rdoor = h('input', { type: 'checkbox' });
      rdoor.checked = !!rcfg.doors;
      const rpo = h('input', { type: 'checkbox' });
      rpo.checked = !!rcfg.po;
      const rarr = h('input', { type: 'text', class: 'mid', placeholder: 'CHECKED_IN' });
      rarr.value = rcfg.arrive;
      const rdone = h('input', { type: 'text', class: 'mid', placeholder: 'CLOSED' });
      rdone.value = rcfg.done;
      const rmsg = h('span', { class: 'msg' });
      const saveRev = (msg) => {
        setRevCfg({
          enabled: ren.checked,
          code: rcode.value.trim(),
          arrive: rarr.value.trim() || 'CHECKED_IN',
          done: rdone.value.trim() || 'CLOSED',
          label: rlabel.value.trim(),
          takeover: rtake.checked,
          doors: rdoor.checked,
          po: rpo.checked,
        });
        rmsg.textContent = ren.checked && !rcode.value.trim() ? '連携コードを入力してください（未入力の間は動きません）' : msg;
        revHeartbeat();
        check();
      };
      ren.addEventListener('change', () => saveRev(ren.checked ? '逆連携をオンにしました（保存済み）' : '逆連携をオフにしました（保存済み）'));
      rdoor.addEventListener('change', () => saveRev(rdoor.checked ? 'ドック番号の変更を受け付けます（保存済み）' : 'ドック番号の変更を受け付けません（保存済み）'));
      rpo.addEventListener('change', () => saveRev(rpo.checked ? '商品の確認を受け付けます（保存済み）' : '商品の確認を受け付けません（保存済み）'));
      const rsave = h('button', { onclick: () => saveRev('保存しました') }, '保存');
      const rnow = h('button', {
        onclick: () => {
          rmsg.textContent = '指示を確認しています…';
          checkRevBusy();
          if (!isTarget()) { rmsg.textContent = 'Day Scheduleの画面を開いているタブで押してください'; return; }
          pollCommands(); pollDoorCommands(); pollPoReq();
          setTimeout(() => {
            rmsg.textContent = revState || (doorQueue.why ? `ドック指示: ${doorQueue.why}` : `ドック指示 ${doorQueue.n}件`) || masterMsg || '未処理の指示はありません';
          }, 2500);
        },
      }, '今すぐ確認');
      const rmaster = h('button', {
        onclick: () => {
          if (!revActive()) { rmsg.textContent = '先に逆連携をオンにして連携コードを入力してください'; return; }
          const cur = masterInfo && masterInfo.tabId !== NODE_ID ? (masterInfo.label || masterInfo.tabId) : '';
          if (cur && !confirm(`現在のマスターは「${cur}」です。\nこのPCをマスターに切り替えますか？\n\n切り替えると、以降の指示はこのPCだけが実行します。`)) return;
          rmsg.textContent = 'マスターに登録しています…';
          ensureMaster(true, () => { rmsg.textContent = masterMsg; check(); });
        },
      }, 'このPCをマスターにする');

      dockRows.push(
        h('div', { class: 'lb sep' }, `逆連携：ダッシュボードの操作でIDXを変更（${DOCK.SITE}）`),
        h('label', null, ren, ' 着車→CHECKED_IN、完了→CLOSED にIDXのステータスを自動で変更する'),
        h('div', { class: 'row' }, '連携コード', rcode, rsave, rnow, rmaster, rmsg),
        h('div', { class: 'row' }, '着車時', rarr, '完了時', rdone, h('span', { class: 'msg' }, 'IDXの表記に合わせてください')),
        h('div', { class: 'row' }, 'このPCの名前', rlabel, h('span', { class: 'msg' }, 'ダッシュボードの設定画面に表示されます')),
        h('label', null, rtake, ' マスターが5分以上応答しないとき、このPCが自動で引き継ぐ（予備機のみオン。既定はオフ）'),
        h('label', null, rdoor, ' 着車プランの「ドック反映」を受け付け、編集画面の Dock Door Number を変更する（既定はオフ）'),
        h('label', null, rpo, ' 着車プランの「商品（FCリサーチ）」と商品画像の依頼を受け付け、IDX の PO を FCリサーチで調べて返す（読むだけ・画面には触らない。FCリサーチにログインしておく。既定はオフ）'),
        h('div', { class: 'row' }, h('span', { class: 'msg' },
          'IDXの実データを変更します。詳細画面の＜＞ボタンを自動で押す方式のため、このタブを開いたままにしてください。指示を実行するのはこのPC（マスター）だけで、ダッシュボードは何台でも構いません。')),
        h('div', { class: 'lb sep' }, `ドックダッシュボード連携（${DOCK.SITE}）`),
        h('label', null, den, ' ステータスがCLOSEDになったらダッシュボードのカードを完了へ移動する'),
        h('label', null, ddom, ' ステータスが取れないときは画面の表示から推定する（診断で件数を確認してから使う）'),
        h('div', { class: 'row' }, dsave, dtest, dclear, dmsg),
        h('div', { class: 'row' }, h('span', { class: 'msg' },
          'Appointment Idで突き合わせます。キャンセルは送りません。')),
        h('div', { class: 'lb sep' }, '診断・テスト'),
        h('div', { class: 'row' }, 'Appointment Id', mid),
        h('div', { class: 'row' }, ddiag, manalyze, meanalyze, mopts, msend, mcopy),
        h('div', { class: 'row' }, h('span', { class: 'msg' },
          '「画面を解析」は詳細画面の構造を調べるだけでデータは変更しません。「手動送信」はCLOSEDとしてダッシュボードへ送ります。')),
        diagBox);
    }

    const awake = h('input', {
      type: 'checkbox',
      onchange: () => {
        GM_setValue('keepAwake', awake.checked);
        if (awake.checked) acquireWake().then(check);
        else { releaseWake(); check(); }
      },
    });
    awake.checked = keepAwakeEnabled();

    const box = h('div', { class: 'cfg' },
      h('div', { class: 'lb' }, `アラート${site ? `（${site}用）` : ''}`),
      h('div', { class: 'row' }, 'End Dateから', th, '経過で警告'),
      h('div', { class: 'row' }, '解消されない間の再通知', rp, '（Slack送信時のみ）'),
      h('label', null, winOn, ' 通知する時間帯を限定する（時間外は送信せず、時間内に入ってから通知）'),
      h('div', { class: 'row' }, from, '〜', to, '（終了が開始より前なら日をまたぐ）'),
      h('div', { class: 'row' }, asave, amsg),
      h('div', { class: 'lb sep' }, `Slack Incoming Webhook URL${site ? `（${site}用）` : ''}`),
      url,
      h('label', null, en, ' Slackに送信する（オフのときはデスクトップ通知と警告音）'),
      h('div', { class: 'row' }, save, test, msg),
      ...dockRows,
      h('div', { class: 'lb sep' }, '画面'),
      h('label', null, awake, ' 画面をスリープさせない（このタブが前面に表示されている間のみ。全サイト共通）'));
    box.dataset.site = site;
    return box;
  }

  function ensurePanel() {
    let box = document.getElementById(UI_ID);
    if (!box) {
      box = h('div', { id: UI_ID }, h('div', { class: 'hd' }), buildSettings(), h('div', { class: 'bd' }));
      if (GM_getValue('panelMin', false)) box.classList.add('min');
      document.body.append(box);
    }
    // SPA内でサイトが切り替わったら設定欄を作り直す
    const cfg = box.querySelector('.cfg');
    if (cfg.dataset.site !== getSite()) {
      const next = buildSettings();
      if (cfg.classList.contains('open')) next.classList.add('open');
      cfg.replaceWith(next);
    }
    return box;
  }

  function renderPanel(s) {
    const box = ensurePanel();
    const hd = box.querySelector('.hd');
    const bd = box.querySelector('.bd');
    const site = getSite();

    const baseTitle = document.title.replace(/^【End超過\d+】/, '');
    document.title = s && s.overdue.length ? `【End超過${s.overdue.length}】${baseTitle}` : baseTitle;

    const cfgBtn = h('button', {
      onclick: () => box.querySelector('.cfg').classList.toggle('open'),
    }, '設定');
    const toggle = h('button', {
      onclick: () => {
        const min = box.classList.toggle('min');
        GM_setValue('panelMin', min);
        toggle.textContent = min ? '開く' : '最小化';
      },
    }, box.classList.contains('min') ? '開く' : '最小化');

    const title = site ? `入荷監視 ${site}` : '入荷監視';
    const mode = slackActive() ? '通知: Slack' : '通知: PC';
    const wb = wakeBadge();
    const wakeEl = wb ? h('span', { class: `mode ${wakeState === 'on' ? '' : 'warn'}` }, wb) : '';

    if (!s) {
      box.classList.remove('alert');
      hd.replaceChildren(h('b', null, title), h('span', { class: 'sum' }, '読み込み中...'), wakeEl, h('span', { class: 'mode' }, mode), cfgBtn, toggle);
      bd.replaceChildren();
      return;
    }

    box.classList.toggle('alert', s.overdue.length > 0);
    const today = ymd(new Date());
    const sum = `超過 ${s.overdue.length} / 進行中 ${s.active.length} / 予定 ${s.upcoming.length}`;
    const nowD = new Date(s.now);
    const reloadAt = CONFIG.RELOAD_MIN > 0 ? new Date(Math.max(loadedAt + CONFIG.RELOAD_MIN * 60000, s.now)) : null;

    const notes = [];
    if (s.vd.str !== today) notes.push(`表示日 ${s.vd.str}（当日ではありません）`);
    if (s.stat.total === 0) notes.push('アポイントを読み取れていません');
    if (wakeState === 'error') notes.push('画面スリープ防止を開始できませんでした（ブラウザや会社PCの設定で制限されている可能性があります）');
    if (wakeState === 'unsupported') notes.push('このブラウザは画面スリープ防止に対応していません');
    if (slackActive() && lastSlackError) notes.push(`Slack送信失敗（${lastSlackError}）のためPC通知で警告しました`);
    if (dockActive() && lastDockError) notes.push(`ドックダッシュボードへの連携に失敗（${lastDockError}）`);
    if (revActive() && !isMaster) notes.push(`逆連携: ${masterMsg || 'マスターを確認しています…'}`);
    if (revState) notes.push(`逆連携: ${revState}`);

    hd.replaceChildren(h('b', null, title), h('span', { class: 'sum' }, sum), wakeEl, h('span', { class: 'mode' }, mode), cfgBtn, toggle);
    bd.replaceChildren(
      notes.length ? h('div', { class: 'note' }, notes.join(' / ')) : '',
      s.overdue.length
        ? section(`End超過（${fmtDur(thresholdMin())}以上）`, 'over', s.overdue,
            ['End', (a) => fmtTime(a.end)],
            ['超過', (a) => `+${fmtDur(a.overMin)}`, () => 'red'])
        : '',
      section('進行中', 'act', s.active,
        ['時間', (a) => `${fmtTime(a.start)}-${fmtTime(a.end)}`],
        ['警告まで', (a) => fmtDur(a.warnIn), (a) => (a.warnIn <= CONFIG.SOON_MIN ? 'orange' : '')],
        '進行中のアポイントはありません'),
      section(`到着予定（${fmtDur(CONFIG.UPCOMING_MIN)}以内）`, 'up', s.upcoming,
        ['Start', (a) => fmtTime(a.start)],
        ['あと', (a) => fmtDur(a.startIn)],
        `${fmtDur(CONFIG.UPCOMING_MIN)}以内の到着予定はありません`),
      h('div', { class: 'ft' },
        `最終チェック ${pad(nowD.getHours())}:${pad(nowD.getMinutes())}:${pad(nowD.getSeconds())}`
        + ` / 取得 ${s.stat.total}件（API ${s.stat.api}・画面 ${s.stat.dom}）`
        + ` / CLOSE・キャンセル ${s.stat.done}件`
        + ` / 超過${fmtDur(thresholdMin())}以上`
        + (alertWindowLabel() ? ` / 通知 ${alertWindowLabel()}${inAlertWindow() ? '' : '（時間外）'}` : '')
        + (dockAvailable() ? ` / ドック連携 ${dockActive() ? `ON 送信${dockSentCount}件` : 'OFF'}` : '')
        + (dockAvailable() ? ` / 逆連携 ${revActive() ? (isMaster ? 'ON（マスター）' : 'ON（待機）') : 'OFF'}` : '')
        + (dockAvailable() && getRevCfg().doors ? ` / ドック指示 ${doorQueue.n}件${doorQueue.why ? `（${doorQueue.why}）` : ''}` : '')
        + (dockAvailable() && getRevCfg().po ? ` / 商品確認 ${poState || '待機中'} / 先読み ${pfState || '待機中'}` : '')
        + (importState ? ` / IDXから取込 ${importState}` : '')
        + (dockAvailable() ? ` / Firebase通信 ${dockFetchNg ? 'Tampermonkey経由' : '直接'}` : '')
        + (reloadAt ? ` / 自動更新 ${pad(reloadAt.getHours())}:${pad(reloadAt.getMinutes())}頃` : '')
        + ` / v${VER}`),
    );
  }

  // ---------- 通知 ----------
  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.35, 0.7].forEach((t) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square';
        o.frequency.value = 880;
        g.gain.value = 0.15;
        o.connect(g);
        g.connect(ctx.destination);
        o.start(ctx.currentTime + t);
        o.stop(ctx.currentTime + t + 0.2);
      });
      setTimeout(() => ctx.close(), 1500);
    } catch (e) { /* 自動再生制限など */ }
  }

  // スマホで見やすいよう1件を2〜3行に分ける
  // （Slackの太字 *…* は日本語の直前直後だと効かないことがあるため、半角スペースで区切る）
  function lineOf(a) {
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return [
      `・ *${a.id}*  +${fmtDur(a.overMin)}`,
      `　${esc(a.carrier ?? '-')} / Door ${esc(a.door ?? '-')} / End ${fmtTime(a.end)}`,
      a.status ? `　${esc(a.status)}` : '',
    ].filter(Boolean).join('\n');
  }

  function postSlack(url, text, onDone) {
    GM_xmlhttpRequest({
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ text }),
      timeout: 15000,
      onload: (r) => onDone(r.status >= 200 && r.status < 300, `HTTP ${r.status} ${(r.responseText || '').slice(0, 80)}`),
      onerror: () => onDone(false, '通信エラー'),
      ontimeout: () => onDone(false, 'タイムアウト'),
    });
  }

  // Slack未使用時（または送信失敗時）の警告：デスクトップ通知＋警告音
  function localAlert(list) {
    if (CONFIG.SOUND) beep();
    if (CONFIG.DESKTOP_NOTIFY) {
      GM_notification({
        title: `${sitePrefix()}End超過 ${list.length}件`,
        text: list.map((a) => `${a.id} ${a.carrier ?? ''} +${fmtDur(a.overMin)}`).join('\n'),
        onclick: () => window.focus(),
      });
    }
  }

  function sendSlack(list, isNew) {
    const head = isNew
      ? [`*【警告】${sitePrefix()}End超過（${fmtDur(thresholdMin())}以上）*`, `新規 ${list.length}件`]
      : [`*【継続】${sitePrefix()}End超過*`, `未解消 ${list.length}件`];
    const link = location.href.replace(/\|/g, '%7C').replace(/>/g, '%3E');
    const text = [...head, '', ...list.map(lineOf), '', `<${link}|IDXで開く>`].join('\n');
    postSlack(getSlack().url, text, (ok, info) => {
      if (ok) { lastSlackError = ''; return; }
      lastSlackError = info;
      console.warn('[End超過] Slack送信失敗', info);
      localAlert(list); // 送信できなかった警告はPC側で知らせる
      scheduleCheck();
    });
  }

  function notify(overdue) {
    // 通知する時間帯の外では送らない。未通知のまま残すので、時間帯に入ったら新規として通知される
    if (!inAlertWindow()) return;
    const now = Date.now();
    const key = siteKey('state');
    const state = GM_getValue(key, { notified: {}, lastReminder: 0 });
    for (const k of Object.keys(state.notified)) {
      if (now - state.notified[k] > 48 * 3600 * 1000) delete state.notified[k];
    }
    const fresh = overdue.filter((a) => !state.notified[a.id]);
    const useSlack = slackActive();

    if (fresh.length) {
      fresh.forEach((a) => { state.notified[a.id] = now; });
      state.lastReminder = now;
      if (useSlack) sendSlack(fresh, true);
      else localAlert(fresh);
    } else if (
      useSlack &&
      overdue.length &&
      repeatMin() > 0 &&
      now - state.lastReminder >= repeatMin() * 60000
    ) {
      state.lastReminder = now;
      sendSlack(overdue, false);
    }
    GM_setValue(key, state);
  }

  // ---------- 自動リロード ----------
  const loadedAt = Date.now();
  let lastInteract = 0;
  const FOLLOW_KEY = 'endAlertFollowToday';

  function maybeReload() {
    if (!isTarget() || CONFIG.RELOAD_MIN <= 0) return;
    if (Date.now() - loadedAt < CONFIG.RELOAD_MIN * 60000) return;
    if (Date.now() - lastInteract < 60000) return;
    if (drawerOpen()) return; // 詳細パネルで操作中はリロードしない
    if (revBusy) return;      // 逆連携でステータス変更中はリロードしない
    // 商品（FCリサーチ）を確認している間はリロードしない。ただし前のリロードから30分を過ぎたら待たない
    //   （調べかけの便は Firebase の依頼が残るので、リロード後にやり直す）
    if ((poBusy || imgBusy || pfBusy) && Date.now() - loadedAt < CONFIG.RELOAD_MIN * 60000 + 25 * 60000) return;
    const u = new URL(location.href);
    const d = u.searchParams.get('date');
    const today = ymd(new Date());
    // 当日表示で開いていたタブは日付が変わったら当日に追従（date指定なしのURLはそのままリロード）
    if (sessionStorage.getItem(FOLLOW_KEY) === '1' && d && d < today) {
      u.searchParams.set('date', today);
      location.href = u.href;
    } else {
      location.reload();
    }
  }

  // ---------- 起動 ----------
  function init() {
    GM_addStyle(`
      .isa-overdue { outline: 3px solid #ff1744 !important; outline-offset: -3px; animation: isaOverdueBlink 1s step-end infinite; }
      @keyframes isaOverdueBlink { 50% { outline-color: #ffea00; } }
      .isa-soon { outline: 3px solid #ff9100 !important; outline-offset: -3px; }
      /* 一覧で選択したカード（超過・警告間近の色より後ろに置いて優先させる） */
      .isa-focus { outline: 4px solid #00b0ff !important; outline-offset: -4px;
        box-shadow: 0 0 0 3px rgba(0,176,255,.45), 0 0 18px 6px rgba(0,176,255,.55) !important;
        filter: saturate(1.15) brightness(1.06); }
      .isa-focus-new { animation: isaFocusPulse .8s ease-in-out 4 !important; }
      @keyframes isaFocusPulse {
        0%, 100% { box-shadow: 0 0 0 3px rgba(0,176,255,.45), 0 0 18px 6px rgba(0,176,255,.55); outline-color: #00b0ff; }
        50% { box-shadow: 0 0 0 10px rgba(0,176,255,.18), 0 0 30px 12px rgba(0,176,255,.9); outline-color: #ffffff; }
      }
      #${UI_ID} { position: fixed; top: 10px; right: 10px; z-index: 2147483647; width: 520px; max-width: calc(100vw - 20px);
        max-height: calc(100vh - 20px); display: flex; flex-direction: column;
        background: #1b3a5c; color: #fff; font: 12px/1.4 sans-serif; border-radius: 6px; box-shadow: 0 2px 12px rgba(0,0,0,.35); overflow: hidden; }
      #${UI_ID}.alert { background: #b71c1c; }
      #${UI_ID} .hd { flex: none; display: flex; align-items: center; gap: 10px; padding: 6px 10px; }
      #${UI_ID} .hd b { font-size: 13px; }
      #${UI_ID} .sum { flex: 1; opacity: .9; }
      #${UI_ID} .mode { font-size: 11px; padding: 1px 6px; border: 1px solid rgba(255,255,255,.6); border-radius: 10px; }
      #${UI_ID} .cfg { display: none; background: #f4f6f9; color: #222; padding: 8px 10px; border-top: 1px solid #ccd; }
      #${UI_ID} .cfg.open { display: block; flex: 0 1 auto; min-height: 0; max-height: 62vh; overflow-y: auto; overscroll-behavior: contain; }
      #${UI_ID} .cfg .lb { font-weight: bold; margin-bottom: 4px; }
      #${UI_ID} .cfg .url { width: 100%; box-sizing: border-box; padding: 4px 6px; border: 1px solid #aab; border-radius: 3px; font: 12px monospace; }
      #${UI_ID} .cfg label { display: block; margin: 6px 0; cursor: pointer; }
      #${UI_ID} .cfg .row { display: flex; align-items: center; gap: 6px; }
      #${UI_ID} .cfg .row button { border: 1px solid #1b3a5c; }
      #${UI_ID} .cfg .msg { color: #555; }
      #${UI_ID} .cfg select, #${UI_ID} .cfg .tm { padding: 2px 4px; border: 1px solid #aab; border-radius: 3px; font: 12px sans-serif; }
      #${UI_ID} .cfg .tm:disabled { background: #eee; color: #999; }
      #${UI_ID} .cfg .row { flex-wrap: wrap; }
      #${UI_ID} .cfg .sep { margin-top: 10px; padding-top: 8px; border-top: 1px solid #ccd; }
      #${UI_ID} .cfg .mid { width: 190px; padding: 3px 6px; border: 1px solid #aab; border-radius: 3px; font: 12px monospace; }
      #${UI_ID} .cfg .diag { display: none; margin: 6px 0 0; padding: 6px 8px; background: #fff; border: 1px solid #ccd; border-radius: 3px;
        font: 11px/1.5 monospace; white-space: pre-wrap; max-height: 220px; overflow: auto; color: #222; }
      #${UI_ID} .cfg .diag.open { display: block; }
      #${UI_ID} .mode.warn { background: #ffb300; color: #222; border-color: #ffb300; }
      #${UI_ID} button { background: #fff; color: #1b3a5c; border: 0; border-radius: 3px; padding: 2px 8px; cursor: pointer; font-weight: bold; }
      #${UI_ID} .bd { background: #fff; color: #222; flex: 1 1 auto; min-height: 0; max-height: 65vh; overflow: auto; }
      #${UI_ID}.min .bd { display: none; }
      #${UI_ID} .note { background: #fff8e1; color: #8d6e00; padding: 4px 10px; }
      #${UI_ID} .sec { border-top: 1px solid #ddd; }
      #${UI_ID} .st { padding: 4px 10px; font-weight: bold; background: #eef2f7; }
      #${UI_ID} .over .st { background: #ffebee; color: #b71c1c; }
      #${UI_ID} .empty { padding: 4px 10px; color: #888; }
      #${UI_ID} table { border-collapse: collapse; width: 100%; }
      #${UI_ID} th, #${UI_ID} td { padding: 2px 8px; border-top: 1px solid #f0f0f0; white-space: nowrap; text-align: left; }
      #${UI_ID} th { color: #666; font-weight: normal; }
      #${UI_ID} tr[data-id] { cursor: pointer; }
      #${UI_ID} td.isa { color: #1565c0; text-decoration: underline; font-weight: bold; }
      #${UI_ID} td.isa:hover { background: #e3f2fd; }
      #${UI_ID} tr[data-id]:hover { background: #f5f8ff; }
      #${UI_ID} tr.sel > td { background: #e1f5fe; }
      #${UI_ID} tr.sel > td:first-child { box-shadow: inset 4px 0 0 #00b0ff; }
      #${UI_ID} .red { color: #c62828; font-weight: bold; }
      #${UI_ID} .orange { color: #e65100; font-weight: bold; }
      #${UI_ID} .ft { padding: 4px 10px; color: #777; border-top: 1px solid #ddd; background: #fafafa; }
      #${DRAWER_ID} { position: fixed; top: 0; left: 0; height: 100vh; width: ${CONFIG.DRAWER_WIDTH}px; max-width: 100vw;
        z-index: 2147483646; background: #fff; box-shadow: 2px 0 14px rgba(0,0,0,.35); display: flex; flex-direction: column; }
      #${DRAWER_ID} .hd { display: flex; align-items: center; gap: 6px; padding: 6px 10px; background: #1b3a5c; color: #fff; font: 12px/1.4 sans-serif; }
      #${DRAWER_ID} .hd .sp { flex: 1; }
      #${DRAWER_ID} .hd button { background: #fff; color: #1b3a5c; border: 0; border-radius: 3px; padding: 3px 8px; cursor: pointer; font-weight: bold; font-size: 12px; }
      #${DRAWER_ID} .msg { padding: 4px 10px; background: #fff8e1; color: #8d6e00; font: 12px/1.4 sans-serif; }
      #${DRAWER_ID} .msg button { background: #1b3a5c; color: #fff; border: 0; border-radius: 3px; padding: 2px 8px; margin-left: 4px; cursor: pointer; font-weight: bold; font-size: 12px; }
      #${DRAWER_ID} iframe { flex: 1; width: 100%; border: 0; }
      /* 逆連携の作業用。画面外に置くと描画されないSPAがあるため、画面内に透明で重ねる */
      iframe.isa-work-frame { position: fixed; left: 0; top: 0; width: 1024px; height: 768px; max-width: 100vw; max-height: 100vh;
        border: 0; opacity: 0.02; z-index: -2147483647; pointer-events: none; }
      /* 透明のままでは描画されない場合に、一時的に見せて操作する */
      iframe.isa-work-frame.show { opacity: 1; z-index: 2147483645; box-shadow: 0 0 0 3px #ff9100; background: #fff; }
    `);

    const d = new URLSearchParams(location.search).get('date');
    if (!d || d === ymd(new Date())) sessionStorage.setItem(FOLLOW_KEY, '1');
    else sessionStorage.removeItem(FOLLOW_KEY);

    // タブが前面に戻ったらスリープ防止を取り直す
    document.addEventListener('visibilitychange', () => { acquireWake().then(check); });

    ['mousemove', 'keydown', 'wheel', 'touchstart'].forEach((ev) =>
      window.addEventListener(ev, () => { lastInteract = Date.now(); }, { passive: true }));

    new MutationObserver((muts) => {
      const box = document.getElementById(UI_ID);
      const dr = document.getElementById(DRAWER_ID);
      if (muts.every((m) => (box && box.contains(m.target)) || (dr && dr.contains(m.target)))) return;
      scheduleCheck();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });

    if (isTarget()) renderPanel(null);
    setTimeout(check, 3000);
    setInterval(check, CONFIG.CHECK_SEC * 1000);
    setInterval(maybeReload, 30000);
    setInterval(pollCommands, 10000);   // ダッシュボードからの指示を確認
    setTimeout(() => setInterval(pollDailyReq, 30000), 3000);   // 「IDX確認・追加」ボタンからの依頼（前のドックダッシュボード用。30秒ごと）
    setTimeout(() => setInterval(pollImportReq, 10000), 4000);   // 「IDXから取込」の依頼（10秒ごと）
    setTimeout(() => setInterval(autoImport, 5 * 60000), 60000);   // 0時・8時・22時（翌日分）の自動取込（5分ごとに見て、それぞれ1日1回）
    setInterval(checkRevBusy, 30000);   // 実行が固まったままなら受付を再開する
    setTimeout(() => setInterval(pollDoorCommands, 10000), 5000);   // 着車プランからの指示（単独でも確認する）
    setTimeout(() => setInterval(pollPoReq, 8000), 7000);           // 着車プランからの商品確認の依頼（8秒ごと。溜まっていれば続けて調べる）
    setTimeout(() => setInterval(() => {   // 小窓で商品を押したときの画像の依頼：直近3分に依頼があれば2秒ごと、なければ6秒ごと
      imgTick++;
      if (Date.now() - imgSeenAt < 180000 || imgTick % 3 === 0) pollImgReq();
    }, 2000), 8000);
    setTimeout(() => setInterval(pollPrefetch, 15000), 12000);      // 詳細の先読み（夜間23〜6時・「詳細取得」の依頼）
    setTimeout(revHeartbeat, 5000);
    setInterval(revHeartbeat, DOCK.BEAT_SEC * 1000);   // 実行PCの生存確認
  }

  hookNetwork();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
