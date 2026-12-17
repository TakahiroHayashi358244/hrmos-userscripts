// HFO1 マスターPC 本体：Rodeo ExSD → 進捗管理シート送信（元の版 20261215-sheetsync-50）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(function () {
  'use strict';

  // ============================================================
  // 設定（ここだけ書き換える）
  // ============================================================

  // GASウェブアプリのURL（末尾が /exec のもの）
  // HFO1：URL とトークンは公開の置き場に置かないため、このPCの設定（設定コード）から読む
  const SEC = (typeof HFO1 !== 'undefined' && HFO1.secret('rodeo')) || {};
  const GAS_URL = SEC.gasUrl || '';

  // 出荷予測用GASのURL（共有シート「出荷予測」へ書き込む）。空にすると送らない。
  // 進捗管理シートへの送信とは独立しており、こちらが失敗しても本送信には影響しない。
  const FC_URL = SEC.fcUrl || '';

  // GASの setupWebhookToken() で発行したトークン
  const TOKEN = SEC.token || '';

  // このスクリプトを動かすサイトコード
  const ALLOWED_SITES = ['HFO1'];

  // 自動送信の初期状態。パネルのトグルで切り替えた値はブラウザに記憶されるため、
  // ここは「初めて使うときの既定値」としてのみ効く。
  const AUTO_SEND_DEFAULT = false;

  // --- 実行タイミング ---

  // 送信間隔。パネルの「送信間隔」で切り替えられ、選んだ値はブラウザに記憶される。
  // ここは「初めて使うときの既定値」としてのみ効く。
  //   'hourly' … 毎時（SEND_MODES.hourly の分に送る）
  //   'half'   … 30分ごと（SEND_MODES.half の分に送る）
  const SEND_MODE_DEFAULT = 'hourly';

  // 間隔ごとの「送信する分」と、時刻ラベルを丸める単位(分)。
  //   minutes … 毎時この分になったら送る
  //   step    … シートのA列に記録する時刻の刻み（'next'なら 12:25→12:30、12:55→13:00）
  const SEND_MODES = {
    hourly: { name: '毎時',     minutes: [55],     step: 60 },
    half:   { name: '30分ごと', minutes: [25, 55], step: 30 },
  };

  // 指定した分を過ぎてから何分以内なら送信を実行するか。
  // Rodeo画面のリロード中や一時的な描画待ちで指定分ちょうどを逃しても、
  // この猶予の間に拾い直せる。送信間隔（30分ごとなら30）未満にすること。
  const SEND_WINDOW_MIN = 5;

  // シートに記録する「時刻ラベル」の決め方。
  // 進捗管理シートのA列に入る値で、同じラベルの行があれば上書きされる。
  //   'next'    … 12:55の送信を 13:00 として記録（既定。その時間帯を締めた値という扱い）
  //               30分ごとのときは 12:25→12:30、12:55→13:00
  //   'current' … 12:55の送信を 12:00 として記録（12時台の値という扱い）
  //               30分ごとのときは 12:25→12:00、12:55→12:30
  //   'actual'  … 12:55 をそのまま 12:55 として記録
  const LABEL_MODE = 'next';

  // 送信予定の分を丸ごと逃した場合（PCを閉じていた、ブラウザを落としていた等）に、
  // 後から遅れて送るか。
  //   false … 送らない（欠測はそのまま空欄。記録時刻の正確さを優先）
  //   true  … その時間帯の予定分をあとから送る（欠測を埋めることを優先）
  const CATCH_UP = false;

  // 自動送信の判定間隔
  const CHECK_INTERVAL_MS = 60 * 1000;

  // --- 送信前リロード ---

  // trueにすると、自動送信の直前にページをリロードし、再描画された最新の表を送る。
  // 手動送信（「今すぐ送信」ボタン）はリロードせず、表示中の表をそのまま送る。
  const RELOAD_BEFORE_SEND = true;

  // リロード後、表が描画されるのを待つ上限。これを超えたら再リロードする。
  const TABLE_WAIT_MS = 60 * 1000;

  // 表の描画完了の判定間隔。2回続けて同じ内容が取れたら「描画完了」とみなす
  // （読み込み途中の数値を送らないため）。
  const TABLE_SETTLE_MS = 3 * 1000;

  // 1つの送信枠でリロードを試みる上限回数（表が出ないときの無限リロード防止）
  const RELOAD_MAX_TRIES = 2;

  // --- 通信 ---

  // GASからの応答を待つ上限。
  // GAS側はコールドスタート、LockServiceの待機(最大20秒)、シートへの書き込みと
  // 書式設定が重なると30秒を超えることがあるため、余裕を持たせている。
  const REQUEST_TIMEOUT_MS = 90 * 1000;

  // タイムアウト・通信エラー時の再試行回数（0で再試行しない）。
  // 同じ時刻ラベルへの再送はGAS側で上書きになるため、重複行は増えない。
  const RETRY_COUNT = 2;

  // 再試行までの待ち時間
  const RETRY_WAIT_MS = 8 * 1000;

  // trueで詳細をコンソールに出す
  const DEBUG = true;

  // --- 画面スリープ防止 ---

  // Rodeo画面を表示している間、ディスプレイの消灯・スリープを防ぐ（Screen Wake Lock API）。
  // 自動送信はこの画面が開いていないと動かないため、放置中にPCが寝てしまうのを防ぐ目的。
  // パネルのトグルで切り替えた値はブラウザに記憶されるため、ここは初期値としてのみ効く。
  const KEEP_AWAKE_DEFAULT = true;

  // --- 表示オプションの固定 ---

  // 開いたとき、左の「オプション」欄をこの状態にそろえる（違っていればラジオボタンを押し直す）。
  //   group … そのラジオボタンの組に含まれる選択肢（どの組かを見分けるための目印）
  //   pick  … 選ぶ選択肢（表示文字と完全一致。大文字小文字・空白の違いは無視）
  // パネルのトグルで切り替えた値はブラウザに記憶されるため、ここは初期値としてのみ効く。
  const FIX_OPTIONS_DEFAULT = true;
  const FIX_OPTIONS = [
    { title: '発送タイプ',   group: 'Customer Shipments', pick: 'All' },
    { title: 'ExSD Range',  group: 'Next 3 days',        pick: '± 7 days' },   // 12/11〜 ±7日（過ぎた CPT も1週間分見る）
    { title: 'FRACS フィルタ', group: 'NON_FRACS',        pick: 'All' },   // 12/9〜 All（FRACS も含める）
  ];
  // 押し直してもそろわないときの打ち切り（画面の読み直しを繰り返さないため。このタブで数える）
  const FIX_OPTIONS_MAX_CLICKS = 6;

  // --- Rodeoタブの自動オープン ---

  // ドックマスターを開いたとき、RodeoのExSD画面がどのタブでも開いていなければ、新しいタブで開く。
  // すでに開いていれば何もしない（二重送信の防止）。
  // 開くURL（ふだん使っているRodeo ExSDのURLを貼る。jsessionid= の部分は不要）
  const RODEO_OPEN_URL = 'https://rodeo.fe.aftx.amazonoperations.app/HFO1/ExSD';
  // この画面でRodeoを開く（URLにこの文字を含む画面。小文字で比較）
  const OPENER_PAGE_MATCH = ['dockmaster'];
  // Rodeoのタブが「開いている」とみなす条件：この秒数以内に生存の合図があること
  // （裏に回ったタブはブラウザがタイマーを1分おき程度に間引くため、余裕を持たせる）
  const ALIVE_SEC = 180;

  // --- 進捗モニター（間接打刻管理）への CPT 送信 ---
  // CPT（ExSD の列）ごとに 合計・Pick 残（PickingNotYetPicked）・Pack 残（PickingPicked）を送る。
  // 送り先と鍵はパネルの「進捗モニター連携」の「設定」で入れる（鍵は作業変化モニター・TOT Alert と同じ連携用の鍵）。
  const CPT_URL_DEFAULT = 'https://indirect-relay-hfo1.takahiro884.workers.dev';
  // 表を読む間隔（変わっていなければ送らない。変わらなくても CPT_RESEND_MS ごとには送る）
  const CPT_CHECK_MS = 60 * 1000;
  const CPT_RESEND_MS = 5 * 60 * 1000;
  // 最新の数を取り込むため、15分ごとに画面を読み直す（毎時この分＋15分おき。シートの自動送信の直前は避ける）
  const CPT_RELOAD_MINUTES = [8, 23, 38, 53];
  const CPT_RELOAD_GRACE_MIN = 4;   // この分を過ぎてから何分以内なら読み直すか
  // Rodeo の「Auto-refresh interval」をこの間隔にそろえる（表が自動で新しくなる。空にするとそろえない）
  const AUTO_REFRESH_PICK = '1 min';
  // 「Report loaded N minutes ago」がこの分数を超えたら、表が古いとみなして読み直す（自動更新が効いていないときの保険）
  const CPT_STALE_MIN = 4;

  // ============================================================
  // 以下、通常は編集不要
  // ============================================================

  const PANEL_ID = 'rss-sync-panel';
  const TOGGLE_ID = 'rss-sync-toggle';

  // GASの ROW_KEYS と対応。これらが抽出できていないと取込が失敗する。
  const REQUIRED_ROW_NAMES = ['PickingNotYetPicked', 'Shipping 小計', '合計'];
  const OPTIONAL_ROW_NAMES = ['WorkInProgress 小計'];

  let autoSend = AUTO_SEND_DEFAULT;
  let sendMode = SEND_MODE_DEFAULT;   // 'hourly' | 'half'
  let fixOptions = FIX_OPTIONS_DEFAULT;
  let fixState = '';         // 表示オプションの固定の状態（パネル表示用）
  let lastResult = null;   // { ok, msg, at }
  let fcResult = null;     // 出荷予測の送信結果 { ok, msg, at }
  let sending = false;
  let preparing = false;     // リロード後、表の描画を待っている間
  let panelHidden = false;
  // パネルの最小化（見出しバーだけ表示）。「－／＋」で切替え、ブラウザに記憶してリロード後も維持する（sheetsync-14）
  const PANEL_MIN_DEFAULT = true;
  let panelMin = PANEL_MIN_DEFAULT;

  // 画面スリープ防止の状態
  let keepAwake = KEEP_AWAKE_DEFAULT;
  let wakeLock = null;          // WakeLockSentinel
  let wakeLockPending = false;  // request中の多重呼び出し防止
  let wakeState = 'off';        // 'on' | 'off' | 'hidden' | 'unsupported' | 'error'
  let wakeError = '';

  /* ============ サイト判定 ============ */

  function getCurrentSiteCode() {
    const m = location.pathname.match(/^\/([^\/?]+)/);
    return m ? m[1] : '不明';
  }

  function isAllowedSite() {
    return ALLOWED_SITES.includes(getCurrentSiteCode());
  }

  function isConfigured() {
    return GAS_URL.indexOf('https://') === 0 && TOKEN.length >= 8 && TOKEN.indexOf('ここに') < 0;
  }

  /* ============ 送信済みスロットの記憶 ============ */
  // Rodeo画面は定期的にページ全体をリロードするため、メモリ上の状態では
  // 「同じ時間帯に何度も送る」ことになる。GM_setValueでブラウザ側に永続化する。
  // キーは サイト+日付 単位で分け、日付が変われば自然にリセットされる。

  function slotStorageKey() {
    const d = new Date();
    const ymd = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    return 'rss_last_sent_slot:' + getCurrentSiteCode() + ':' + ymd;
  }

  // 送信済みスロットは「その日の0時からの分数」で保持する。
  // 未送信は -1。
  function getLastSentSlot() {
    try {
      const v = GM_getValue(slotStorageKey(), -1);
      return typeof v === 'number' ? v : -1;
    } catch (e) {
      return -1;
    }
  }

  function setLastSentSlot(slotMin) {
    try {
      GM_setValue(slotStorageKey(), slotMin);
    } catch (e) {
      // 保存に失敗しても致命的ではない（同じスロットで再送される可能性があるだけで、
      // GAS側は同じ時刻ラベルの行を上書きするため二重計上にはならない）
    }
  }

  function getAutoSendPref() {
    try {
      return GM_getValue('rss_auto_send', AUTO_SEND_DEFAULT);
    } catch (e) {
      return AUTO_SEND_DEFAULT;
    }
  }

  function setAutoSendPref(v) {
    try { GM_setValue('rss_auto_send', !!v); } catch (e) { /* noop */ }
  }

  function getSendModePref() {
    let v = SEND_MODE_DEFAULT;
    try { v = GM_getValue('rss_send_mode', SEND_MODE_DEFAULT); } catch (e) { v = SEND_MODE_DEFAULT; }
    return SEND_MODES[v] ? v : (SEND_MODES[SEND_MODE_DEFAULT] ? SEND_MODE_DEFAULT : 'hourly');
  }

  function setSendModePref(v) {
    try { GM_setValue('rss_send_mode', v); } catch (e) { /* noop */ }
  }

  function currentMode() {
    return SEND_MODES[sendMode] || SEND_MODES.hourly;
  }

  function getKeepAwakePref() {
    try {
      return GM_getValue('rss_keep_awake', KEEP_AWAKE_DEFAULT);
    } catch (e) {
      return KEEP_AWAKE_DEFAULT;
    }
  }

  function setKeepAwakePref(v) {
    try { GM_setValue('rss_keep_awake', !!v); } catch (e) { /* noop */ }
  }

  function getFixOptionsPref() {
    try { return GM_getValue('rss_fix_options', FIX_OPTIONS_DEFAULT); } catch (e) { return FIX_OPTIONS_DEFAULT; }
  }
  function setFixOptionsPref(v) {
    try { GM_setValue('rss_fix_options', !!v); } catch (e) { /* noop */ }
  }

  /* ============ 表示オプションの固定 ============ */
  // ラジオボタンを name ごとの組に分け、目印の選択肢（group）を含む組の中から pick を選ぶ。
  // 見出しの位置やクラス名に頼らないので、オプション欄の作りが多少変わっても動く。
  // 押すと画面が読み直されることがあるため、1回に1つだけ押し、読み直し後（または数秒後）に次を確認する。

  const normText = (t) => String(t || '').replace(/[\s\u00a0]+/g, ' ').trim().toLowerCase();

  // ラジオボタンの表示文字
  function radioLabel(r) {
    const lb = r.closest('label');
    if (lb && lb.querySelectorAll('input[type=radio]').length === 1) return normText(lb.textContent);
    if (r.id) {
      const f = document.querySelector('label[for="' + CSS.escape(r.id) + '"]');
      if (f) return normText(f.textContent);
    }
    // 「<input> All<br>」のように、後ろの文字がラベルになっている場合
    let t = '';
    for (let n = r.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 1) {
        if (n.tagName === 'BR' || n.tagName === 'INPUT' || (n.querySelector && n.querySelector('input'))) break;
        t += n.textContent;
      } else if (n.nodeType === 3) {
        t += n.textContent;
      }
      if (t.trim().length > 40) break;
    }
    return normText(t);
  }

  function radioGroups() {
    const map = new Map();
    document.querySelectorAll('input[type=radio]').forEach((r) => {
      if (r.disabled) return;
      const key = r.name || ('__' + (r.closest('ul,fieldset,div') ? Array.from(document.querySelectorAll('ul,fieldset,div')).indexOf(r.closest('ul,fieldset,div')) : 0));
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ el: r, label: radioLabel(r) });
    });
    return Array.from(map.values());
  }

  // 1つずつ確認して、違っていれば1つだけ押す。戻り値: 'ok' | 'clicked' | 'missing' | 'giveup'
  function fixOptionsStep() {
    const groups = radioGroups();
    if (!groups.length) return 'missing';
    const missing = [];
    for (const f of FIX_OPTIONS) {
      const g = groups.find((list) => list.some((x) => x.label === normText(f.group)));
      const target = g && g.find((x) => x.label === normText(f.pick));
      if (!target) { missing.push(f.title); continue; }
      if (target.el.checked) continue;
      const n = +(sessionStorage.getItem('rss_fix_clicks') || 0);
      if (n >= FIX_OPTIONS_MAX_CLICKS) { fixState = '押し直してもそろいませんでした（' + f.title + '）。手でそろえてください'; return 'giveup'; }
      sessionStorage.setItem('rss_fix_clicks', String(n + 1));
      fixState = f.title + ' を「' + f.pick + '」に切り替えています…';
      if (DEBUG) console.log('[RSS] 表示オプションを切り替え: %s → %s', f.title, f.pick);
      target.el.click();
      return 'clicked';
    }
    if (missing.length) { fixState = 'オプション欄に見つかりません: ' + missing.join('・'); return 'missing'; }
    fixState = 'そろっています（' + FIX_OPTIONS.map((f) => f.pick).join(' / ') + '）';
    sessionStorage.removeItem('rss_fix_clicks');
    return 'ok';
  }

  // 起動時に呼ぶ。そろうまで数秒ごとに確認する（最大2分）
  function startFixOptions() {
    if (!fixOptions) { fixState = ''; return; }
    const deadline = Date.now() + 2 * 60 * 1000;
    const loop = () => {
      if (!fixOptions) { fixState = ''; renderPanelSafe(); return; }
      if (sending) { setTimeout(loop, 3000); return; }
      const r = fixOptionsStep();
      renderPanelSafe();
      if (r === 'ok' || r === 'giveup') return;
      if (Date.now() > deadline) {
        if (r === 'missing') { fixState += '（確認を終了しました）'; renderPanelSafe(); }
        return;
      }
      setTimeout(loop, r === 'clicked' ? 4000 : 2000);   // 押した後は画面の更新を待つ
    };
    loop();
  }
  function renderPanelSafe() { if (started) renderPanel(); }

  // 今の表示オプション（実際にチェックされている選択肢）を読む。送信直前に確認する。
  //   ok … FIX_OPTIONS のすべてが pick の選択肢になっている
  function readOptions() {
    const groups = radioGroups();
    const opts = {};
    let ok = true;
    FIX_OPTIONS.forEach((f) => {
      const g = groups.find((list) => list.some((x) => x.label === normText(f.group)));
      const cur = g ? g.find((x) => x.el.checked) : null;
      opts[f.title] = cur ? cur.label : '(見つかりません)';
      if (!cur || cur.label !== normText(f.pick)) ok = false;
    });
    return { ok: ok, opts: opts };
  }

  /* ============ 送信元PCの識別 ============ */
  // PCごとの識別IDを初回に作ってブラウザに保存する。送信内容に入れ、GAS側の送信ログに残す。
  // PC名はパネルの「変更」から付けられる（例: 事務所PC）。未設定なら「PC-識別ID」。

  function getPcId() {
    let id = '';
    try { id = GM_getValue('rss_pc_id', ''); } catch (e) { id = ''; }
    if (!id) {
      id = Math.random().toString(36).slice(2, 8).toUpperCase();
      try { GM_setValue('rss_pc_id', id); } catch (e) { /* noop */ }
    }
    return id;
  }

  function getPcName() {
    let n = '';
    try { n = GM_getValue('rss_pc_name', ''); } catch (e) { n = ''; }
    return n || ('PC-' + getPcId());
  }

  function setPcName(v) {
    try { GM_setValue('rss_pc_name', String(v || '').trim()); } catch (e) { /* noop */ }
  }

  function scriptVersion() {
    try { return (typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : ''; } catch (e) { return ''; }
  }

  /* ============ 時刻ラベル ============ */
  // GAS側の既定は Utilities.formatDate(..., 'H:mm')＝時のゼロ埋め無し。
  // 手貼りで作られた行と突き合わせるため、こちらも同じ形式に揃える。

  const pad2 = n => ('0' + n).slice(-2);

  // その日の0時起点の分数 → 'H:mm'（時のゼロ埋め無し）
  function minToHM(slotMin) {
    const t = ((slotMin % 1440) + 1440) % 1440;
    return Math.floor(t / 60) + ':' + pad2(t % 60);
  }

  // 送信スロット（分数）から、シートに記録する時刻ラベルを決める。
  // 刻み(step)は送信間隔に合わせる（毎時=60分、30分ごと=30分）。
  // 30分ごとで12:25と12:55が同じ「13:00」になって上書きし合わないようにするため。
  function labelForSlot(slotMin) {
    const t = ((slotMin % 1440) + 1440) % 1440;
    if (LABEL_MODE === 'actual') return minToHM(t);
    const step = currentMode().step || 60;
    const floor = Math.floor(t / step) * step;
    if (LABEL_MODE === 'current') return minToHM(floor);
    return minToHM(floor + step);   // 'next'
  }

  // 手動送信用。現在時刻をそのままスロットとみなしてラベルを決める。
  function labelForNow(d) {
    return labelForSlot(d.getHours() * 60 + d.getMinutes());
  }

  // 設定した分を並べ替えて返す（重複・範囲外を除去）
  function sendMinutes() {
    const seen = [];
    (currentMode().minutes || []).forEach((m) => {
      const v = Math.floor(Number(m));
      if (!isNaN(v) && v >= 0 && v <= 59 && seen.indexOf(v) < 0) seen.push(v);
    });
    return seen.sort((a, b) => a - b);
  }

  // 次に自動送信が走る予定時刻（表示用）
  function nextScheduledLabel(d) {
    const mins = sendMinutes();
    if (mins.length === 0) return 'なし';
    const nowMin = d.getHours() * 60 + d.getMinutes();
    for (let h = 0; h <= 24; h++) {
      for (const m of mins) {
        const slot = (d.getHours() + h) * 60 + m;
        if (slot > nowMin) return minToHM(slot);
      }
    }
    return 'なし';
  }

  function nowHHMMSS() {
    const d = new Date();
    const p = n => ('0' + n).slice(-2);
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* ============ 表の抽出 ============ */

  // ExSD集計表を探す。クラス名に依存すると画面改修で壊れるため、
  // 「PickingNotYetPicked と 合計 の両方を含むtable」という内容ベースで特定する。
  // 入れ子tableがある場合に備え、条件を満たす最も内側のtableを選ぶ。
  /* ---- 49：ExSD Range「± 7 days」の表 ----
     「Next 3 days」の表は 合計・Earlier（合計）・Range（合計）・CPT…・Later（合計）の列だったが、
     「± 7 days」では Earlier・Range・Later の列がなく、過ぎた CPT も先の CPT も1本ずつ並ぶ（数百列）。
     ・見出し行は「時刻（HH:MM）がある最初の行」で見つける（Earlier・Range の有無によらない）
     ・列の年は、左から順に並んでいることを使って決める（12月に翌年7月の列が出ても過去にしない）
     ・前の「Range」に当たる範囲は、今日の0時〜4日後の0時（前の表と同じ）。進捗管理シート・出荷予測へは、
       この範囲で Earlier・Range・Later を足し合わせた、前と同じ形の表にして送る（GAS は変えない） */
  const RANGE_DAYS = 4;
  function rangeWin() { const d = new Date(); d.setHours(0, 0, 0, 0); return [d.getTime(), d.getTime() + RANGE_DAYS * 86400000]; }
  function headRowOf(trs) { return trs.find((tr) => /\d{1,2}:\d{2}/.test(tr.textContent || '') && /合計|Planned/.test(tr.textContent || '')); }
  const isBucketed = (head) => /Earlier|Range|Later/.test(head.textContent || '');
  // 見出しの各列 → { col, td, t（時刻のない列は null）, earlier, date（日付が出ている列）, mo, d, hh, mi }
  function headCols(head) {
    const now = new Date(); let mo = null, d = null, prevT = 0, yy = null; const out = [];
    rowCols(head).forEach((x) => {
      const txt = cellLines(x.td).join(' ');
      const o = { col: x.col, td: x.td, txt: txt, t: null, earlier: /Earlier/i.test(txt) };
      const tm = txt.match(/(\d{1,2}):(\d{2})/);
      if (tm && !o.earlier) {
        const dm = txt.match(/(\d{1,2})\s*月\s*(\d{1,2})/); if (dm) { mo = +dm[1]; d = +dm[2]; o.date = true; }
        if (mo == null) { mo = now.getMonth() + 1; d = now.getDate(); }
        if (yy == null) { yy = now.getFullYear(); if (mo - (now.getMonth() + 1) > 6) yy--; else if ((now.getMonth() + 1) - mo > 6) yy++; }
        let t = new Date(yy, mo - 1, d, +tm[1], +tm[2]).getTime();
        while (prevT && t < prevT - 86400000) { yy++; t = new Date(yy, mo - 1, d, +tm[1], +tm[2]).getTime(); }   // 年をまたいだ
        prevT = t; Object.assign(o, { t: t, mo: mo, d: d, hh: tm[1], mi: tm[2] });
      }
      out.push(o);
    });
    return out;
  }
  // 「± 7 days」の表を、前の「Next 3 days」の表をコピーしたときと同じ形の文字列にする（前の形の表なら null）
  function bucketText(table) {
    const trs = Array.from(table.rows), head = headRowOf(trs);
    if (!head || isBucketed(head)) return null;
    const [ws, we] = rangeWin(), H = headCols(head).filter((h) => h.t != null);
    const inR = H.filter((h) => h.t >= ws && h.t < we), E = H.filter((h) => h.t < ws), L = H.filter((h) => h.t >= we);
    let lastDay = '';
    const hcells = ['Planned', '合計', 'Earlier\n合計', 'Range\n合計'].concat(inR.map((h) => {
      const day = h.mo + '/' + h.d, lab = (day !== lastDay ? h.mo + '月 ' + h.d : '') + '\n' + h.hh + ':' + h.mi; lastDay = day; return lab;   // コピーしたときと同じく、日付のない列は「改行＋時刻」
    }), ['Later\n合計']);
    const lines = [hcells.join(' \t')];
    trs.forEach((tr) => {
      if (tr === head || !tr.cells.length) return;
      const name = cellLines(tr.cells[0]).join(' ');
      if (!name) return;
      if (tr.cells.length < 3) { lines.push(name + ' \t'); return; }   // Picking などの見出しだけの行
      const m = {}; rowCols(tr).forEach((x) => { m[x.col] = x.td; });
      const v = (h) => cellNum(m[h.col]), sum = (a) => a.reduce((q, h) => q + v(h), 0);
      lines.push([name, cellNum(m[1])].concat([sum(E), sum(inR)], inR.map(v), [sum(L)]).join(' \t'));
    });
    return lines.join('\n');
  }

  function findSummaryTable(root) {
    const tables = Array.from((root || document).querySelectorAll('table'));
    const candidates = tables.filter((t) => {
      const text = t.textContent || '';
      return text.indexOf('PickingNotYetPicked') > -1 && text.indexOf('合計') > -1;
    });
    if (candidates.length === 0) return null;
    // 他の候補を内包していないものを優先（＝最も内側）
    for (const t of candidates) {
      const containsOther = candidates.some(o => o !== t && t.contains(o));
      if (!containsOther) return t;
    }
    return candidates[0];
  }

  // 表を「手でコピーして貼り付けたときの文字列」に変換する。
  //
  // ここが本スクリプトの肝。DOMを自前で走査して組み立てると、
  //   ・見出しの <br>（"9 18"＋"03:30"）が textContent では詰まって "9 1803:30" になり、
  //     GAS側の時刻抽出が効かなくなる
  //   ・空セルの扱いが貼付時とずれ、CPT列が左に1つずれる
  // といった差異が出て、既存の取込ロジックが誤動作する。
  //
  // そのためブラウザ自身の text/plain 化（Selection API）を使う。
  // 得られる文字列は、利用者が手で選択してコピーしたものと同一になるため、
  // GAS側は手貼りとまったく同じ経路（importText）で処理できる。
  function extractTableText(table) {
    const bt = bucketText(table); if (bt) return bt;   // 49：± 7 days の表は前と同じ形に組み直す
    const viaSelection = textViaSelection(table);
    if (viaSelection && viaSelection.indexOf('\t') > -1) return viaSelection;
    // Selectionが使えない/タブ区切りにならない環境では自前組み立てにフォールバックする
    if (DEBUG) console.warn('[RSS] Selectionでのテキスト化に失敗したため、自前組み立てにフォールバックします');
    return buildTsvFallback(table);
  }

  // 一瞬だけ表を選択状態にしてテキストを取り出し、元の選択範囲を復元する。
  function textViaSelection(table) {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel) return null;

    // 利用者が別の場所を選択中かもしれないので退避しておく
    const saved = [];
    for (let i = 0; i < sel.rangeCount; i++) saved.push(sel.getRangeAt(i).cloneRange());

    let text = null;
    try {
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNode(table);
      sel.addRange(range);
      text = sel.toString();
    } catch (e) {
      if (DEBUG) console.warn('[RSS] Selection失敗:', e);
      text = null;
    } finally {
      try {
        sel.removeAllRanges();
        saved.forEach(r => sel.addRange(r));
      } catch (e) { /* 復元に失敗しても処理は続行する */ }
    }
    return text;
  }

  // フォールバック用のタブ区切り組み立て。
  //
  // <br> は「改行」に置き換える。これはブラウザのコピー挙動と同じであり、
  // かつ既存GASの取込ロジックがこの改行に依存しているため。
  // 実際の貼付テキストでは、見出しの2段目(時刻)が独立した行として現れ、
  //   合計 \t9月 18
  //   03:30 \t
  //   10:10 \t
  // という形になる。GASの rejoinWrappedRows() は各行の先頭セルを「行名」として
  // 保持するので、この形であれば時刻が行名として残り、extractCptTimes() が
  // CPT時刻を正しく拾える。<br>を空白にして1行にまとめてしまうと、
  // 見出し行は整数を含まないため丸ごと捨てられ、CPT時刻が1件も取れなくなる。
  function buildTsvFallback(table) {
    const rows = Array.from(table.querySelectorAll('tr'));
    const lines = [];
    rows.forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll('th, td'));
      if (tds.length === 0) return;
      const cells = tds.map((td) => {
        const clone = td.cloneNode(true);
        clone.querySelectorAll('br').forEach((br) => {
          br.parentNode.replaceChild(document.createTextNode('\n'), br);
        });
        // 改行は「保持」し、空白だけを整える。
        // trim() をそのまま使うとセル先頭の改行（"<br>10:10" 由来）が消え、
        // 見出しの時刻が1行に詰まってCPT時刻を拾えなくなる。
        return (clone.textContent || '')
          .replace(/ /g, ' ')
          .replace(/[ \t]+/g, ' ')
          .replace(/ *\n */g, '\n')
          .replace(/^[ \t]+|[ \t]+$/g, '');
      });
      if (cells.some(v => v !== '')) lines.push(cells.join('\t'));
    });
    return lines.join('\n');
  }

  // 送信前の簡易チェック。GAS側でも検証されるが、明らかに壊れている場合は
  // 無駄な送信をせず、手元で原因が分かるようにする。
  function validateText(text) {
    const problems = [];
    if (!text || !text.trim()) {
      problems.push('抽出結果が空です。');
      return { ok: false, problems };
    }
    if (text.indexOf('\t') < 0) {
      problems.push('タブ区切りになっていません。表の選択に失敗している可能性があります。');
    }
    // 見出しの時刻が拾えないと、CPT列が全て空のまま取り込まれてしまう
    if (!/\d{1,2}:\d{2}/.test(text)) {
      problems.push('CPT時刻(HH:MM)が見つかりません。見出し行が取得できていない可能性があります。');
    }
    REQUIRED_ROW_NAMES.forEach((name) => {
      if (text.indexOf(name) < 0) problems.push('「' + name + '」が見つかりません。');
    });
    return { ok: problems.length === 0, problems };
  }

  /* ============ 送信 ============ */

  function postToGas(payload) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: GAS_URL,
        // application/json にするとプリフライトの対象になりうるため text/plain で送る。
        // GAS側は e.postData.contents を自前でJSON.parseするので中身はJSONのままでよい。
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        data: JSON.stringify(payload),
        timeout: REQUEST_TIMEOUT_MS,
        onload: (res) => {
          try {
            resolve(JSON.parse(res.responseText));
          } catch (e) {
            // GASがエラーページ(HTML)を返した場合など。
            // 応答が返っている以上、再試行しても同じ結果になるので retriable にしない。
            const err = new Error('応答を解釈できません (HTTP ' + res.status + '): ' +
              String(res.responseText || '').slice(0, 200));
            err.retriable = false;
            reject(err);
          }
        },
        onerror: () => {
          const err = new Error('通信に失敗しました。@connect の設定とGAS URLを確認してください。');
          err.retriable = true;
          reject(err);
        },
        ontimeout: () => {
          const err = new Error('応答待ちがタイムアウトしました（' +
            Math.round(REQUEST_TIMEOUT_MS / 1000) + '秒）。');
          err.retriable = true;
          reject(err);
        }
      });
    });
  }

  // 出荷予測用GASへ同じ内容を送る。
  // 結果は待たない（本送信と並行して走る）。失敗しても本送信・パネルの主表示には影響させない。
  function postForecast(payload) {
    if (!FC_URL || FC_URL.indexOf('https://') !== 0) return;
    fcResult = { ok: null, msg: '送信中...', at: nowHHMMSS() };
    GM_xmlhttpRequest({
      method: 'POST',
      url: FC_URL,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      data: JSON.stringify(payload),
      timeout: REQUEST_TIMEOUT_MS,
      onload: (res) => {
        let r = null;
        try { r = JSON.parse(res.responseText); } catch (e) { r = null; }
        fcResult = r
          ? { ok: !!r.ok, msg: r.msg || '(メッセージなし)', at: nowHHMMSS() }
          : { ok: false, msg: '応答を解釈できません (HTTP ' + res.status + ')', at: nowHHMMSS() };
        if (DEBUG) console.log('[RSS] 出荷予測:', res.responseText);
        renderPanel();
      },
      onerror: () => {
        fcResult = { ok: false, msg: '通信に失敗しました', at: nowHHMMSS() };
        console.warn('[RSS] 出荷予測の送信に失敗しました');
        renderPanel();
      },
      ontimeout: () => {
        fcResult = { ok: false, msg: 'タイムアウトしました', at: nowHHMMSS() };
        console.warn('[RSS] 出荷予測の送信がタイムアウトしました');
        renderPanel();
      }
    });
  }

  function wait(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  // タイムアウトや通信エラーのときだけ再試行する。
  //
  // 注意: タイムアウトは「GAS側が処理していない」ことを意味しない。
  // 応答だけが間に合わなかった場合、送信済みの可能性がある。
  // ただしGASは同じ時刻ラベルの行を上書きするため、再送しても行は重複しない。
  async function postWithRetry(payload, onAttempt) {
    let lastErr = null;
    for (let attempt = 0; attempt <= RETRY_COUNT; attempt++) {
      if (attempt > 0) {
        if (onAttempt) onAttempt(attempt, RETRY_COUNT);
        await wait(RETRY_WAIT_MS);
      }
      try {
        return await postToGas(payload);
      } catch (err) {
        lastErr = err;
        if (err.retriable === false) break;
        if (DEBUG) console.warn('[RSS] 送信失敗（%d回目）: %s', attempt + 1, err.message);
      }
    }
    throw lastErr;
  }

  // slotMin: 自動送信時のみ渡す。成功したらそのスロットを送信済みとして記録する。
  // 手動送信では渡さないため、その後の自動送信予定は消費されない。
  async function sendNow(timeLabel, isAuto, slotMin) {
    if (sending) return;
    if (!isConfigured()) {
      lastResult = { ok: false, msg: '送信先が未設定です。マスターPCの設定で設定コードを貼り付けてください。', at: nowHHMMSS() };
      renderPanel();
      return;
    }

    const table = findSummaryTable();
    if (!table) {
      lastResult = { ok: false, msg: 'ExSD集計表が見つかりませんでした。表が描画されてから再度お試しください。', at: nowHHMMSS() };
      renderPanel();
      return;
    }

    const text = extractTableText(table);
    const check = validateText(text);
    if (!check.ok) {
      lastResult = { ok: false, msg: check.problems.join(' '), at: nowHHMMSS() };
      if (DEBUG) console.warn('[RSS] 抽出テキスト:', text);
      renderPanel();
      return;
    }

    // 表示オプションが決めたものと違う表は、数字が変わってしまうため自動では送らない
    // （手動送信は送るが、出荷予測側では受け付けられない）
    const opt = readOptions();
    if (isAuto && !opt.ok) {
      lastResult = {
        ok: false,
        msg: '表示オプションがそろっていないため自動送信を見送りました（' +
          Object.keys(opt.opts).map((k) => k + '=' + opt.opts[k]).join(' / ') + '）',
        at: nowHHMMSS()
      };
      renderPanel();
      return;
    }

    sending = true;
    lastResult = { ok: null, msg: '送信中...', at: nowHHMMSS() };
    renderPanel();

    const label = timeLabel || labelForNow(new Date());
    const payload = {
      token: TOKEN,
      time: label,
      text: text,
      meta: {
        site: getCurrentSiteCode(),
        url: location.href,
        sentAt: new Date().toISOString(),
        auto: !!isAuto,
        pcId: getPcId(),
        pcName: getPcName(),
        optOk: opt.ok,
        opts: opt.opts,
        ver: scriptVersion()
      }
    };

    if (DEBUG) console.log('[RSS] 送信 label=%s slot=%s 行数=%d 文字数=%d',
      label, slotMin == null ? '(手動)' : minToHM(slotMin), text.split('\n').length, text.length);

    // 出荷予測用GASにも同じ内容を送る（結果は待たない）
    postForecast(payload);

    try {
      const res = await postWithRetry(payload, (attempt, max) => {
        lastResult = {
          ok: null,
          msg: '応答がないため再送します（' + attempt + '/' + max + '）...',
          at: nowHHMMSS()
        };
        renderPanel();
      });
      lastResult = { ok: !!res.ok, msg: res.msg || '(メッセージなし)', at: nowHHMMSS() };
      if (res.ok && slotMin != null) setLastSentSlot(slotMin);
      setTimeout(() => cptTick(true), 1000);
      if (DEBUG) console.log('[RSS] 応答:', res);
    } catch (err) {
      const hint = err.retriable
        ? ' GAS側で処理が完了している可能性があります。webhook_logシートを確認してください。'
        : '';
      lastResult = { ok: false, msg: String(err.message || err) + hint, at: nowHHMMSS() };
      console.error('[RSS] 送信失敗:', err);
    } finally {
      sending = false;
      renderPanel();
    }
  }

  /* ============ 自動送信の判定 ============ */

  // 「いま送るべきスロット」を返す。無ければ null。
  // 戻り値はその日の0時起点の分数。
  function findDueSlot(now) {
    const mins = sendMinutes();
    if (mins.length === 0) return null;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const win = Math.max(1, Math.min(59, SEND_WINDOW_MIN));

    // 現在の時と1つ前の時の枠を見る。
    // 例: 毎時58分・猶予5分なら、次の時の0〜2分もその枠の猶予内として扱う。
    let due = null;
    [-1, 0].forEach((hOff) => {
      mins.forEach((m) => {
        const slot = (now.getHours() + hOff) * 60 + m;
        if (slot <= nowMin && nowMin < slot + win) {
          if (due === null || slot > due) due = slot;
        }
      });
    });
    if (due !== null) return due;

    // 猶予を過ぎて取りこぼしたスロットを、設定に応じて拾い直す
    if (CATCH_UP) {
      const last = getLastSentSlot();
      let missed = null;
      mins.forEach((m) => {
        const slot = now.getHours() * 60 + m;
        if (slot <= nowMin && slot > last) {
          if (missed === null || slot > missed) missed = slot;
        }
      });
      if (missed !== null) return missed;
    }

    return null;
  }

  /* ============ 送信前リロード ============ */
  // リロードするとスクリプトの状態が消えるため、「どの枠の送信のためにリロードしたか」を
  // GM_setValueにマーカーとして残し、リロード後の起動時にそれを見て送信を続行する。
  //
  // マーカー: { day, slot, tries, at, attempted }
  //   day       … 日付キー（日をまたいだ古いマーカーを無視するため）
  //   slot      … 送信対象のスロット（0時起点の分数）
  //   tries     … この枠でリロードした回数
  //   at        … 最後にリロードした時刻(ms)
  //   attempted … リロード後の送信処理を実行済みか（成否を問わず。二重実行防止）

  // リロード後の送信を続行してよい経過時間の上限。
  // これより古い未処理マーカーは「リロード後にブラウザが閉じられた」等とみなして捨てる。
  const RELOAD_RESUME_MS = 3 * 60 * 1000;
  // 同じ枠で再びリロードしないようにマーカーを保持しておく時間
  const RELOAD_MARKER_TTL_MS = 60 * 60 * 1000;

  function reloadMarkerKey() {
    return 'rss_reload_marker:' + getCurrentSiteCode();
  }

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function getReloadMarker() {
    try {
      const raw = GM_getValue(reloadMarkerKey(), '');
      if (!raw) return null;
      const m = JSON.parse(raw);
      if (!m || m.day !== todayKey()) return null;
      if (Date.now() - m.at > RELOAD_MARKER_TTL_MS) return null;
      return m;
    } catch (e) {
      return null;
    }
  }

  function setReloadMarker(m) {
    try { GM_setValue(reloadMarkerKey(), JSON.stringify(m)); } catch (e) { /* noop */ }
  }

  function reloadForSlot(slotMin, prevTries) {
    const tries = (prevTries || 0) + 1;
    setReloadMarker({ day: todayKey(), slot: slotMin, tries: tries, at: Date.now(), attempted: false });
    lastResult = {
      ok: null,
      msg: minToHM(slotMin) + ' 枠の送信前にページをリロードします（' + tries + '/' + RELOAD_MAX_TRIES + '）...',
      at: nowHHMMSS()
    };
    renderPanel();
    if (DEBUG) console.log('[RSS] 送信前リロード slot=%s tries=%d', minToHM(slotMin), tries);
    setTimeout(() => location.reload(), 800);
  }

  // 表が描画され、内容が落ち着くまで待つ。取れなければ null。
  async function waitForStableTable(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let prev = null;
    while (Date.now() < deadline) {
      const t = findSummaryTable();
      if (t) {
        const txt = extractTableText(t);
        if (validateText(txt).ok) {
          if (txt === prev) return t;
          prev = txt;
        } else {
          prev = null;
        }
      } else {
        prev = null;
      }
      await wait(TABLE_SETTLE_MS);
    }
    return null;
  }

  // リロード後の起動で呼ばれる。表の描画を待ってから、マーカーの枠を送る。
  async function sendAfterReload(marker) {
    preparing = true;
    lastResult = { ok: null, msg: 'リロード後、表の描画を待っています...', at: nowHHMMSS() };
    renderPanel();

    let table = null;
    try {
      table = await waitForStableTable(TABLE_WAIT_MS);
    } finally {
      preparing = false;
    }

    if (!autoSend) {
      // 待っている間に自動送信がOFFにされた
      setReloadMarker(Object.assign({}, marker, { attempted: true }));
      lastResult = { ok: false, msg: '自動送信がOFFになったため送信を中止しました。', at: nowHHMMSS() };
      renderPanel();
      return;
    }

    if (!table) {
      if (marker.tries < RELOAD_MAX_TRIES) {
        reloadForSlot(marker.slot, marker.tries);
        return;
      }
      setReloadMarker(Object.assign({}, marker, { attempted: true }));
      lastResult = {
        ok: false,
        msg: 'リロード後に集計表が表示されなかったため、' + minToHM(marker.slot) + ' 枠の自動送信を見送りました。',
        at: nowHHMMSS()
      };
      renderPanel();
      return;
    }

    // 送信の成否にかかわらず、この枠のリロード起点の処理は1回で終える
    // （送信失敗時の再試行は sendNow 内の postWithRetry が担う）
    setReloadMarker(Object.assign({}, marker, { attempted: true }));
    await sendNow(labelForSlot(marker.slot), true, marker.slot);
  }

  /* ============ 複数タブの調停 ============ */
  // タブごとのID（リロードしても同じタブなら変わらない）
  function getTabId() {
    let id = sessionStorage.getItem('rss_tab_id');
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem('rss_tab_id', id);
    }
    return id;
  }

  // この枠を送る権利を取る。別のタブが先に取っていれば false。
  // 取ったタブが10分以上たっても送れていない（閉じられた等）ときは、取り直せる。
  function claimSlot(slotMin) {
    const key = 'rss_slot_claim:' + getCurrentSiteCode();
    const me = getTabId();
    let c = null;
    try { c = JSON.parse(GM_getValue(key, '') || 'null'); } catch (e) { c = null; }
    if (c && c.day === todayKey() && c.slot === slotMin && c.tab !== me && Date.now() - c.at < 10 * 60 * 1000) {
      if (DEBUG) console.log('[RSS] %s 枠は別のタブが送信します（このタブは送りません）', minToHM(slotMin));
      return false;
    }
    if (!c || c.tab !== me || c.slot !== slotMin || c.day !== todayKey()) {
      try { GM_setValue(key, JSON.stringify({ day: todayKey(), slot: slotMin, tab: me, at: Date.now() })); } catch (e) { /* noop */ }
    }
    return true;
  }

  /* ============ 自動送信の実行 ============ */

  function tickAutoSend() {
    if (!autoSend || sending || preparing) return;

    // リロード直後なら、リロード前に予定していた枠の送信を続行する。
    // 送信猶予(SEND_WINDOW_MIN)を過ぎていても、リロード起点の送信は完了させる。
    const marker = getReloadMarker();
    if (marker && !marker.attempted) {
      if (Date.now() - marker.at <= RELOAD_RESUME_MS && getLastSentSlot() !== marker.slot) {
        sendAfterReload(marker);
        return;
      }
      // 古い未処理マーカーは処理済み扱いにして、同じ枠で再リロードしない
      setReloadMarker(Object.assign({}, marker, { attempted: true }));
    }

    const now = new Date();
    const due = findDueSlot(now);
    if (due === null) return;
    if (getLastSentSlot() === due) return;   // このスロットは送信済み

    // 同じPCでRodeoのタブを複数開いていても、1つの枠を送るのは1つのタブだけにする
    if (!claimSlot(due)) return;

    if (RELOAD_BEFORE_SEND) {
      // この枠はリロード起点ですでに処理した（送信失敗・表が出なかった等）。
      // 繰り返しリロードしないよう、ここでは何もしない。
      if (marker && marker.slot === due) return;
      reloadForSlot(due, 0);
      return;
    }

    // 表がまだ描画されていない可能性があるため、無ければ次のtickに回す
    // （猶予の範囲内なら、次の1分後の判定で再度拾える）
    if (!findSummaryTable()) return;

    sendNow(labelForSlot(due), true, due);
  }

  /* ============ プレビュー ============ */

  let lastPreviewText = '';

  function buildPreviewHtml() {
    const table = findSummaryTable();
    if (!table) return '<div class="rss-note ng">ExSD集計表が見つかりません。</div>';

    const text = extractTableText(table);
    lastPreviewText = text;
    const check = validateText(text);
    const lines = text.split('\n');

    if (DEBUG) {
      console.log('[RSS] 抽出テキスト（%d行 / %d文字）:', lines.length, text.length);
      console.log(text);
    }

    let html = '<div class="rss-note">送信内容: ' + lines.length + '行 / ' + text.length + '文字' +
      '　<button class="rss-btn" id="rss-copy" style="padding:1px 8px;">クリップボードにコピー</button></div>';

    if (!check.ok) {
      html += '<div class="rss-note ng">' + esc(check.problems.join(' ')) + '</div>';
    }

    // 先頭と、必須行の周辺だけを抜粋表示する（全文はコンソールとコピーで確認できる）
    const shown = [];
    lines.forEach((l, i) => {
      const isHead = i < 2;
      const isKey = REQUIRED_ROW_NAMES.concat(OPTIONAL_ROW_NAMES).some(n => l.indexOf(n) === 0);
      if (isHead || isKey) shown.push(l);
    });
    html += '<pre class="rss-pre">' + esc(shown.join('\n')) + '</pre>';
    html += '<div class="rss-note">※「クリップボードにコピー」した内容を、普段の貼付ダイアログに貼って同じ結果になるか確認できます。</div>';
    return html;
  }

  function copyPreviewText() {
    if (!lastPreviewText) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(lastPreviewText).then(
        () => { lastResult = { ok: true, msg: 'クリップボードにコピーしました。', at: nowHHMMSS() }; renderPanel(); },
        () => { legacyCopy(lastPreviewText); }
      );
    } else {
      legacyCopy(lastPreviewText);
    }
  }

  // navigator.clipboard が使えない場合の代替手段
  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    lastResult = {
      ok: ok,
      msg: ok ? 'クリップボードにコピーしました。' : 'コピーに失敗しました。コンソール出力から取得してください。',
      at: nowHHMMSS()
    };
    renderPanel();
  }

  /* ============ 画面スリープ防止 ============ */
  // Screen Wake Lock API を使う。ブラウザの仕様上、以下の点に注意:
  //   ・タブが非表示（別タブに切替・ウィンドウ最小化）になると自動で解除される。
  //     表示に戻ったタイミングで取り直す（visibilitychange）。
  //   ・Rodeoのページ全体リロードでも解除されるが、再読込後の起動時に取り直す。
  //   ・環境によっては取得が拒否されることがあるため、定期判定と画面クリック時にも再試行する。

  function wakeLockSupported() {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator &&
      navigator.wakeLock && typeof navigator.wakeLock.request === 'function';
  }

  function setWakeState(s) {
    if (wakeState === s) return;
    wakeState = s;
    if (DEBUG) console.log('[RSS] 画面スリープ防止: %s%s', s, wakeError ? ' (' + wakeError + ')' : '');
    if (started) renderPanel();
  }

  async function acquireWakeLock() {
    if (!keepAwake) return;
    if (!wakeLockSupported()) { setWakeState('unsupported'); return; }
    if (wakeLock && !wakeLock.released) { setWakeState('on'); return; }
    if (wakeLockPending) return;
    if (document.visibilityState !== 'visible') { setWakeState('hidden'); return; }

    wakeLockPending = true;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      // request待ちの間にOFFにされた場合は即解除する
      if (!keepAwake) {
        try { await sentinel.release(); } catch (e) { /* noop */ }
        return;
      }
      wakeLock = sentinel;
      wakeError = '';
      sentinel.addEventListener('release', () => {
        if (wakeLock === sentinel) wakeLock = null;
        if (!keepAwake) setWakeState('off');
        else setWakeState(document.visibilityState === 'visible' ? 'off' : 'hidden');
        // 表示中なのに解除された場合（OS側の省電力等）は取り直す
        if (keepAwake && document.visibilityState === 'visible') {
          setTimeout(acquireWakeLock, 1000);
        }
      });
      setWakeState('on');
    } catch (e) {
      wakeError = (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : String(e));
      setWakeState('error');
    } finally {
      wakeLockPending = false;
    }
  }

  async function releaseWakeLock() {
    const sentinel = wakeLock;
    wakeLock = null;
    if (sentinel && !sentinel.released) {
      try { await sentinel.release(); } catch (e) { /* noop */ }
    }
    setWakeState('off');
  }

  function wakeStatusText() {
    if (!keepAwake) return '停止中';
    switch (wakeState) {
      case 'on': return '有効';
      case 'hidden': return 'タブ非表示中（表示に戻ると再開）';
      case 'unsupported': return 'このブラウザは非対応';
      case 'error': return '取得失敗・再試行中' + (wakeError ? '（' + wakeError + '）' : '');
      default: return '取得待ち';
    }
  }

  function initWakeLock() {
    keepAwake = getKeepAwakePref();

    document.addEventListener('visibilitychange', () => {
      if (!keepAwake) return;
      if (document.visibilityState === 'visible') acquireWakeLock();
      else setWakeState('hidden');
    });

    // 取得が拒否された環境向け: 画面操作をきっかけに取り直す
    document.addEventListener('pointerdown', () => {
      if (keepAwake && !wakeLock) acquireWakeLock();
    }, true);

    acquireWakeLock();
  }

  /* ============ UI ============ */

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ensureStyles() {
    if (document.getElementById('rss-sync-style')) return;
    const style = document.createElement('style');
    style.id = 'rss-sync-style';
    style.textContent = `
      #${PANEL_ID}{position:fixed;bottom:20px;left:20px;width:360px;max-width:90vw;background:#fff;border:1px solid #d5d9d9;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,0.25);font-family:Arial,sans-serif;font-size:12px;z-index:2147483646;overflow:hidden;}
      #${PANEL_ID} .rss-header{background:#1a232e;color:#fff;padding:7px 10px;display:flex;justify-content:space-between;align-items:center;font-weight:bold;}
      #${PANEL_ID} .rss-close{cursor:pointer;color:#fff;background:transparent;border:none;font-size:15px;line-height:1;}
      #${PANEL_ID} .rss-row{padding:6px 10px;border-bottom:1px solid #eee;display:flex;gap:6px;align-items:center;flex-wrap:wrap;}
      #${PANEL_ID} button.rss-btn{padding:4px 10px;border:1px solid #c5c9c9;border-radius:5px;background:#f6f6f6;cursor:pointer;font-size:11px;}
      #${PANEL_ID} button.rss-btn:hover{background:#ececec;}
      #${PANEL_ID} button.rss-btn.primary{background:#3fb6a8;border-color:#2f9c90;color:#fff;font-weight:bold;}
      #${PANEL_ID} button.rss-btn.primary:hover{background:#35a294;}
      #${PANEL_ID} button.rss-btn[disabled]{opacity:0.5;cursor:default;}
      #${PANEL_ID} .rss-auto{display:flex;align-items:center;gap:5px;font-size:11px;color:#333;}
      #${PANEL_ID} .rss-wake{font-size:10.5px;color:#666;}
      #${PANEL_ID} .rss-wake.on{color:#14564e;font-weight:bold;}
      #${PANEL_ID} .rss-wake.ng{color:#7a1c1c;}
      #${PANEL_ID} .rss-status{padding:6px 10px;font-size:11px;line-height:1.5;max-height:110px;overflow:auto;}
      #${PANEL_ID} .rss-status.ok{background:#eaf7f5;color:#14564e;}
      #${PANEL_ID} .rss-status.ng{background:#fdecea;color:#7a1c1c;}
      #${PANEL_ID} .rss-status.busy{background:#fffde7;color:#6b5900;}
      #${PANEL_ID} .rss-fc{padding:4px 10px;font-size:10.5px;line-height:1.5;border-top:1px solid #eee;}
      #${PANEL_ID} .rss-fc.ok{color:#14564e;}
      #${PANEL_ID} .rss-fc.ng{color:#7a1c1c;}
      #${PANEL_ID} .rss-fc.busy{color:#6b5900;}
      #${PANEL_ID} .rss-note{padding:5px 10px;font-size:10.5px;color:#666;}
      #${PANEL_ID} .rss-note.ng{color:#7a1c1c;}
      #${PANEL_ID} .rss-preview{width:100%;border-collapse:collapse;font-size:10.5px;}
      #${PANEL_ID} .rss-preview th{background:#fafafa;text-align:left;padding:3px 6px;border-bottom:1px solid #ddd;}
      #${PANEL_ID} .rss-preview td{padding:3px 6px;border-bottom:1px solid #f5f5f5;}
      #${PANEL_ID} .rss-preview tr.ng td{background:#fdecea;}
      #${PANEL_ID} .rss-pre{margin:0;padding:6px 10px;background:#fafafa;border-top:1px solid #eee;font-size:10px;line-height:1.45;white-space:pre;overflow:auto;max-height:180px;font-family:Consolas,Menlo,monospace;}
      #${PANEL_ID} .rss-hbtns{display:flex;align-items:center;gap:2px;}
      #${PANEL_ID} .rss-minbtn{cursor:pointer;color:#fff;background:transparent;border:1px solid rgba(255,255,255,.35);border-radius:3px;font-size:11px;line-height:1;padding:2px 6px;margin-right:4px;}
      #${PANEL_ID} .rss-minbtn:hover{background:rgba(255,255,255,.15);}
      #${PANEL_ID}.rss-is-min{width:auto;}
      #${PANEL_ID}.rss-is-min .rss-header{gap:10px;padding:5px 8px 5px 10px;}
      #${PANEL_ID} .rss-mini{font-weight:normal;font-size:11px;color:#cbd5e1;white-space:nowrap;display:flex;align-items:center;gap:5px;}
      #${PANEL_ID} .rss-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#94a3b8;}
      #${PANEL_ID} .rss-dot.ok{background:#34d399;}
      #${PANEL_ID} .rss-dot.ng{background:#f87171;}
      #${PANEL_ID} .rss-dot.busy{background:#facc15;}
      #${TOGGLE_ID}{position:fixed;bottom:20px;left:20px;background:#1a232e;color:#fff;border-radius:20px;padding:7px 13px;font-size:11px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.3);z-index:2147483646;font-family:Arial,sans-serif;}
    `;
    document.head.appendChild(style);
  }

  function showToggleButton() {
    const old = document.getElementById(TOGGLE_ID);
    if (old) old.remove();
    const btn = document.createElement('div');
    btn.id = TOGGLE_ID;
    btn.textContent = 'シート送信パネル';
    btn.addEventListener('click', () => {
      panelHidden = false;
      try { GM_setValue('rss_panel_hidden', false); } catch (e) { /* noop */ }
      btn.remove();
      renderPanel();
    });
    document.body.appendChild(btn);
  }

  function renderPanel() {
    ensureStyles();

    const old = document.getElementById(PANEL_ID);
    if (old) old.remove();
    const oldToggle = document.getElementById(TOGGLE_ID);
    if (oldToggle) oldToggle.remove();

    if (panelHidden) {
      showToggleButton();
      return;
    }

    const panel = document.createElement('div');
    panel.id = PANEL_ID;

    const now = new Date();

    // 最小化中：見出しバーに状態だけを小さく出す
    if (panelMin) {
      const st = (r) => !r ? '' : (r.ok === null ? 'busy' : (r.ok ? 'ok' : 'ng'));
      const s1 = st(lastResult), s2 = cptOn ? st(cptResult) : '', s3 = roOn ? st(roResult) : '';
      const dot = (s1 === 'ng' || s2 === 'ng' || s3 === 'ng') ? 'ng' : ((s1 === 'busy' || sending || preparing) ? 'busy' : ((s1 || s2) ? 'ok' : ''));
      const lastSlotMin = getLastSentSlot();
      const tip = [lastResult ? '[' + lastResult.at + '] ' + lastResult.msg : 'まだ送信していません',
        cptResult ? '進捗モニター [' + cptResult.at + '] ' + cptResult.msg : '',
        roResult ? '階層別オーダー [' + roResult.at + '] ' + roResult.msg : ''].filter(Boolean).join('\n');
      panel.className = 'rss-is-min';
      panel.innerHTML =
        '<div class="rss-header"><span>' + esc(getCurrentSiteCode()) + ' → 進捗管理シート</span>' +
        '<span class="rss-mini" title="' + esc(tip) + '"><span class="rss-dot ' + dot + '"></span>' +
          esc((sending || preparing) ? '送信中' : ('送信済 ' + (lastSlotMin >= 0 ? minToHM(lastSlotMin) : 'なし') + '・次回 ' + (autoSend ? nextScheduledLabel(now) : '停止'))) + '</span>' +
        '<span class="rss-hbtns"><button class="rss-minbtn" title="展開">＋</button><button class="rss-close">&times;</button></span></div>';
      document.body.appendChild(panel);
      panel.querySelector('.rss-minbtn').addEventListener('click', () => {
        panelMin = false;
        try { GM_setValue('rss_panel_min', false); } catch (e) { /* noop */ }
        renderPanel();
      });
      panel.querySelector('.rss-close').addEventListener('click', () => {
        panelHidden = true;
        try { GM_setValue('rss_panel_hidden', true); } catch (e) { /* noop */ }
        renderPanel();
      });
      return;
    }
    const manualLabel = labelForNow(now);
    const lastSlot = getLastSentSlot();
    const scheduleText = sendMinutes().length
      ? ('毎時' + sendMinutes().map(m => pad2(m) + '分').join('・'))
      : '設定なし';

    let statusClass = '';
    let statusHtml = '<div class="rss-note">まだ送信していません。</div>';
    if (lastResult) {
      statusClass = lastResult.ok === null ? 'busy' : (lastResult.ok ? 'ok' : 'ng');
      statusHtml = '<div class="rss-status ' + statusClass + '">' +
        '[' + esc(lastResult.at) + '] ' + esc(lastResult.msg).replace(/\n/g, '<br>') + '</div>';
    }

    let fcHtml = '';
    if (FC_URL && fcResult) {
      const fcClass = fcResult.ok === null ? 'busy' : (fcResult.ok ? 'ok' : 'ng');
      fcHtml = '<div class="rss-fc ' + fcClass + '">出荷予測 [' + esc(fcResult.at) + '] ' + esc(fcResult.msg) + '</div>';
    }

    panel.innerHTML =
      '<div class="rss-header"><span>' + esc(getCurrentSiteCode()) + ' → 進捗管理シート</span>' +
      '<span class="rss-hbtns"><button class="rss-minbtn" title="最小化">－</button><button class="rss-close">&times;</button></span></div>' +
      '<div class="rss-row">' +
        '<button class="rss-btn primary" id="rss-send"' + ((sending || preparing) ? ' disabled' : '') + '>今すぐ送信（' + esc(manualLabel) + '）</button>' +
        '<button class="rss-btn" id="rss-preview">送信内容を確認</button>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto"><input type="checkbox" id="rss-auto"' + (autoSend ? ' checked' : '') + '>自動送信（' + esc(scheduleText) + (RELOAD_BEFORE_SEND ? '・送信前リロード' : '') + '）</label>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto">送信間隔 <select id="rss-mode"' + ((sending || preparing) ? ' disabled' : '') + ' style="font-size:11px;">' +
          Object.keys(SEND_MODES).map((k) =>
            '<option value="' + esc(k) + '"' + (k === sendMode ? ' selected' : '') + '>' + esc(SEND_MODES[k].name) + '</option>'
          ).join('') +
        '</select></label>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto"><input type="checkbox" id="rss-wake"' + (keepAwake ? ' checked' : '') + '>画面スリープ防止</label>' +
        '<span class="rss-wake' + (keepAwake && wakeState === 'on' ? ' on' : (keepAwake && (wakeState === 'error' || wakeState === 'unsupported') ? ' ng' : '')) + '">' +
          esc(wakeStatusText()) + '</span>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto"><input type="checkbox" id="rss-fix"' + (fixOptions ? ' checked' : '') + '>表示オプションを固定（' + esc(FIX_OPTIONS.map((f) => f.pick).join(' / ')) + '）</label>' +
        (fixOptions && fixState ? '<span class="rss-wake' + (/^そろって/.test(fixState) ? ' on' : (/見つかりません|そろいません/.test(fixState) ? ' ng' : '')) + '">' + esc(fixState) + '</span>' : '') +
      '</div>' +
      '<div class="rss-row">' +
        '<span class="rss-note" style="padding:0;">このPC: <b>' + esc(getPcName()) + '</b>（ID ' + esc(getPcId()) + '）</span>' +
        '<button class="rss-btn" id="rss-pcname" style="padding:1px 8px;">変更</button>' +
      '</div>' +
      '<div class="rss-row">' +
        '<span class="rss-note" style="padding:0;">次回: ' + esc(autoSend ? nextScheduledLabel(now) : '停止中') +
        '　/　送信済み: ' + esc(lastSlot >= 0 ? minToHM(lastSlot) : 'なし') + '</span>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto"><input type="checkbox" id="rss-cpt"' + (cptOn ? ' checked' : '') + '>進捗モニター連携（CPT 別）</label>' +
        '<button class="rss-btn" id="rss-cpt-cfg" style="padding:1px 8px;">設定</button>' +
        '<span class="rss-wake' + (cptResult ? (cptResult.ok ? ' on' : ' ng') : '') + '">' +
          esc(!cptCfg().key ? '未設定（「設定」で鍵を入れる）' : cptResult ? '[' + cptResult.at + '] ' + cptResult.msg : '待機中') + '</span>' +
      '</div>' +
      '<div class="rss-row">' +
        '<label class="rss-auto"><input type="checkbox" id="rss-ro"' + (roOn ? ' checked' : '') + '>階層別オーダー（CPT数30秒・明細2分ごと）</label>' +
        '<span class="rss-wake' + (roResult ? (roResult.ok ? ' on' : ' ng') : '') + '">' + esc(roResult ? '[' + roResult.at + '] ' + roResult.msg : '待機中') + '</span>' +
      '</div>' +
      statusHtml +
      fcHtml +
      '<div id="rss-preview-area"></div>';

    document.body.appendChild(panel);

    panel.querySelector('.rss-close').addEventListener('click', () => {
      panelHidden = true;
      try { GM_setValue('rss_panel_hidden', true); } catch (e) { /* noop */ }
      renderPanel();
    });

    panel.querySelector('.rss-minbtn').addEventListener('click', () => {
      panelMin = true;
      try { GM_setValue('rss_panel_min', true); } catch (e) { /* noop */ }
      renderPanel();
    });

    panel.querySelector('#rss-send').addEventListener('click', () => {
      if (preparing) return;
      sendNow(labelForNow(new Date()), false);
    });

    panel.querySelector('#rss-pcname').addEventListener('click', () => {
      const v = window.prompt('このPCの名前（送信ログに残ります。例: 事務所PC）', getPcName());
      if (v === null) return;
      setPcName(v);
      renderPanel();
    });

    panel.querySelector('#rss-preview').addEventListener('click', () => {
      const area = panel.querySelector('#rss-preview-area');
      if (area.innerHTML) {
        area.innerHTML = '';
        return;
      }
      area.innerHTML = buildPreviewHtml();
      const copyBtn = area.querySelector('#rss-copy');
      if (copyBtn) copyBtn.addEventListener('click', copyPreviewText);
    });

    panel.querySelector('#rss-auto').addEventListener('change', (ev) => {
      autoSend = ev.target.checked;
      setAutoSendPref(autoSend);
      renderPanel();
      if (autoSend) tickAutoSend();
    });

    panel.querySelector('#rss-mode').addEventListener('change', (ev) => {
      const v = ev.target.value;
      if (!SEND_MODES[v]) return;
      sendMode = v;
      setSendModePref(sendMode);
      if (DEBUG) console.log('[RSS] 送信間隔を変更: %s', SEND_MODES[v].name);
      renderPanel();
      if (autoSend) tickAutoSend();
    });

    panel.querySelector('#rss-fix').addEventListener('change', (ev) => {
      fixOptions = ev.target.checked;
      setFixOptionsPref(fixOptions);
      sessionStorage.removeItem('rss_fix_clicks');
      if (fixOptions) startFixOptions(); else { fixState = ''; renderPanel(); }
    });

    panel.querySelector('#rss-cpt').addEventListener('change', (ev) => {
      cptOn = ev.target.checked;
      try { GM_setValue('rss_cpt_on', cptOn); } catch (e) { /* noop */ }
      renderPanel();
      if (cptOn) cptTick(true);
    });
    panel.querySelector('#rss-cpt-cfg').addEventListener('click', cptSettings);
    panel.querySelector('#rss-ro').addEventListener('change', (ev) => {
      roOn = ev.target.checked;
      try { GM_setValue('rss_ro_on', roOn); } catch (e) { /* noop */ }
      renderPanel();
      if (roOn) roTick(true);
    });

    panel.querySelector('#rss-wake').addEventListener('change', (ev) => {
      keepAwake = ev.target.checked;
      setKeepAwakePref(keepAwake);
      if (keepAwake) acquireWakeLock();
      else releaseWakeLock();
      renderPanel();
    });
  }

  /* ============ 進捗モニター（間接打刻管理）への CPT 送信 ============ */
  // 表の見出しの「11月 27 / 15:00」のような列を CPT とし、行「合計」「PickingNotYetPicked」「PickingPicked」の数を読む。
  // 見出しに日付があるのは日が変わる列だけなので、日付は左から引き継ぐ。

  let cptOn = true;
  let cptResult = null;   // { ok, msg, at }
  let cptLast = { sig: '', at: 0 };

  function cptCfg() {
    try { const c = JSON.parse(GM_getValue('rss_cpt_cfg', '') || 'null'); if (c && c.url) return c; } catch (e) { /* noop */ }
    return { url: CPT_URL_DEFAULT, key: '' };
  }
  function cptReady() { const c = cptCfg(); return cptOn && !!c.url && !!c.key; }
  function cptSettings() {
    const c = cptCfg();
    const url = window.prompt('進捗モニター（間接打刻管理）のURL', c.url || CPT_URL_DEFAULT);
    if (url === null) return;
    const key = window.prompt('連携用の鍵（作業変化モニター・TOT Alert と同じ鍵）', c.key || '');
    if (key === null) return;
    try { GM_setValue('rss_cpt_cfg', JSON.stringify({ url: url.trim().replace(/\/+$/, ''), key: key.trim() })); } catch (e) { /* noop */ }
    cptLast = { sig: '', at: 0 };
    renderPanel();
    cptTick(true);
  }

  // セルの文字（<br> は改行）
  function cellLines(td) {
    const c = td.cloneNode(true);
    c.querySelectorAll('br').forEach((br) => br.parentNode.replaceChild(document.createTextNode('\n'), br));
    return (c.textContent || '').replace(/ /g, ' ').split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }
  // 行の各セルが何列目か（colspan を考える）
  function rowCols(tr) {
    const out = [];
    let col = 0;
    Array.from(tr.cells).forEach((td) => { out.push({ td: td, col: col }); col += Math.max(1, td.colSpan || 1); });
    return out;
  }
  const rowName = (tr) => (tr.cells[0] ? String(tr.cells[0].textContent || '') : '').replace(/[\s −\-+−]/g, '');
  const cellNum = (td) => { const n = Number(String((td && td.textContent) || '').replace(/[,\s ]/g, '')); return isFinite(n) ? n : 0; };

  // 戻り値: { cpts: [{ t, label, tot, np, pp }], error }
  function readCpts() {
    const table = findSummaryTable();
    if (!table) return { cpts: [], error: 'ExSD集計表が見つかりません' };
    const trs = Array.from(table.rows);
    // 見出し行：時刻（HH:MM）がある最初の行（49：± 7 days の表にも合わせる）
    const head = headRowOf(trs);
    if (!head) return { cpts: [], error: '見出し行（CPT の時刻）が見つかりません' };
    const find = (name) => trs.filter((tr) => tr !== head && rowName(tr) === name).pop();
    const rTot = find('合計'), rNp = find('PickingNotYetPicked'), rPp = find('PickingPicked'),
      rNn = find('PickingNotYetPickedNonPickable'), rSc = find('Scanned'), rPs = find('ProblemSolving'),
      rPc = trs.filter((tr) => tr !== head && /^PredictedCharge/.test(rowName(tr) || '')).pop();   // 出荷予測の数（合計からは引く）
    if (!rTot || !rNp) return { cpts: [], error: '「合計」または「PickingNotYetPicked」の行が見つかりません' };
    const at = (tr) => { const m = {}; if (tr) rowCols(tr).forEach((x) => { m[x.col] = x.td; }); return m; };
    const mTot = at(rTot), mNp = at(rNp), mPp = at(rPp), mNn = at(rNn), mSc = at(rSc), mPs = at(rPs), mPc = at(rPc);
    const cpts = [], bk = isBucketed(head), [ws, we] = rangeWin();
    headCols(head).forEach((x) => {
      if (x.t == null) return;
      if (!bk && (x.t < ws || x.t >= we)) return;   // 49：± 7 days の表は前の Range と同じ範囲（今日〜4日後）だけ
      cpts.push({ t: x.t, label: x.mo + '/' + x.d + ' ' + x.hh + ':' + x.mi, tot: Math.max(0, (cellNum(mTot[x.col]) || 0) - (cellNum(mPc[x.col]) || 0)), np: cellNum(mNp[x.col]), pp: cellNum(mPp[x.col]) });
    });
    if (!cpts.length) return { cpts: [], error: 'CPT の列が見つかりません' };
    return { cpts: cpts, error: '' };
  }

  function postCpt(cpts) {
    const c = cptCfg();
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST', url: c.url + '/api/cpt/sync',
        headers: { 'Content-Type': 'application/json', 'x-token': c.key },
        data: JSON.stringify({ warehouse: getCurrentSiteCode(), pc: getPcName(), cpts: cpts.map((x) => ({ t: x.t, tot: x.tot, np: x.np, pp: x.pp })) }),
        timeout: 30 * 1000,
        onload: (res) => { let j = {}; try { j = JSON.parse(res.responseText); } catch (e) { /* noop */ } resolve({ status: res.status, json: j }); },
        onerror: () => reject(new Error('通信に失敗しました')),
        ontimeout: () => reject(new Error('タイムアウトしました')),
      });
    });
  }

  let cptBusy = false;
  async function cptTick(force) {
    if (!cptReady() || cptBusy || sending || preparing) return;
    // 表示オプションが決めたものと違う表は数字が変わるので送らない
    const opt = readOptions();
    if (!opt.ok) { cptResult = { ok: false, msg: '表示オプションがそろっていないため送りません', at: nowHHMMSS() }; renderPanelSafe(); return; }
    const r = readCpts();
    if (r.error) { cptResult = { ok: false, msg: r.error, at: nowHHMMSS() }; renderPanelSafe(); return; }
    const sig = JSON.stringify(r.cpts);
    if (!force && sig === cptLast.sig && Date.now() - cptLast.at < CPT_RESEND_MS) return;
    cptBusy = true;
    try {
      const res = await postCpt(r.cpts);
      if (res.status === 200 && res.json.ok) {
        cptLast = { sig: sig, at: Date.now() };
        cptResult = { ok: true, msg: 'CPT ' + r.cpts.length + '本を送信', at: nowHHMMSS() };
      } else {
        cptResult = { ok: false, msg: '送信失敗（' + res.status + ' ' + (res.json.error || '') + '）', at: nowHHMMSS() };
      }
      if (DEBUG) console.log('[RSS] CPT 送信', res.status, r.cpts);
    } catch (e) {
      cptResult = { ok: false, msg: String(e.message || e), at: nowHHMMSS() };
    } finally {
      cptBusy = false;
      renderPanelSafe();
    }
  }


  // Rodeo の「Auto-refresh interval」を 1 min にそろえる（このタブで1回だけ押す。押すと画面が読み直されることがある）
  function fixAutoRefresh() {
    if (!AUTO_REFRESH_PICK) return;
    const want = normText(AUTO_REFRESH_PICK);
    const label = Array.from(document.querySelectorAll('body *')).find((e) => e.children.length < 3 && /auto-?refresh interval/i.test(e.textContent || '') && (e.textContent || '').length < 60);
    const scope = label ? (label.closest('div,td,span,form') || label.parentElement || document.body) : document.body;
    const cand = Array.from((scope.parentElement || scope).querySelectorAll('a,button,input[type=button],input[type=radio],label,span'))
      .filter((e) => normText(e.value || e.textContent) === want);
    const btn = cand[0];
    if (!btn) { if (DEBUG) console.log('[RSS] Auto-refresh の「%s」が見つかりません', AUTO_REFRESH_PICK); return; }
    const active = btn.checked || /active|selected|current|on\b/i.test(btn.className || '') || btn.getAttribute('aria-pressed') === 'true' || getComputedStyle(btn).fontWeight >= 700 && /background/.test(btn.getAttribute('style') || '');
    if (active || sessionStorage.getItem('rss_ar_clicked')) return;
    sessionStorage.setItem('rss_ar_clicked', '1');
    if (DEBUG) console.log('[RSS] Auto-refresh を %s にします', AUTO_REFRESH_PICK);
    btn.click();
  }
  // 表が古いとき（Report loaded N minutes ago が CPT_STALE_MIN 分を超えた）
  function reportAgeMin() {
    const m = (document.body.textContent || '').match(/Report loaded\s+(\d+|a|an|one)\s+(minute|hour)/i);
    if (!m) return null;
    const n = /^\d+$/.test(m[1]) ? +m[1] : 1;
    return /hour/i.test(m[2]) ? n * 60 : n;
  }

  // 15分ごとに画面を読み直して、Rodeo の最新の数を取り込む
  //   ・シートの自動送信（送信前リロード）の直前・最中は読み直さない
  //   ・同じ枠で2回読み直さない（このタブで覚えておく）
  function cptReloadTick() {
    if (!cptReady() || sending || preparing || cptBusy) return;
    const now = new Date(), m = now.getMinutes();
    // 自動更新が効かず表が古いときは、15分を待たずに読み直す（5分に1回まで）
    const age = reportAgeMin();
    if (age != null && age > CPT_STALE_MIN && Date.now() - performance.timeOrigin > 5 * 60 * 1000) {
      const near = autoSend && sendMinutes().some((x) => { const d = ((x - m) + 60) % 60; return d <= 6; });
      const mk = getReloadMarker();
      if (!near && !(mk && !mk.attempted)) {
        if (DEBUG) console.log('[RSS] 表が %d 分前のままなので読み直します', age);
        setTimeout(() => location.reload(), 500);
        return;
      }
    }
    const slot = CPT_RELOAD_MINUTES.find((x) => m >= x && m < x + CPT_RELOAD_GRACE_MIN);
    if (slot == null) return;
    const key = now.getHours() + ':' + slot;
    if (sessionStorage.getItem('rss_cpt_reload') === key) return;
    // このページを読み込んでから10分たっていなければ、もう新しいので読み直さない
    if (Date.now() - performance.timeOrigin < 10 * 60 * 1000) { sessionStorage.setItem('rss_cpt_reload', key); return; }
    // シートの自動送信の予定が近い（6分以内）ときは、そちらの読み直しに任せる
    if (autoSend) {
      const near = sendMinutes().some((x) => { const d = ((x - m) + 60) % 60; return d <= 6; });
      if (near) return;
      const mk = getReloadMarker();
      if (mk && !mk.attempted) return;
    }
    sessionStorage.setItem('rss_cpt_reload', key);
    if (DEBUG) console.log('[RSS] CPT の最新値を取り込むため読み直します');
    setTimeout(() => location.reload(), 500);
  }

  function startCpt() {
    try { cptOn = GM_getValue('rss_cpt_on', true); } catch (e) { cptOn = true; }
    // 表が落ち着いてから最初の送信
    setTimeout(async () => { const t = await waitForStableTable(TABLE_WAIT_MS); if (t) cptTick(true); }, 2500);
    setInterval(() => { cptTick(false); cptReloadTick(); }, CPT_CHECK_MS);
    setTimeout(fixAutoRefresh, 6000);
  }

  /* ============ 階層別オーダー（配置ダッシュボード）への Rodeo 残り数の送信（sheetsync-15） ============
     PickingNotYetPicked の数字のリンク先（商品リスト）を CPT ごとに読み、スキャン可能なID（ビン）から
     フロア・Pick Area を決めて、C4 と同じ形（Process Path × Pick Area × CPT）で配置ダッシュボードの Firebase へ送る。
       rodeoOrder … 階層別オーダー画面が使う表（C4 の orderData と同じ形）
       rodeoBins  … 直近（過ぎたCPT＋この先12時間）のビンごとの残り（付与先画面の未付与のビン一覧用）
     ・近いCPT（この先30時間まで＋過ぎたもの）は2分ごと、それより先は10分ごとに読む
     ・Pick Area の「_air」などはビンから分からないので、Picking Console 送信が記録した通路→エリアの対応（aisleArea）を使う
     ・送るのは担当の1台だけ（rodeoOrderLease）。シートの自動送信（送信前リロード）の最中は休む
     sheetsync-16：
     ・残り（rodeoOrder の表）は NonPickable を除いた「未ピック」だけにする（NonPick は別に数える）
     ・CPTごとの流れ（未ピック・NonPick・Scan待ち・Scan不可・ProblemSolving・完了）を表から読んで flow に入れる
     ・Scan待ち（PickingPickedInProgress）の商品リストを読み、トート名（tsX4F…）からフロアごとの数とトート一覧（Dwell つき）を出す
     ・Scan不可（Scanned）と ProblemSolving は、商品リストの中身（発送ID・FN SKU・ビン／IDのリンクつき）を rodeoIssues に送る
     sheetsync-17：
     ・CPTごとの数（表の数だけ：未ピック・NonPick・Scan待ち・Scan不可・PS・完了）を30秒ごとに rodeoFlow へ送る
       （ExSD の表を取り直して読む。商品リストは読まないので軽い。フロア別の明細は今までどおり2分ごと）
     sheetsync-18：
     ・Scan待ちを PickingPicked 全体（InProgress＋InTransit＋AtDestination）で数える（pk）。トート一覧も PickingPicked 全体から
     ・ManifestPendingVerification も完了側に数える（mpv）
     sheetsync-19（進捗モニターの CPT別 残数）：
     ・Pick 残＝PickingNotYetPicked − NonPickable（キャンセルなどでピックできない分を除く）
     ・Pack 残に Scanned（Scan不可）・ProblemSolving も含める（pp＝PickingPicked＋Scanned＋ProblemSolving）
     ・総数も NonPickable を除く
     sheetsync-20：シンプルな数え方に戻す
     ・オーダー＝PickingNotYetPicked（NonPickable を含む、Rodeo と同じ数）、Pick済み＝PickingPicked、Pack済み＝ManifestPending
     ・進捗モニター：Pick 残＝PickingNotYetPicked、Pack 残＝PickingNotYetPicked＋PickingPicked（19 の変更を元に戻す）
     ・フロア別の明細（rodeoOrder）も NonPickable を含める
     sheetsync-21：
     ・rodeoBins（この先12時間のビン）に商品リストの中身（発送ID・FN SKU・発送予定日・Pick Priority・Work Pool・Dwell とリンク）を足す
       （付与先画面の「未付与の商品」用。リンクは Rodeo と同じ先）
     sheetsync-22：
     ・商品の中身は常には送らない（21 の rodeoBins への追加をやめる）
     ・ダッシュボードで「未付与」を押したときだけ、rodeoReq/<PC> に依頼が入る → 担当PCがその CPT の商品リストを読み、
       依頼のビンの商品だけを rodeoRes/<PC> に返す（3秒ごとに依頼を確認）
     sheetsync-23：
     ・2F〜6F 以外のロケ（P-9 など）や P- 以外のロケにある残りを rodeoOrder.others に送る（CPT・ロケ・数量・Process Path）
       ダッシュボードの CPT の帯にカーソルを合わせると「フロア外」として出る
     sheetsync-24（Firebase の読み込み量を減らす）：
     ・Pack待ちのトート一覧を rodeoOrder から外し、rodeoTotes に分けて送る（ダッシュボードは Pack待ち画面を開いたときだけ読む）
     ・rodeoTotes・rodeoBins は中身が変わったときだけ送る
     sheetsync-25（Pick・Pack した人を FC リサーチで調べる。押したときだけ）：
     ・依頼 kind:'fcr' → FC リサーチの在庫履歴（/HFO1/results/inventory-history）をトート・パッケージごとに読み、
       日時・人・旧ビン・新ビン・FNSKU・数量・ツールを返す（1回の依頼で10件まで）
     ・依頼 kind:'mp' → その CPT の ManifestPending（Pack済み）の商品リストを返す（パッケージ番号つき）
     sheetsync-26：
     ・Pack待ちのトート（rodeoTotes）に Work Pool の区分を足す（I＝InProgress・T＝InTransit・D＝AtDestination）
     sheetsync-27：
     ・FC リサーチの依頼を速く：1回20件まで、5件ずつ同時に読む（前は10件を1件ずつ）。依頼の確認を3秒→1.5秒ごとに
     sheetsync-28：
     ・JAN（数字8・12・13桁）の逆引き：在庫履歴で読めなければ、FC リサーチの商品情報（/results/product）から
       ASIN・FN SKU を拾い、その在庫履歴を返す。返事の res に「JAN → 見つけた ASIN・FN SKU」を入れる
     sheetsync-29（Firebase の通信量を減らす）：
     ・FC リサーチの在庫履歴は直近26時間・使う項目（日時・FNSKU・数量・人・旧ビン・新ビン）だけ返す（前は最大300行・全項目）
     ・依頼（rodeoReq/<PC>）は受け取ったらすぐ消す。古い依頼も消す（1.5秒ごとの確認がほぼ空になる）
     sheetsync-30：
     ・古い版の配置ダッシュボード（依頼に版の印 v:2 がない）からの依頼には答えない。依頼を消し、
       「読み込み直してください」の短い返事だけ返す（大きい返事を送らない）
     sheetsync-42（マスタPCの Firefox のメモリ対策）：
     ・Firebase の読み書きを Tampermonkey 経由（GM_xmlhttpRequest）から fetch に切り替える（担当の取り合いだけは今まで通り）。
       Tampermonkey 経由は中身が拡張機能を通り、Firefox では拡張機能のメモリがたまり続けていた。読み書きの量は変わらない
     ・データ収集の接続状況の表示は、中身が変わったときだけ書き換える（1秒ごとの作り直しをやめる）
     sheetsync-31：
     ・Firebase への書き込み（PUT・PATCH）に print=silent を付け、書いた中身が返事として戻ってくるのをやめる（ダウンロード量を減らす） */
  const RO_NEAR_MS = 2 * 60000, RO_FAR_MS = 10 * 60000, RO_NEAR_H = 30, RO_BINS_H = 12, RO_NAMED = 7;
  const FB_API_KEY = "AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM";
  const FB_DB = "https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app";
  let roOn = true, roResult = null, roBusy = false, roFar = {}, roFarAt = 0;
  // 48：送信が途中で止まったままにならないように。Rodeo のページの読み込みは60秒で打ち切り、
  //     1回の送信が5分たっても終わらないときは「送信中」の印を外して次の回から送り直す
  const RO_FETCH_MS = 60 * 1000, RO_STUCK_MS = 5 * 60 * 1000;
  let roBusyAt = 0, roGen = 0;
  async function roFetchText(url) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const tm = setTimeout(() => { if (ac) ac.abort(); }, RO_FETCH_MS);
    try {
      const r = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ac ? ac.signal : undefined });
      return { ok: r.ok, status: r.status, text: r.ok ? await r.text() : '' };
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('Rodeo の読み込みが60秒で終わらないため中止（次の回にやり直し）');
      throw e;
    } finally { clearTimeout(tm); }
  }

  // ---- 差分送信（34）：前回送った中身を覚えておき、変わったところだけ PATCH する（見ている画面には変わった分だけが届く）----
  //   fields：上の階の項目（at は毎回送る＝生きている印）。maps に挙げた項目は「キー → 行」の形で、行ごとに比べる（消えた行は null）
  //   はじめての送信・担当が戻ったとき・1時間ごとは全部を置き換えてずれを直す
  const roSent = {};
  // 40：前回送った中身を、ページを読み直しても覚えておく（このタブの sessionStorage）。
  //   これまではページを読み直すたびに忘れ、毎回 全部を送り直していた（見ている全画面に毎回 全部が届いていた）
  const RO_SS = 'rss_roSent_v2';   // 41：送る形を変えたので記録を取り直す
  let roLoaded = false;
  function roLoad() {
    if (roLoaded) return; roLoaded = true;
    try {
      const x = JSON.parse(sessionStorage.getItem(RO_SS) || 'null');
      if (!x || x.pc !== getPcId() || Date.now() - x.at > 10 * 60000) return;   // 10分以上前・別のPCの記録は使わない
      Object.assign(roSent, x.sent || {});
      if (x.bins) { roBinsMap = x.bins; roBinsFullAt = x.binsAt || 0; }
    } catch (e) { /* noop */ }
  }
  function roSave() {
    try { sessionStorage.setItem(RO_SS, JSON.stringify({ pc: getPcId(), at: Date.now(), sent: roSent, bins: roBinsMap, binsAt: roBinsFullAt })); }
    catch (e) { try { sessionStorage.setItem(RO_SS, JSON.stringify({ pc: getPcId(), at: Date.now(), sent: roSent })); } catch (e2) { /* noop */ } }
  }
  function roForget() { try { sessionStorage.removeItem(RO_SS); } catch (e) { /* noop */ } }
  const roKey = (s) => String(s).replace(/[.#$\[\]\/\s]/g, '_').slice(0, 300);
  async function fbDelta(node, tok, fields, maps) {
    const now = Date.now(), st = roSent[node], flat = {};
    Object.keys(fields).forEach((k) => {
      if ((maps || []).includes(k) && fields[k] && typeof fields[k] === 'object') Object.keys(fields[k]).forEach((kk) => { flat[k + '/' + kk] = fields[k][kk]; });
      else flat[k] = fields[k];
    });
    if (!st || now - st.full > 60 * 60000) {
      // 41：キーに / を含む行（floors の 2F/rows/0 など）は入れ子に組み直して置き換える
      const nest = {};
      Object.keys(flat).forEach((k) => { const ps = k.split('/'); let o = nest; ps.slice(0, -1).forEach((p) => { o = o[p] = (o[p] && typeof o[p] === 'object') ? o[p] : {}; }); o[ps[ps.length - 1]] = flat[k]; });
      await fbReq('PUT', fbUrl(node, tok), nest);
      roSent[node] = { full: now, f: Object.fromEntries(Object.keys(flat).map((k) => [k, JSON.stringify(flat[k])])) };
      return;
    }
    const up = {};
    Object.keys(flat).forEach((k) => { const j = JSON.stringify(flat[k]); if (k === 'at' || j !== st.f[k]) { up[k] = flat[k]; st.f[k] = j; } });
    Object.keys(st.f).forEach((k) => { if (!(k in flat)) { up[k] = null; delete st.f[k]; } });
    await fbReq('PATCH', fbUrl(node, tok), up);
  }
  // 行の配列 → キーつきの表（同じキーは個数 q（qi 番目）を足す）
  function keyed(rows, keyOf, qi) { const m = {}; rows.forEach((x) => { const k = roKey(keyOf(x)); if (m[k] && qi != null) { if (Array.isArray(m[k])) m[k][qi] = (Number(m[k][qi]) || 0) + (Number(x[qi]) || 0); } else if (!m[k]) m[k] = Array.isArray(x) ? x.slice() : Object.assign({}, x); else m[k + '_' + Object.keys(m).length] = x; }); return m; }
  function fbReq(method, url, body, headers) {
    // 書き込みは返事の中身を受け取らない（print=silent：ダウンロード量を減らす）
    // （if-match を付ける条件付き書き込みとは一緒に使えないので除く）
    if ((method === 'PUT' || method === 'PATCH') && /firebasedatabase\.app/.test(url) && !/print=silent/.test(url) && !Object.keys(headers || {}).some((k) => /^if-match$/i.test(k))) url += (url.includes('?') ? '&' : '?') + 'print=silent';
    const viaGM = () => new Promise((ok, ng) => GM_xmlhttpRequest({
      method, url, data: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), timeout: 30000,
      onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (e) { /* noop */ }
        const etag = ((r.responseHeaders || '').match(/^etag:\s*(.+)$/im) || [])[1];
        const res = { status: r.status, json: j, etag: etag ? etag.trim() : '' };
        (r.status >= 200 && r.status < 300) ? ok(res) : ng(Object.assign(new Error(r.status + ' ' + String(r.responseText || '').slice(0, 160)), res)); },
      onerror: () => ng(new Error('通信エラー')), ontimeout: () => ng(new Error('タイムアウト')),
    }));
    // 42：Firebase の読み書きは fetch で（拡張機能のメモリをためない）
    if (fbCanDirect(url, headers)) return fbViaDirect(method, url, body, Object.assign({ 'Content-Type': 'application/json' }, headers || {}), viaGM);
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
  async function fbToken() {
    const t = GM_getValue('rss_fbTok', null);
    if (t && t.idToken && t.exp > Date.now() + 60000) return t.idToken;
    let r = null;
    if (t && t.refreshToken) {
      try { const x = await fbReq('POST', 'https://securetoken.googleapis.com/v1/token?key=' + FB_API_KEY, 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(t.refreshToken), { 'Content-Type': 'application/x-www-form-urlencoded' });
        r = { idToken: x.json.id_token, refreshToken: x.json.refresh_token, expiresIn: x.json.expires_in }; } catch (e) { r = null; }
    }
    if (!r) { const x = await fbReq('POST', 'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + FB_API_KEY, { returnSecureToken: true }); r = x.json; }
    GM_setValue('rss_fbTok', { idToken: r.idToken, refreshToken: r.refreshToken, exp: Date.now() + (Number(r.expiresIn) || 3600) * 1000 });
    return r.idToken;
  }
  const fbUrl = (path, tok) => FB_DB + '/' + path + '.json?auth=' + encodeURIComponent(tok);
  async function roLease(tok) {
    const me = getPcId(), cur = await fbReq('GET', fbUrl('rodeoOrderLease', tok), null, { 'X-Firebase-ETag': 'true' });
    const L = cur.json, now = Date.now();
    if (L && L.id && L.id !== me && Number(L.until) > now) return L.name || '別のPC';
    try { await fbReq('PUT', fbUrl('rodeoOrderLease', tok), { id: me, name: getPcName(), until: now + 6 * 60000, at: now }, { 'if-match': cur.etag || 'null_etag' }); }
    catch (e) { if (e.status === 412) return '別のPC'; throw e; }
    return null;
  }

  // 見出しの列と、PickingNotYetPicked のリンク
  function roColumns(root) {
    const table = findSummaryTable(root); if (!table) return null;
    const trs = Array.from(table.rows);
    const head = headRowOf(trs);
    const rNp = trs.filter((tr) => tr !== head && rowName(tr) === 'PickingNotYetPicked').pop();
    if (!head || !rNp) return null;
    const m = {}; rowCols(rNp).forEach((x) => { m[x.col] = x.td; });
    // rtp … PredictedCharge（現場では ReadyToPick と呼ぶ。まだ Pick の指示になっていない予測の数）
    const RN = { nonpick: 'PickingNotYetPickedNonPickable', pip: 'PickingPickedInProgress', pk: 'PickingPicked', sc: 'Scanned', ps: 'ProblemSolving', mp: 'ManifestPending', mpv: 'ManifestPendingVerification', rtp: 'PredictedCharge', rdy: 'ReadyToPick' };   // rdy … ReadyToPick の行（12/11〜）
    const R = {}; Object.keys(RN).forEach((k) => { const tr = trs.filter((x) => x !== head && ((k === 'rtp' || k === 'rdy') ? (rowName(x) || '').indexOf(RN[k]) === 0 : rowName(x) === RN[k])).pop(); R[k] = {}; if (tr) rowCols(tr).forEach((x) => { R[k][x.col] = x.td; }); });
    const extra = (col) => { const o = {}; Object.keys(RN).forEach((k) => { const td = R[k][col]; o[k] = cellNum(td); const a = td && td.querySelector('a'); o[k + 'Url'] = a ? a.href : ''; }); return o; };
    const out = [], bk = isBucketed(head), we = rangeWin()[1];
    headCols(head).forEach((x) => {
      const a = m[x.col] && m[x.col].querySelector('a');
      if (x.earlier) { out.push(Object.assign({ t: 0, earlier: true, url: a ? a.href : '', n: cellNum(m[x.col]) }, extra(x.col))); return; }
      if (x.t == null) return;
      if (!bk && x.t >= we) return;   // 49：± 7 days の表は、前の Later に当たる先の CPT（4日後〜）を読まない。過ぎた CPT は日時のまま残す
      out.push(Object.assign({ t: x.t, url: a ? a.href : '', n: cellNum(m[x.col]) }, extra(x.col)));
    });
    return out;
  }
  // 商品リストを読む（全項目・リンクつき）
  async function roFull(url) {
    if (!url) return [];
    const u = new URL(url, location.origin); u.searchParams.set('MaxResults', '5000');
    const r = await roFetchText(u.toString());
    if (!r.ok) throw new Error('商品リスト ' + r.status);
    const doc = new DOMParser().parseFromString(r.text, 'text/html');
    const table = doc.querySelector('table.result-table.shipment-list') || Array.from(doc.querySelectorAll('table')).find((t) => /Work Pool/.test(t.textContent || ''));
    if (!table) return [];
    const hs = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.replace(/\s+/g, ' ').trim());
    const ix = (re) => hs.findIndex((h) => re.test(h));
    const I = { sid: ix(/発送ID|Shipment ID/i), fn: ix(/FN ?SKU/i), ex: ix(/発送予定日|Expected Ship|ExSD/i), id: ix(/スキャン可能なID|Scannable ID/i), pp: ix(/Process Path/i), pri: ix(/Pick Priority|優先/i), q: ix(/^数量$|^Quantity$/i), wp: ix(/Work Pool/i), dw: ix(/Dwell/i) };
    const txt = (td) => { if (!td) return ''; const k = td.cloneNode(true); k.querySelectorAll('.filter-link').forEach((e) => e.remove()); return k.textContent.replace(/\s+/g, ' ').trim(); };
    const lnk = (td) => { const a = td && td.querySelector('a:not(.filter-link)[href]'); return a ? new URL(a.getAttribute('href'), u).toString() : ''; };
    const out = [];
    table.querySelectorAll('tbody tr').forEach((tr) => {
      const c = tr.querySelectorAll('td'); if (c.length < 3) return;
      const g = (k) => (I[k] >= 0 ? c[I[k]] : null);
      out.push({ sid: txt(g('sid')).replace(/^CHECK\s*/i, ''), sidHref: lnk(g('sid')), fn: txt(g('fn')), fnHref: lnk(g('fn')), ex: txt(g('ex')),
        id: txt(g('id')), idHref: lnk(g('id')), pp: txt(g('pp')) || '(未設定)', pri: txt(g('pri')), q: Number(txt(g('q'))) || 1, wp: txt(g('wp')), dw: txt(g('dw')) });
    });
    return out;
  }
  // 商品リストを読む → [{bin, q, pp, cls}]　cls: 0=通常 1=Prioritized 2=NonPickable
  async function roItems(url) {
    if (!url) return [];
    const u = new URL(url, location.origin); u.searchParams.set('MaxResults', '5000');
    const r = await roFetchText(u.toString());
    if (!r.ok) throw new Error('商品リスト ' + r.status);
    const doc = new DOMParser().parseFromString(r.text, 'text/html');
    const table = doc.querySelector('table.result-table.shipment-list') || Array.from(doc.querySelectorAll('table')).find((t) => /Work Pool/.test(t.textContent || ''));
    if (!table) return [];
    const hs = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.replace(/\s+/g, ' ').trim());
    const ix = (re, def) => { const i = hs.findIndex((h) => re.test(h)); return i < 0 ? def : i; };
    const iB = ix(/スキャン可能なID|Scannable ID/i, 3), iP = ix(/Process Path/i, 7), iQ = ix(/^数量$|^Quantity$/i, -1), iW = ix(/Work Pool/i, -1);
    const iS = ix(/発送ID|Shipment ID/i, -1), iF = ix(/FN ?SKU/i, -1), iE = ix(/発送予定日|Expected Ship|ExSD/i, -1), iR = ix(/Pick Priority|優先/i, -1), iD = ix(/Dwell/i, -1);
    // リンク：Rodeo 内はパスだけ（容量を減らす）、ほかのサイトはそのまま
    const lnk = (td) => { const a = td && td.querySelector('a:not(.filter-link)[href]'); if (!a) return ''; const x = new URL(a.getAttribute('href'), u); return x.origin === location.origin ? x.pathname + x.search : x.toString(); };
    const out = [];
    table.querySelectorAll('tbody tr').forEach((tr) => {
      const c = tr.querySelectorAll('td'); if (c.length <= iB) return;
      const clean = (td) => { if (!td) return ''; const k = td.cloneNode(true); k.querySelectorAll('.filter-link').forEach((e) => e.remove()); return k.textContent.replace(/\s+/g, ' ').trim(); };
      const bin = clean(c[iB]); if (!bin) return;
      const wp = iW >= 0 ? clean(c[iW]) : '';
      const g = (i) => (i >= 0 ? c[i] : null);
      out.push({ bin: bin.toUpperCase(), q: iQ >= 0 ? (Number(clean(c[iQ])) || 1) : 1, pp: clean(c[iP]) || '(未設定)',
        cls: /NonPickable|HardCapped/i.test(wp) ? 2 : /NotYetPickedPrioritized/i.test(wp) ? 1 : 0,
        d: [clean(g(iS)).replace(/^CHECK\s*/i, ''), lnk(g(iS)), clean(g(iF)), lnk(g(iF)), clean(g(iE)), lnk(c[iB]), clean(g(iR)), wp, clean(g(iD))] });
    });
    return out;
  }
  const roAisle = (bin) => (String(bin).match(/^(P-\d+-[A-Z]+\d+)/i) || [])[1] || '';
  function roArea(bin, amap) {
    const k = roAisle(bin).toUpperCase(); if (amap[k]) return amap[k];
    const m = String(bin).match(/^P-(\d+)-([A-Z])/i); return m ? ('p' + m[1] + '-' + m[2].toLowerCase()) : '';
  }
  const ymdhms = (t) => { const d = new Date(t); return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.getHours() + ':' + pad2(d.getMinutes()) + ':00'; };
  const ordName = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');

  async function roTick(force) {
    if (roBusy && Date.now() - roBusyAt > RO_STUCK_MS) { roBusy = false; roGen++; }   // 48：止まったままの送信は見切る
    if (!roOn || roBusy || sending || preparing) return;
    if (!readOptions().ok) { roResult = { ok: false, msg: '表示オプションがそろっていないため送りません', at: nowHHMMSS() }; renderPanelSafe(); return; }
    const cols = roColumns(); if (!cols || !cols.length) { roResult = { ok: false, msg: '表（PickingNotYetPicked）が見つかりません', at: nowHHMMSS() }; renderPanelSafe(); return; }
    roBusy = true; roBusyAt = Date.now(); const gen = ++roGen;
    try {
      const tok = await fbToken();
      roLoad();
      const holder = await roLease(tok);
      if (holder) { roBinsMap = null; Object.keys(roSent).forEach((k) => delete roSent[k]); roForget(); roResult = { ok: true, msg: '待機中（担当：' + holder + '）', at: nowHHMMSS() }; return; }   // 担当が戻ったら全部を送り直す
      const now = Date.now(), nearCut = now + RO_NEAR_H * 3600000, farDue = force || now - roFarAt > RO_FAR_MS;
      // 34：問い合わせの返事（rodeoRes）の掃除。担当になって最初に全部消し、その後は返して5分たっても残っているものを消す（画面が読む前に閉じられた分）
      if (!roResClean) { roResClean = true; fbReq('DELETE', fbUrl('rodeoRes', tok)).catch(() => {}); }
      Object.keys(roResAt).forEach((pc) => { if (now - roResAt[pc] > 5 * 60000) { delete roResAt[pc]; fbReq('DELETE', fbUrl('rodeoRes/' + pc, tok)).catch(() => {}); } });
      const items = {};   // 列の t → items
      for (const c of cols) {
        const near = c.earlier || c.t <= nearCut;
        if (!c.n) { items[c.t] = []; continue; }
        if (!near && !farDue && roFar[c.t]) { items[c.t] = roFar[c.t]; continue; }
        items[c.t] = await roItems(c.url);
        if (!near) roFar[c.t] = items[c.t];
      }
      if (farDue) roFarAt = now;
      // 37：通路→Pick Area の表（約20KB）は30分に1回だけ読む（2分ごとに読んでいた）
      let amap = roAmap || {};
      if (!roAmap || now - roAmapAt > 30 * 60000) { try { amap = (await fbReq('GET', fbUrl('aisleArea', tok))).json || {}; roAmap = amap; roAmapAt = now; } catch (e) { /* 前回の表を使う */ } }
      // 列：Passed（Earlier と過ぎたCPT）・この先の CPT（RO_NAMED 本）・Future（それより先）
      const up = cols.filter((c) => !c.earlier && c.t >= now).sort((a, b) => a.t - b.t);
      const head = ['Process Path', 'Pick Area', 'Passed CPT'].concat(up.slice(0, RO_NAMED).map((c, i) => ordName(i + 1) + ' CPT\n' + ymdhms(c.t)), ['Future CPT']);
      const colOf = (c) => c.earlier || c.t < now ? 2 : up.indexOf(c) < RO_NAMED ? 3 + up.indexOf(c) : 3 + RO_NAMED;
      const rows = {}, bins = [], others = [], npz = {}, pas = {}, FL = ['2F', '3F', '4F', '5F', '6F'];
      cols.forEach((c) => (items[c.t] || []).forEach((it) => {
        const m = it.bin.match(/^P-(\d+)-/), f = m ? m[1] + 'F' : '';
        // 46：過ぎた CPT（Passed にまとめる分）を、CPT の時刻・フロア（2F〜6F 以外は空）・Process Path・Air ごとに数える（画面で「いつの Passed か」を出す）
        if (c.earlier || c.t < now) { const k = [c.earlier ? 0 : c.t, FL.includes(f) ? f : '', it.pp || '', /_air/i.test(roArea(it.bin, amap)) ? 1 : 0].join('|'); pas[k] = (pas[k] || 0) + it.q; }
        if (!m || !FL.includes(f)) { others.push([c.earlier ? 0 : c.t, it.bin, it.q, it.pp, it.cls]); return; }
        const area = roArea(it.bin, amap), k = f + '|' + it.pp + '|' + area;
        if (!rows[k]) { rows[k] = [it.pp, area].concat(head.slice(2).map(() => 0)); rows[k].f = f; }
        rows[k][colOf(c)] += it.q;   // NonPick も含める（Rodeo の PickingNotYetPicked と同じ数）
        if (c.earlier || c.t < now + RO_BINS_H * 3600000) bins.push([c.earlier ? 0 : c.t, it.bin, area, it.q, it.cls, it.pp]);
        // 36：画面で使う範囲（過ぎた CPT＋この先12時間）だけ。35：フロア×ゾーン×CPT ごとの「残り」と「NonPick」の数だけ（Pick状況の画面はこれだけで足りる。ビンの一覧は詳細を開いたときだけ）
        { const zm = String(area || '').match(/p(\d+)\s*-\s*([a-z])/i) || String(it.bin).match(/^P-(\d+)-([A-Z])/i);
          if (zm && (c.earlier || c.t < now + RO_BINS_H * 3600000)) { const t = c.earlier ? 0 : c.t, zk = t + '_' + zm[1] + 'F' + zm[2].toUpperCase(), z = npz[zk] || (npz[zk] = [t, zm[1] + 'F', zm[2].toUpperCase(), 0, 0]); z[3] += it.q; if (it.cls === 2) z[4] += it.q; } }
      }));
      const floors = {}; FL.forEach((f) => { floors[f] = { at: now, rows: [] }; });
      Object.values(rows).forEach((r) => { const f = r.f; floors[f].rows.push(r.map((v, i) => (i >= 2 && !v ? '' : v))); });
      FL.forEach((f) => floors[f].rows.sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
      // CPTごとの流れ（表の数）
      const flow = cols.map((c) => ({ t: c.earlier ? 0 : c.t, np: c.n, nonpick: c.nonpick, pip: c.pip, pk: c.pk, sc: c.sc, ps: c.ps, mp: c.mp, mpv: c.mpv, rtp: c.rtp || 0, rdy: c.rdy || 0 }));
      // Scan待ち：トート名からフロア（近いCPTだけ）
      const totes = [];
      for (const c of cols) {
        const pu = c.pk ? c.pkUrl : c.pipUrl;
        if (!(c.pk || c.pip) || !pu || !(c.earlier || c.t <= nearCut)) continue;
        (await roFull(pu)).forEach((it) => { const m = String(it.id).match(/tsX(\d)F/i); totes.push([c.earlier ? 0 : c.t, it.id, m ? m[1] + 'F' : '', it.q, it.dw, it.pp, /AtDestination/i.test(it.wp) ? 'D' : /InTransit/i.test(it.wp) ? 'T' : /InProgress/i.test(it.wp) ? 'I' : '', it.fn || '']); });   // 8番目：FN SKU（配置ダッシュボードのトートの中身で CPT ごとの商品を出す）
      }
      // Scan不可・ProblemSolving：中身をリンクつきで
      const issues = [];
      for (const c of cols) for (const [k, ty] of [['sc', 'Scanned'], ['ps', 'ProblemSolving']]) {
        if (!c[k]) continue;
        (await roFull(c[k + 'Url'])).forEach((it) => issues.push(Object.assign({ type: ty, t: c.earlier ? 0 : c.t }, it)));
      }
      // 34：Scan不可・トート・オーダーも差分で（行ごと・フロアごと・CPT ごと）
      await fbDelta('rodeoNpz', tok, { at: now, items: npz }, ['items']);   // 35：[t, フロア, ゾーン, 残り, NonPick]
      await fbDelta('rodeoIssues', tok, { at: now, items: keyed(issues.slice(0, 1500), (x) => [x.type, x.t, x.sid, x.fn, x.id || x.bin || ''].join('_'), null) }, ['items']);
      await fbDelta('rodeoTotes', tok, { at: now, items: keyed(totes.slice(0, 3000), (x) => [x[0], x[1], x[7] || '', x[5] || ''].join('_'), 3) }, ['items']);
      await fbDelta('rodeoOrder', tok, { ok: true, at: now, src: 'rodeo', header: head, floors: Object.fromEntries([].concat(...Object.entries(floors).map(([f, x]) => (x.rows || []).map((r, i) => [f + '/rows/' + i, r])))), flow: keyed(flow, (x) => 't' + (x.t || 0), null), others: others.slice(0, 500), passed: Object.entries(pas).map(([k, q]) => { const [t, f, pp, a] = k.split('|'); return [+t, f, pp, q, +a]; }).slice(0, 400), sender: { name: 'Rodeo・' + getPcName(), id: getPcId() } }, ['floors', 'flow']);
      // rodeoBins は差分で送る（33）：ビンごとのキーで持ち、変わった行だけ PATCH（消えた行は null）。見ている画面には変わった分だけが届く
      //   はじめての送信と、1時間ごとは全部を置き換えてずれを直す
      {
        const nb = {};
        bins.slice(0, 6000).forEach((x) => { const k = (String(x[0]) + '_' + x[1] + '_' + x[4] + '_' + x[5]).replace(/[.#$\[\]\/\s]/g, '_'); if (nb[k]) nb[k][3] += Number(x[3]) || 0; else nb[k] = x.slice(); });
        const full = !roBinsMap || now - roBinsFullAt > 60 * 60000;
        if (full) { await fbReq('PUT', fbUrl('rodeoBins', tok), { at: now, items: nb }); roBinsMap = nb; roBinsFullAt = now; }
        else {
          const up = {}; let n = 0;
          Object.keys(nb).forEach((k) => { if (JSON.stringify(nb[k]) !== JSON.stringify(roBinsMap[k])) { up['items/' + k] = nb[k]; n++; } });
          Object.keys(roBinsMap).forEach((k) => { if (!(k in nb)) { up['items/' + k] = null; n++; } });
          if (n) { up.at = now; await fbReq('PATCH', fbUrl('rodeoBins', tok), up); roBinsMap = nb; }
        }
      }
      const tot = cols.reduce((s, c) => s + (items[c.t] || []).reduce((a, x) => a + x.q, 0), 0);
      roResult = { ok: true, msg: '送信 ' + tot + '個（' + cols.filter((c) => c.n).length + '列）' + (roFlowAt ? '・CPT数 ' + roFlowAt : ''), at: nowHHMMSS() };
      if (DEBUG) console.log('[RSS] Rodeo 残り送信', tot, head);
    } catch (e) {
      roResult = { ok: false, msg: /401|403|permission|denied/i.test(String(e.message)) ? 'Firebaseの書き込みが許可されていません' : String(e.message || e).slice(0, 80), at: nowHHMMSS() };
      console.warn('[RSS] Rodeo 残り送信エラー', e);
    } finally { if (gen === roGen) { roSave(); roBusy = false; } renderPanelSafe(); }
  }
  // ダッシュボードからの依頼（未付与のビンの商品）に答える。担当PCだけ・3秒ごと
  let roAmap = null, roAmapAt = 0, roReqFastUntil = 0, roReqLast = 0;
  let roResClean = false; const roResAt = {}; const roResMark = (pc) => { roResAt[pc] = Date.now(); };
  let roIsMaster = false, roReqBusy = false, roLastTotes = '', roLastBins = '', roBinsMap = null, roBinsFullAt = 0;
  const roReqDone = {};
  async function roReqTick() {
    if (!roOn || !roIsMaster || roReqBusy) return;
    // 37：依頼の確認は、直近3分に依頼があったときだけ1.5秒ごと。それ以外は5秒ごと（確認1回ごとの通信の上乗せを減らす）
    const t0 = Date.now(); if (t0 > roReqFastUntil && t0 - roReqLast < 5000) return; roReqLast = t0;
    roReqBusy = true;
    try {
      const tok = await fbToken();
      const all = (await fbReq('GET', fbUrl('rodeoReq', tok))).json || {};
      const now = Date.now();
      for (const pc of Object.keys(all)) {
        const q = all[pc];
        // 受け取った依頼・古い依頼は消す（次の確認で同じデータを読み直さない）
        if (q && (roReqDone[pc] === q.rid || now - (Number(q.at) || 0) > 60000 || !q.rid)) { fbReq('DELETE', fbUrl('rodeoReq/' + pc, tok)).catch(() => {}); continue; }
        if (!q) continue;
        roReqDone[pc] = q.rid; roReqFastUntil = Date.now() + 3 * 60000;
        // 古い版の画面（版の印 v がない）には答えない：依頼を消し、短い返事だけ返す
        if (!(Number(q.v) >= 2)) {
          fbReq('DELETE', fbUrl('rodeoReq/' + pc, tok)).catch(() => {});
          roResMark(pc), fbReq('PUT', fbUrl('rodeoRes/' + pc, tok), { rid: q.rid, at: Date.now(), old: 1, err: '配置ダッシュボードが古い版です。Ctrl＋F5 で読み込み直してください', sender: getPcName() }).catch(() => {});
          continue;
        }
        fbReq('DELETE', fbUrl('rodeoReq/' + pc, tok)).catch(() => {});
        if (q.kind === 'fcr') {   // FC リサーチの在庫履歴
          const out = {}; let err = '';
          const ids = (q.ids || []).slice(0, 20), res = {};
          for (let i = 0; i < ids.length; i += 5) {
            await Promise.all(ids.slice(i, i + 5).map((id) => fcrHistory(id).then((rows) => { out[fcrKey(id)] = rows; }, (e) => { err = String(e.message || e).slice(0, 120); })));
          }
          // JAN：在庫履歴が空なら、商品情報から ASIN・FN SKU を拾って読み直す
          for (const id of ids) {
            if (!/^\d{8}$|^\d{12,14}$/.test(String(id)) || (out[fcrKey(id)] || []).length) continue;
            try {
              const alt = await fcrProductIds(id); res[fcrKey(id)] = alt;
              const all = [];
              for (const a of alt.slice(0, 4)) { try { (await fcrHistory(a)).forEach((r) => all.push(r)); } catch (e) { /* noop */ } }
              all.sort((x, y) => (x.d < y.d ? 1 : -1));
              out[fcrKey(id)] = all.slice(0, 300);
            } catch (e) { err = String(e.message || e).slice(0, 120); }
          }
          if (Object.keys(res).length) {
            roResMark(pc); await fbReq('PUT', fbUrl('rodeoRes/' + pc, tok), { rid: q.rid, at: Date.now(), fcr: out, res, err, sender: getPcName() });
            continue;
          }
          roResMark(pc); await fbReq('PUT', fbUrl('rodeoRes/' + pc, tok), { rid: q.rid, at: Date.now(), fcr: out, err, sender: getPcName() });
          continue;
        }
        if (q.kind === 'mp') {    // Pack済み（ManifestPending）の商品リスト
          const ts = (q.ts || []).map(Number), cols = roColumns() || [], items = []; let err = '';
          try {
            for (const c of cols) {
              const t = c.earlier ? 0 : c.t;
              if (!c.mpUrl || !ts.some((x) => x === t || (x && t && Math.floor(x / 60000) === Math.floor(t / 60000)))) continue;
              (await roFull(c.mpUrl)).forEach((it) => items.push(Object.assign({ t }, it)));
            }
          } catch (e) { err = String(e.message || e).slice(0, 80); }
          roResMark(pc); await fbReq('PUT', fbUrl('rodeoRes/' + pc, tok), { rid: q.rid, at: Date.now(), items: items.slice(0, 800), err, sender: getPcName() });
          continue;
        }
        const want = {}; (q.bins || []).forEach((b) => { want[String(b).toUpperCase()] = 1; });
        const ts = (q.ts || []).map(Number), cols = roColumns() || [], items = [];
        let err = '';
        try {
          for (const c of cols) {
            const t = c.earlier ? 0 : c.t;
            if (!c.url || !ts.some((x) => x === t || (x && t && Math.floor(x / 60000) === Math.floor(t / 60000)))) continue;
            (await roFull(c.url)).forEach((it) => { if (want[String(it.id).toUpperCase()]) items.push(Object.assign({ t }, it)); });
          }
        } catch (e) { err = String(e.message || e).slice(0, 80); }
        roResMark(pc); await fbReq('PUT', fbUrl('rodeoRes/' + pc, tok), { rid: q.rid, at: Date.now(), items: items.slice(0, 500), err, sender: getPcName() });
      }
    } catch (e) { console.warn('[RSS] 依頼の処理エラー', e); }
    finally { roReqBusy = false; }
  }
  // FC リサーチの在庫履歴を読む（トート・パッケージ）→ [{d:日時, op, fn:FNSKU, q:数量, u:人, ob:旧ビン, nb:新ビン, tool}]
  const fcrKey = (id) => String(id || '').replace(/[.#$\[\]\/]/g, '_');
  // FC リサーチの商品情報から ASIN・FN SKU を拾う（JAN の逆引き用）
  function fcrProductIds(code) {
    return new Promise((ok, ng) => GM_xmlhttpRequest({
      method: 'POST', url: 'https://qifcr.fe.aftx.amazonoperations.app/HFO1/results/product',
      data: 's=' + encodeURIComponent(code), timeout: 30000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      onload: (r) => {
        if (r.status !== 200) return ng(new Error('FCリサーチ 商品 ' + r.status));
        const doc = new DOMParser().parseFromString(r.responseText || '', 'text/html'), txt = (doc.body ? doc.body.textContent : r.responseText) || '';
        const set = new Set();
        (txt.match(/\b(B0[A-Z0-9]{8}|X00[A-Z0-9]{7}|Z[A-Z0-9]{9})\b/g) || []).forEach((x) => set.add(x));
        ok([...set].slice(0, 8));
      },
      onerror: () => ng(new Error('FCリサーチに接続できません')), ontimeout: () => ng(new Error('FCリサーチ タイムアウト')),
    }));
  }
  function fcrHistory(id) {
    return new Promise((ok, ng) => GM_xmlhttpRequest({
      method: 'POST', url: 'https://qifcr.fe.aftx.amazonoperations.app/HFO1/results/inventory-history',
      data: 's=' + encodeURIComponent(id), timeout: 30000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      onload: (r) => {
        if (r.status !== 200) return ng(new Error('FCリサーチ ' + r.status));
        const doc = new DOMParser().parseFromString(r.responseText || '', 'text/html');
        const tb = doc.querySelector('#table-inventory-history');
        if (!tb) return ng(new Error('FCリサーチの在庫履歴が読めません（サインインが切れている可能性）'));
        const ids = Array.from(tb.querySelectorAll('thead th')).map((th) => th.id || '');
        const ix = (k) => ids.indexOf('inventory-history-' + k);
        const I = { d: ix('date'), op: ix('op'), fn: ix('fnsku'), q: ix('quantity'), u: ix('person'), ob: ix('old-bin'), nb: ix('new-bin'), tool: ix('tool') };
        const txt = (td) => (td ? td.textContent.replace(/\s+/g, ' ').trim() : '');
        const rows = [];
        tb.querySelectorAll('tbody tr').forEach((tr) => {
          const c = tr.querySelectorAll('td'); if (c.length < 8) return;
          const g = (k) => (I[k] >= 0 ? txt(c[I[k]]) : '');
          rows.push({ d: g('d'), op: g('op'), fn: g('fn'), q: Number(g('q')) || 0, u: g('u'), ob: g('ob'), nb: g('nb'), tool: g('tool') });
        });
        // 直近26時間・使う項目だけ（日時は JST の文字列）
        const lim = new Date(Date.now() + 9 * 3600000 - 26 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
        ok(rows.filter((x) => !x.d || x.d >= lim).slice(0, 200).map((x) => ({ d: x.d, fn: x.fn, q: x.q, u: x.u, ob: x.ob, nb: x.nb })));
      },
      onerror: () => ng(new Error('FCリサーチに接続できません')), ontimeout: () => ng(new Error('FCリサーチ タイムアウト')),
    }));
  }
  // CPTごとの数だけを30秒ごとに（ExSD の表を取り直す。取れなければ今の画面の表）
  const RO_FLOW_MS = 30 * 1000;
  let roFlowBusy = false, roFlowAt = '', roFlowBusyAt = 0;
  async function roFlowTick() {
    if (roFlowBusy && Date.now() - roFlowBusyAt > RO_STUCK_MS) roFlowBusy = false;   // 48
    if (!roOn || roFlowBusy || sending || preparing) return;
    roFlowBusy = true; roFlowBusyAt = Date.now();
    try {
      let cols = null;
      try {
        const r = await roFetchText(location.href);   // 48：60秒で打ち切り
        if (r.ok) cols = roColumns(new DOMParser().parseFromString(r.text, 'text/html'));
      } catch (e) { cols = null; }
      if (!cols || !cols.length) cols = roColumns();
      if (!cols || !cols.length) return;
      const tok = await fbToken();
      roLoad();
      if (await roLease(tok)) { roIsMaster = false; delete roSent.rodeoFlow; roForget(); return; }
      const flow = cols.map((c) => ({ t: c.earlier ? 0 : c.t, np: c.n, nonpick: c.nonpick, pip: c.pip, pk: c.pk, sc: c.sc, ps: c.ps, mp: c.mp, mpv: c.mpv, rtp: c.rtp || 0, rdy: c.rdy || 0 }));
      // 34：CPT ごとの流れは、変わった CPT の行だけ送る（変わらなければ at だけ＝生きている印）
      await fbDelta('rodeoFlow', tok, { at: Date.now(), flow: keyed(flow, (x) => 't' + (x.t || 0), null), sender: { name: 'Rodeo・' + getPcName(), id: getPcId() } }, ['flow']);
      roFlowAt = nowHHMMSS(); roIsMaster = true; roSave();
    } catch (e) { console.warn('[RSS] Rodeo CPT数 送信エラー', e); }
    finally { roFlowBusy = false; }
  }
  function startRodeoOrder() {
    setInterval(roFlowTick, RO_FLOW_MS);
    setInterval(roReqTick, 1500);
    try { roOn = GM_getValue('rss_ro_on', true); } catch (e) { roOn = true; }
    setTimeout(async () => { const t = await waitForStableTable(TABLE_WAIT_MS); if (t) roTick(true); }, 4000);
    setInterval(() => roTick(false), RO_NEAR_MS);
  }

  /* ============ 起動 ============ */

  /* ============ Rodeoタブの生存の合図・自動オープン ============ */
  // Rodeoのタブは15秒ごとに「生きている」記録を残す（このスクリプトの保存領域なので、
  // 同じブラウザの全タブから見える）。ドックマスター側はこれを見て、開くかどうか決める。

  const ALIVE_KEY = 'rss_rodeo_alive';
  const OPENING_KEY = 'rss_rodeo_opening';

  function isRodeoPage() {
    return /\/ExSD/i.test(location.pathname) && /rodeo/i.test(location.hostname);
  }
  function isOpenerPage() {
    const u = location.href.toLowerCase();
    return !isRodeoPage() && OPENER_PAGE_MATCH.some((s) => u.indexOf(String(s).toLowerCase()) >= 0);
  }

  function startHeartbeat() {
    const beat = () => {
      try { GM_setValue(ALIVE_KEY, JSON.stringify({ tab: getTabId(), at: Date.now() })); } catch (e) { /* noop */ }
    };
    beat();
    setInterval(beat, 15 * 1000);
    // タブを閉じたら合図を消す（他のタブの合図なら消さない）
    window.addEventListener('pagehide', () => {
      try {
        const a = JSON.parse(GM_getValue(ALIVE_KEY, '') || 'null');
        if (a && a.tab === getTabId()) GM_setValue(ALIVE_KEY, '');
      } catch (e) { /* noop */ }
    });
  }

  function rodeoAlive() {
    try {
      const a = JSON.parse(GM_getValue(ALIVE_KEY, '') || 'null');
      return !!(a && Date.now() - a.at < ALIVE_SEC * 1000);
    } catch (e) { return false; }
  }

  // ドックマスター側。Rodeoが開いていなければ1回だけ開く。
  //   ・ドックマスターを複数同時に開いても、開くのは1つだけ（2分間の予約で調停）
  //   ・Rodeoのリロード中（合図が一瞬途切れる）に重ねて開かないよう、少し待ってから判断する
  function runOpener() {
    setTimeout(() => {
      if (rodeoAlive()) { if (DEBUG) console.log('[RSS] Rodeoは開いています。新しく開きません'); return; }
      let o = null;
      try { o = JSON.parse(GM_getValue(OPENING_KEY, '') || 'null'); } catch (e) { o = null; }
      if (o && Date.now() - o.at < 2 * 60 * 1000) { if (DEBUG) console.log('[RSS] 別の画面がRodeoを開いている途中です'); return; }
      try { GM_setValue(OPENING_KEY, JSON.stringify({ at: Date.now() })); } catch (e) { /* noop */ }
      if (DEBUG) console.log('[RSS] Rodeoが開いていないため、新しいタブで開きます: %s', RODEO_OPEN_URL);
      GM_openInTab(RODEO_OPEN_URL, { active: false, insert: true, setParent: true });
    }, 3000 + Math.floor(Math.random() * 2000));
  }

  let started = false;
  function init() {
    if (started) return;
    if (isOpenerPage()) { started = true; runOpener(); return; }
    if (!isAllowedSite()) {
      if (DEBUG) {
        console.log('[RSS] サイト %s は対象外のため起動しません (ALLOWED_SITES=%o)',
          getCurrentSiteCode(), ALLOWED_SITES);
      }
      return;
    }
    started = true;
    if (DEBUG) console.log('[RSS] 起動しました site=%s url=%s', getCurrentSiteCode(), location.href);

    autoSend = getAutoSendPref();
    sendMode = getSendModePref();
    fixOptions = getFixOptionsPref();
    try { panelMin = GM_getValue('rss_panel_min', PANEL_MIN_DEFAULT); } catch (e) { panelMin = PANEL_MIN_DEFAULT; }
    try { panelHidden = GM_getValue('rss_panel_hidden', false); } catch (e) { panelHidden = false; }
    initWakeLock();
    startHeartbeat();
    startCpt();
    startRodeoOrder();
    if (window.top === window) startSysBox();

    // 表の描画を待ってからパネルを出す
    setTimeout(() => {
      renderPanel();
      startFixOptions();   // 表示オプションをそろえる（違っていれば押し直す）
      tickAutoSend();
    }, 1500);

    setInterval(() => {
      tickAutoSend();
      // 何らかの理由で外れていたら取り直す
      if (keepAwake && !wakeLock && document.visibilityState === 'visible') acquireWakeLock();
    }, CHECK_INTERVAL_MS);
  }

  // ---------- データ収集システムの接続状況（画面下の余白に表示。スマホ版の右上「●」の一覧と同じ） ----------
  // 各データの時刻（at）だけを1分ごとに読む（Firebase の読み取りは1件数十バイト）。タブが裏にあるとき・たたんでいるときは読まない
  const SYS_PUNCH_URL = 'https://punch-relay-hfo1.takahiro884.workers.dev', SYS_PUNCH_KEY = 'c2cecdbd97ec644a4d150f38';
  const SYS_PG_API = 'https://indirect-relay-hfo1.takahiro884.workers.dev', SYS_PG_KEY = '1540850d9c168e02e13c9c10c06d8bed';
  const SYS_LIST = [
    { g: 1, k: 'dock/idxMaster/at', n: 'IDX マスタPC（ドック）', lim: 3 },
    { g: 1, k: 'rodeoOrder/at', n: 'Rodeo（このPC）', lim: 10 },
    { g: 1, k: 'pickLiveN/at', n: 'Picking Console Sync', lim: 5 },
    { g: 1, k: 'pickElig/at', n: 'FC Eligibility', lim: 360 },
    { g: 2, k: 'orderData/at', n: 'C4（オーダー・予備）', lim: 10, opt: true },
    { g: 2, k: 'fclm', n: 'FCLM（作業変化モニター）', lim: 30 },
    { g: 2, k: 'punch', n: '打刻監視（打刻PC）', custom: true },
    { g: 2, k: 'ind', n: '間接打刻（マスタPC）', custom: true },
  ];
  const SYS_G = { 1: 'マスタPC 1（IDX・Rodeo・Picking Console・FC Eligibility）', 2: 'マスタPC 2（C4・FCLM・打刻・間接打刻）' };
  const SYS_ID = 'rss-sys-box';
  let sysV = {}, sysReadAt = 0, sysFclmAt = 0, sysBusy = false, sysLeft = 0;
  // ページを読み直しても一覧が消えないよう、前回の結果と位置を覚えておき、読み込み直後にすぐ出す
  try { const c = JSON.parse(GM_getValue('rss_sys_cache', '') || 'null'); if (c && Date.now() - c.at < 30 * 60000) { sysV = c.v || {}; sysReadAt = c.at; sysFclmAt = c.fa || 0; sysLeft = c.left || 0; } } catch (e) { /* noop */ }
  const sysSave = () => { try { GM_setValue('rss_sys_cache', JSON.stringify({ v: sysV, at: sysReadAt, fa: sysFclmAt, left: sysLeft, st: sysStart })); } catch (e) { /* noop */ } };
  let sysMin = false; try { sysMin = GM_getValue('rss_sys_min', false); } catch (e) { sysMin = false; }
  const sysHm = (t) => { const d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  // 50：この Rodeo のタブを開いた時刻（送信前の読み直しでは変えない。タブを閉じて開き直すと新しくなる）
  //     FC へのログイン時刻はページから読めないため、その代わりの目安
  let sysStart = 0;
  try { sysStart = Number(sessionStorage.getItem('rss_rodeo_start')) || 0; if (!sysStart) { sysStart = Date.now(); sessionStorage.setItem('rss_rodeo_start', String(sysStart)); } } catch (e) { sysStart = Date.now(); }
  const sysDur = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)), h = Math.floor(m / 60); return h ? h + '時間' + (m % 60) + '分' : m + '分'; };
  function sysGet(url, headers) {
    // 42：Firebase の時刻は fetch で読む（拡張機能を通さない）
    if (/firebasedatabase\.app/.test(url)) return fbReq('GET', url).then((r) => ({ j: r.json }), (e) => ({ err: String((e && e.message) || e).slice(0, 40) }));
    return new Promise((ok) => GM_xmlhttpRequest({ method: 'GET', url, headers: headers || {}, timeout: 20000,
      onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (e) { /* noop */ } ok(r.status >= 200 && r.status < 300 ? { j } : { err: 'HTTP ' + r.status }); },
      onerror: () => ok({ err: '通信エラー' }), ontimeout: () => ok({ err: 'タイムアウト' }) }));
  }
  async function sysRead() {
    if (sysBusy || ((sysMin || document.hidden) && typeof HFO1 === 'undefined')) return;   // HFO1：裏のタブでも読む（ドックマスターの画面に出すため）
    sysBusy = true; sysReadAt = Date.now();
    try {
      const jobs = [];
      let tok = null; try { tok = await fbToken(); } catch (e) { tok = null; }
      SYS_LIST.filter((x) => x.k.includes('/')).forEach((x) => jobs.push((async () => {
        if (!tok) { sysV[x.k] = 'err'; return; }
        let r = await sysGet(fbUrl(x.k, tok));
        if (!r.err && r.j == null && x.k === 'pickLiveN/at') r = await sysGet(fbUrl('pickLive/at', tok));
        sysV[x.k] = r.err ? 'err' : (r.j || null);
      })()));
      jobs.push(sysGet(SYS_PUNCH_URL + '/api/view/status', { 'x-view-key': SYS_PUNCH_KEY }).then((r) => {
        const j = r.j;
        if (r.err || !j || !j.ok) { sysV.punch = { st: 'ng', tx: '読めません' }; return; }
        let lt = '', lp = ''; (j.rows || []).forEach((w) => (w.slots || []).forEach((x) => { if (x && x.t && x.t > lt) { lt = x.t; lp = x.pc || ''; } }));
        sysV.punch = j.paused ? { st: 'wn', tx: '一時停止中' } : j.lendingError ? { st: 'wn', tx: '機器管理に接続できません' }
          : { st: 'ok', tx: lt ? '最終打刻 ' + lt + (lp ? '（' + lp + '）' : '') : '今日の打刻なし' };
      }));
      jobs.push(sysGet(SYS_PG_API + '/api/mobile?k=' + SYS_PG_KEY).then((r) => {
        const m = r.j && r.j.master; if (r.err) { sysV.ind = { st: 'ng', tx: '読めません' }; return; }
        const ago = m && m.at ? Math.max(0, Math.round((Date.now() - m.at) / 60000)) : null;
        sysV.ind = !m ? { st: 'ng', tx: '記録なし' } : m.alive ? { st: r.j.paused ? 'wn' : 'ok', tx: sysHm(m.at) + '（' + (ago < 1 ? '今' : ago + '分前') + '）' + (r.j.paused ? '・一時停止中' : '') }
          : { st: 'ng', tx: sysHm(m.at) + '（' + ago + '分前）・止まっています' };
      }));
      if (Date.now() - sysFclmAt >= 3 * 60000) {   // FCLM は進捗の API（中身が大きめ）なので3分ごと
        sysFclmAt = Date.now();
        const day = new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10);
        jobs.push(sysGet(SYS_PG_API + '/api/progress?date=' + day + '&shift=all&cut=0&k=' + SYS_PG_KEY).then((r) => { sysV.fclm = r.err ? 'err' : ((r.j && (r.j.frAt || r.j.dataTo)) || null); }));
      }
      await Promise.all(jobs);
    } finally { sysBusy = false; sysSave(); sysDraw(); }
  }
  function sysDraw() {
    if (panelHidden) { const o = document.getElementById(SYS_ID); if (o) o.remove(); return; }
    let box = document.getElementById(SYS_ID);
    if (!box) {
      box = document.createElement('div'); box.id = SYS_ID; document.body.appendChild(box);
      if (!document.getElementById('rss-sys-style')) {
        const st = document.createElement('style'); st.id = 'rss-sys-style';
        st.textContent = '#' + SYS_ID + '{position:fixed;bottom:20px;z-index:2147483645;font-family:Arial,sans-serif;font-size:11px;color:#1f2937;background:#fff;border:1px solid #d5d9d9;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.18);padding:6px 8px;}' +
          '#' + SYS_ID + ' .hd{display:flex;align-items:center;gap:8px;font-weight:bold;cursor:pointer;user-select:none;}#' + SYS_ID + ' .hd small{font-weight:normal;color:#6b7280;}' +
          '#' + SYS_ID + ' .gs{display:flex;gap:8px;margin-top:5px;}#' + SYS_ID + ' .grp{border:1.5px solid #cbd5e1;border-radius:7px;padding:3px 8px;min-width:300px;}' +
          '#' + SYS_ID + ' .gt{font-size:10px;font-weight:bold;color:#475569;padding-bottom:2px;}' +
          '#' + SYS_ID + ' .r{display:flex;align-items:center;gap:6px;padding:2px 0;border-top:1px solid #f1f5f9;white-space:nowrap;}#' + SYS_ID + ' .r b{font-weight:600;flex:1;}' +
          '#' + SYS_ID + ' .r i{width:9px;height:9px;border-radius:50%;background:#cbd5e1;flex:none;}#' + SYS_ID + ' i.ok{background:#22c55e;}#' + SYS_ID + ' i.wn{background:#f59e0b;}#' + SYS_ID + ' i.ng{background:#ef4444;}' +
          '#' + SYS_ID + ' .hd .st{margin-left:auto;font-weight:normal;color:#475569;}#' + SYS_ID + ' .hd .st b{font-weight:bold;color:#1f2937;}' +
          '#' + SYS_ID + ' span.ng{color:#dc2626;font-weight:bold;}#' + SYS_ID + ' span.wn{color:#b45309;font-weight:bold;}';
        document.head.appendChild(st);
      }
      box.addEventListener('click', (e) => { if (!e.target.closest('.hd')) return; sysMin = !sysMin; try { GM_setValue('rss_sys_min', sysMin); } catch (err) { /* noop */ } sysDraw(); if (!sysMin) sysRead(); });
    }
    // 進捗管理シートのパネルの右隣に置く
    const p = document.getElementById(PANEL_ID) || document.getElementById(TOGGLE_ID);
    if (p) { const l = Math.round(p.getBoundingClientRect().right) + 14; if (l !== sysLeft) { sysLeft = l; sysSave(); } }
    box.style.left = (sysLeft || 34) + 'px';
    const now = Date.now(), G = {}; let bad = 0;
    SYS_LIST.forEach((x) => {
      const v = sysV[x.k]; let st = '', tx = '確認中…';
      if (x.custom) { if (v) { st = v.st; tx = v.tx; } }
      else if (v === 'err') { st = 'ng'; tx = '読めません'; }
      else if (v !== undefined) {
        if (!v) { st = x.opt ? '' : 'ng'; tx = 'データなし'; }
        else { const m = Math.max(0, Math.round((now - v) / 60000)); st = m <= x.lim ? 'ok' : x.opt ? 'wn' : m <= x.lim * 3 ? 'wn' : 'ng'; tx = sysHm(v) + '（' + (m < 1 ? '今' : m + '分前') + '）' + (st === 'ok' ? '' : '・止まっています'); }
      }
      if (st === 'ng' || (st === 'wn' && !x.opt)) bad++;
      (G[x.g] = G[x.g] || []).push('<div class="r"><i class="' + st + '"></i><b>' + esc(x.n) + '</b><span class="' + (st === 'ok' ? '' : st) + '">' + esc(tx) + '</span></div>');
    });
    const dot = bad ? 'ng' : (Object.keys(sysV).length ? 'ok' : '');
    const html = '<div class="hd"><i class="' + dot + '" style="width:9px;height:9px;border-radius:50%;display:inline-block;background:' + (dot === 'ng' ? '#ef4444' : dot === 'ok' ? '#22c55e' : '#cbd5e1') + '"></i>データ収集の接続状況' +
      (bad ? '<span class="ng">止まっている所 ' + bad + '</span>' : '') + '<small>' + (sysReadAt ? sysHm(sysReadAt) + ' 時点' : '') + '　' + (sysMin ? '＋ 開く' : '－ たたむ') + '</small>' +
      '<span class="st">Rodeo 起動 <b>' + sysHm(sysStart) + '</b>（' + sysDur(now - sysStart) + '）</span></div>' +
      (sysMin ? '' : '<div class="gs">' + [1, 2].map((g) => '<div class="grp"><div class="gt">' + esc(SYS_G[g]) + '</div>' + (G[g] || []).join('') + '</div>').join('') + '</div>');
    // 42：1秒ごとに呼ばれるので、中身が変わったときだけ書き換える（毎秒の作り直しをやめる）
    if (box.__html !== html) { box.innerHTML = html; box.__html = html; }
  }
  function startSysBox() {
    const first = () => { if (document.body) sysDraw(); else setTimeout(first, 50); };
    first();   // 前回の結果をすぐ出す
    setTimeout(sysRead, Date.now() - sysReadAt >= 50000 ? 1500 : 60000 - (Date.now() - sysReadAt));
    setInterval(sysRead, 60000);
    setInterval(sysDraw, 1000);   // パネルの開閉・大きさに合わせて位置を直す（読み込みはしない）
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - sysReadAt > 50000) sysRead(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();