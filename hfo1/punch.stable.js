// HFO1 マスターPC 本体：打刻レポーター（timeClock）（元の版 2.11.1）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

// 動作の流れ
//  1. スキャナーのEnter（実キー入力のみ）を検知し、バッジと時刻をこのPC内に保存（送信待ち）
//  2. Amazonの画面に出たメッセージ（出勤／退勤／取消／エラー）を最大7秒読み取る
//  3. 監視システムへ送信。失敗したらPC内に残し、次の打刻・次に画面を開いたときに再送
//  ※timeClockは打刻のたびにページを読み込み直すため、読み込み後の画面で結果を読み取って送る（v2.2.0）
//  ※送信先と打刻専用の鍵は、管理画面のインストールURLから入れたときに自動で埋め込まれる。初回はPC名だけ入力（v2.3.0）
//  ※前の人の読み込み中に次の人をスキャンすると前の人が打刻されないため、結果が出るまで次のスキャンを受け付けず、
//    画面に「もう一度スキャン」と大きく出して音で知らせる（v2.4.0）
//  ※v2.5.0：打刻の結果を画面の中央に大きく色分けで出し、音でも知らせる
//  ※v2.6.0：①同じバッジを10分以内にもう一度スキャンしたら打刻せずに止め、「打刻を取り消す」「誤ってスキャンした」を選んでもらう
//            ②前の人の処理が終わっていないときは受け付けず「もう一度スキャンしてください」と表示
//            ③正しくスキャンされて処理されたときは「正しくスキャンされました」と表示
//  ※v2.7.0：①スキャンしても画面が反応しない（バッジが入ったまま打刻されない）ときは「打刻されていません」と出し、画面を読み込み直す
//            ②簡易スクリーンセーバーが出たら timeClock 画面を読み込み直し、出ている間は10分ごとに読み込み直す
//              （時間がたった画面で、スキャンしてもバッジが入るだけで打刻されないことがあるため）
//  ※v2.8.0：簡易スクリーンセーバー中のスキャンは画面の復帰だけに使い、バッジは入力しない（打刻しない）。
//            復帰したら「もう一度スキャンしてください」と出す
//  ※v2.8.1：画面の読み込み直しで「フォームを再送信」の確認が出ていたのを修正（送信なしでURLを開き直す）
//  ※v2.8.2：スクリプトによる自動の読み込み直し・画面移動をすべて止めた（反応しなかったときは知らせるだけ）
//  ※v2.9.0：簡易スクリーンセーバーの時計画面を、初めての人向けの「打刻のしかた」の説明画面（イラスト入り）に変更
//  ※v2.9.2：同じバッジがスキャンから8秒以内（処理中はずっと）に続けて読まれたら読み捨てる。処理中なら「◯秒後にスキャンしてください」とカウントダウン、
//            打刻済みなら「打刻済みです」と出す（ハンズフリーのスタンドでの二度読み・表示の遅れでの読み直しによる取消を防ぐ）
//            （画面が読み込み直されたあとも有効。Amazonへ送らないので、取消になって打ち直す、が起きない）
//  ※v2.9.1：小窓の「設定」ボタンを隠し（設定は Tampermonkey のメニューから）、「打刻説明を見る」ボタンで説明画面をいつでも出せるようにした
//  ※v2.10.0：事務所PC用に、timeClock を開いたとき足りない関連タブ（間接打刻・ToT・Function Rollup）を後ろに開く（既定はOFF。Tampermonkeyメニューで切替）
//            ・開いているかどうかは、各タブでこのスクリプトが「開いている」と知らせて判定（同じタブを重ねて開かない）
//            ・確認するのは、そのタブで初めて timeClock を開いたときだけ（打刻ごとの読み込み直しでは開かない）
//            ・ToT・Function Rollup は、そのページを開いてメニュー「このページを…自動で開くタブに登録」で、絞り込み条件ごとURLを登録する
//  ※v2.11.0：打刻を送ったあと、監視システムが数えた「この勤務で何回目か」を緑の表示に大きく出す
//            ・回数は監視システム側でバッジごとに数える（ほかの打刻PCでの打刻も含む。取消・エラーは数えない）
//            ・通信できないときは回数なしの表示のまま。次の人がスキャンした後や、再送の分は出さない
//  ※v2.11.1：Amazonの「打刻をしました」を確認できなかった打刻を「打刻済み」として扱っていたのを修正
//            （続けて読んだときに緑の「打刻済みです」が出て、打刻されていないのに打刻できたと思い込む原因になっていた）
//            ・確認できたときだけ「打刻済み」。確認できなかったときは赤で「打刻を確認できませんでした／もう一度スキャン」と出す
//  定期的な通信は一切しない（死活確認なし）
//  画面スリープ防止と、無操作時の減光（スキャンすればすぐ元に戻る）はPC内だけで動く

(function () {
  'use strict';
  const VER = '2.11.1';

  // ---------------- v2.10.0：関連タブ（間接打刻・ToT・Function Rollup） ----------------
  const TAB_KINDS = [
    { k: 'kiosk', name: '間接打刻', re: /\/laborTrackingKiosk/i, def: 'https://fcmenu-nrt-regionalized.corp.amazon.com/HFO1/laborTrackingKiosk' },
    { k: 'tot', name: 'ToT', re: /\/reports\/timeOnTask/i, def: '' },
    { k: 'fr', name: 'Function Rollup', re: /\/reports\/functionRollup/i, def: '' },
  ];
  const tabUrls = () => { const u = GM_getValue('tabUrls', {}); const o = {}; for (const x of TAB_KINDS) o[x.k] = u[x.k] || x.def; return o; };
  const pageKind = TAB_KINDS.find((x) => x.re.test(location.pathname));
  if (pageKind) {
    // 関連タブ側：このタブが開いていることを知らせるだけ（打刻の処理・表示は一切しない）
    try { GM_saveTab({ kind: pageKind.k, at: Date.now() }); } catch (e) {}
    GM_registerMenuCommand(`打刻レポーター：このページを「${pageKind.name}」の自動で開くタブに登録`, () => {
      const u = GM_getValue('tabUrls', {}); u[pageKind.k] = location.href; GM_setValue('tabUrls', u);
      alert(`「${pageKind.name}」のタブとして登録しました\n${location.href}`);
    });
    return;
  }

  // ---------------- 設定 ----------------
  const DEF = {
    server: 'https://punch-relay-hfo1.takahiro884.workers.dev',   // 配布時に埋め込まれる
    token: ((typeof HFO1 !== 'undefined' && HFO1.secret('punch')) || {}).token || '',   // HFO1：打刻専用の鍵は公開の置き場に置かず、このPCの設定（設定コード）から読む
    terminal: '',          // このPCの名前（例：HFO1-打刻1）
    inputSelector: '',     // 空なら自動検出（placeholder「バッジ」等）
    watchMs: 7000,         // Enter後、Amazonのメッセージを待つ最大時間
    lockMs: 5000,          // Enter後、結果が出るまで次のスキャンを受け付けない最大時間（結果が出たらすぐ解除）
    echoSec: 8,            // 同じバッジの続けての読み取りを読み捨てる時間：スキャンからこの秒数まで（処理中はずっと）。読み捨てたときは残りの秒数を表示（0で無効）
    dupGuardMin: 10,       // 同じバッジをこの分数以内にもう一度スキャンしたら止めて確認する（0で止めない）
    dimMin: 10,            // 無操作がこの分数続いたら画面を暗くする（0で無効）
    idleReloadMin: 0,      // 無操作がこの分数続いたら timeClock 画面を読み込み直す（0で無効。v2.8.2から既定は無効：自動の画面移動はしない）
    errorWords: 'エラー,無効,見つかりません,存在しません,失敗,できません,error,invalid,not found,failed,denied',
  };
  const cfg = {};
  const filled = (v) => !!v && !String(v).startsWith('__');   // 埋め込みされていない（手動貼り付け）ものは未設定扱い
  for (const k of Object.keys(DEF)) {
    const v = GM_getValue(k, DEF[k]);
    cfg[k] = (v === '' || (typeof v === 'string' && v.startsWith('__'))) && filled(DEF[k]) ? DEF[k] : v;
  }
  // v2.9.3：送信先と鍵は常に配布時の値を使う（詳細設定で別のサーバー・鍵が入っても送れなくならないように）
  cfg.server = DEF.server; cfg.token = DEF.token;
  const save = (k, v) => { if (k === 'server' || k === 'token') { GM_setValue(k, ''); return; } cfg[k] = v; GM_setValue(k, v); };
  GM_setValue('server', ''); GM_setValue('token', '');   // 以前に保存された誤った送信先・鍵を消す
  const configured = () => filled(cfg.server) && filled(cfg.token) && !!cfg.terminal;

  // ---------------- 送信待ち（PC内に保存） ----------------
  const getBox = () => GM_getValue('outbox', []);
  const setBox = (b) => GM_setValue('outbox', b);
  function upsertBox(rec) {
    const b = getBox();
    const i = b.findIndex((x) => x.clientId === rec.clientId);
    if (i >= 0) b[i] = rec; else b.push(rec);
    setBox(b.slice(-500));   // 念のため上限
  }
  function removeBox(clientId) { setBox(getBox().filter((x) => x.clientId !== clientId)); }

  function post(body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: cfg.server.replace(/\/$/, '') + '/api/punch',
        headers: { 'content-type': 'application/json', 'x-token': cfg.token },
        data: JSON.stringify(body),
        timeout: 10000,
        onload: (r) => {
          let j = {};
          try { j = JSON.parse(r.responseText); } catch (e) {}
          if (r.status === 401) return reject(new Error('トークンが違います'));
          if (r.status >= 500 || (!j.ok && r.status !== 400)) return reject(new Error(j.error || ('応答エラー ' + r.status)));
          resolve(j);   // 400（バッジ不正など）は送り直しても同じなので送信済み扱い
        },
        onerror: () => reject(new Error('通信エラー')),
        ontimeout: () => reject(new Error('タイムアウト')),
      });
    });
  }

  let flushing = false;
  async function flush() {
    if (flushing || !configured()) { render(); return; }
    flushing = true;
    try {
      for (const rec of getBox()) {
        // 結果待ち中のものは待つ。ただし画面遷移などで15秒以上止まっていれば、そのまま送る
        if (rec.pending && Date.now() - rec.scannedAt < 15000) continue;
        const body = { ...rec, terminal: cfg.terminal, v: VER };
        if (rec.pending) body.message = rec.message || '結果未確認（画面が切り替わった可能性）';
        delete body.pending;
        try {
          const j = await post(body);
          removeBox(rec.clientId);
          if (j.seq && rec.amzKind && !rec.canceled && !rec.error) showSeq(rec, j);   // v2.11.0：何回目かを大きく出す
          lastError = '';
          log(`${hms(rec.scannedAt)} ${j.name || rec.badge} ` + (rec.canceled ? '取消' : rec.error ? 'エラー' : (j.seq ? `${j.seq}回目` : '')) + (rec.amzKind ? `（${rec.amzKind}）` : '') + (j.warn ? ' ※' + j.warn : ''));
        } catch (e) {
          lastError = e.message;
          break;   // 通信できない → 残りは次回
        }
      }
    } finally { flushing = false; render(); }
  }

  // ---------------- 画面の読み取り ----------------
  const visible = (el) => el && !el.disabled && el.offsetParent !== null && el.getBoundingClientRect().width > 0;
  function findInput() {
    if (cfg.inputSelector) {
      const el = document.querySelector(cfg.inputSelector);
      return visible(el) ? el : null;
    }
    const all = [...document.querySelectorAll('input')].filter((i) => /^(text|number|tel|password|search|)$/i.test(i.type || '') && visible(i));
    return all.find((i) => /バッジ|badge/i.test((i.placeholder || '') + ' ' + (i.id || '') + ' ' + (i.name || '') + ' ' + (i.getAttribute('aria-label') || '')))
      || (all.length === 1 ? all[0] : null);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textLines = () => {
    // このスクリプトが出している表示（パネル・大きな表示）は、Amazonのメッセージとして読まない
    const own = new Set([...document.querySelectorAll('[data-pr-own]')].map((el) => el.innerText || '').join('\n').split('\n').map((s) => s.trim()));
    return new Set((document.body.innerText || '').split('\n').map((s) => s.trim()).filter((s) => s && !own.has(s)));
  };
  // Amazon timeClock のメッセージ
  //  成功: 「kenkoikaさんは、Thu Sep 24 17:09:16 JST 2026に出勤の打刻をしました。…」
  //  取消: 「Thu Sep 24 17:09:16 JST 2026について、kenkoika以降の出勤の打刻がキャンセルされました。」
  function parseAmazon(text) {
    const t = String(text || '');
    if (/打刻がキャンセルされました/.test(t)) {
      const m = t.match(/、\s*([A-Za-z0-9._-]+)\s*以降の(出勤|退勤)の打刻/);
      return { canceled: true, amzLogin: m ? m[1] : '', amzKind: m ? m[2] : '' };
    }
    const m = t.match(/([A-Za-z0-9._-]+)\s*さんは、.*?に(出勤|退勤)の打刻をしました/);
    if (m) return { canceled: false, amzLogin: m[1], amzKind: m[2] };
    return null;
  }
  const cleanMsg = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 280);

  // ---------------- 連続スキャンの防止・二重読込の防止・結果の表示 ----------------
  //  前の人の処理（結果の表示・ページの読み込み）が終わるまで、次のスキャンを受け付けない
  let lockUntil = GM_getValue('lockUntil', 0);   // ページの読み込み直しをまたいで引き継ぐ
  const busy = () => Date.now() < lockUntil;
  const lock = (ms) => { lockUntil = Date.now() + ms; GM_setValue('lockUntil', lockUntil); };
  const unlock = () => { if (!lockUntil) return; lockUntil = 0; GM_setValue('lockUntil', 0); };
  const hm = (ms) => new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  const escH = (v) => String(v == null ? '' : v).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

  // 大きな表示（中央）
  let bigT = null;
  const bigBox = document.createElement('div');
  bigBox.setAttribute('data-pr-own', '1');
  bigBox.style.cssText = 'pointer-events:none;position:fixed;left:50%;top:32%;transform:translate(-50%,-50%);z-index:2147483647;color:#fff;font:bold 28px/1.45 "Segoe UI",Meiryo,sans-serif;padding:26px 44px;border-radius:16px;box-shadow:0 12px 44px rgba(0,0,0,.45);text-align:center;display:none;max-width:92vw;min-width:420px';
  document.body.appendChild(bigBox);
  function showBig(bg, html, ms) {
    bigBox.style.background = bg; bigBox.innerHTML = html; bigBox.style.display = '';
    clearTimeout(bigT); bigT = setTimeout(() => { bigBox.style.display = 'none'; }, ms || 3500);
  }
  // 音：ok＝短く1回（高）、out＝2回、ng＝低く長め
  function beep(kind) {
    try {
      const C = window.AudioContext || window.webkitAudioContext; const ac = new C();
      const seq = kind === 'ok' ? [[1046, 0, 0.15]] : kind === 'out' ? [[784, 0, 0.12], [1046, 0.16, 0.12]] : [[330, 0, 0.35], [330, 0.45, 0.35]];
      seq.forEach(([f, t, d]) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = kind === 'ng' ? 'square' : 'sine'; o.frequency.value = f; g.gain.value = kind === 'ng' ? 0.15 : 0.25;
        o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + t); o.stop(ac.currentTime + t + d); });
      setTimeout(() => ac.close(), 1200);
    } catch (e) { /* 音が出せなくても表示は出す */ }
  }
  // 打刻の結果を大きく出す（正しく処理＝緑、取消＝灰、エラー・結果不明＝赤）。出勤・退勤の区別はAmazonの元の表示で見る
  function showResult(r) {
    const tail = r.badge ? `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">${escH(r.login || '')}　バッジ …${escH(String(r.badge).slice(-4))}　${hm(r.at || Date.now())}</div>` : '';
    if (r.canceled) { showBig('#475569', `<div style="font-size:40px">打刻のキャンセルを確定しました</div>${tail}`, 4000); beep('out'); return; }
    if (r.kind === '出勤' || r.kind === '退勤') {
      showBig('#15803d', `<div style="font-size:44px">正しくスキャンされました</div>${tail}`, 2500);   // 出勤・退勤はAmazonの元の表示で確認
      beep(r.kind === '出勤' ? 'ok' : 'out'); return;
    }
    if (r.error) { showBig('#b91c1c', `<div style="font-size:40px">エラー</div><div style="font-size:20px;font-weight:600">画面のメッセージを確認し、もう一度スキャンしてください</div>${tail}`, 6000); beep('ng'); return; }
    // Amazonの「打刻をしました」を確認できなかった（v2.11.1）：打刻されていないことが多いので、打ち直しを促す
    showBig('#b91c1c', `<div style="font-size:40px">打刻を確認できませんでした</div><div style="font-size:24px;font-weight:700">Amazonの「打刻をしました」が出ていなければ</div><div style="font-size:30px;white-space:nowrap">もう一度スキャンしてください</div>${tail}`, 8000); beep('ng');
  }

  // v2.11.0：送信後、監視システムから返った回数（この勤務で何回目か）を緑の表示に入れる
  function showSeq(rec, j) {
    const ls = GM_getValue('lastScan', null);
    if (!ls || ls.badge !== rec.badge || ls.at !== rec.scannedAt) return;   // 次の人がもうスキャンしていたら出さない
    if (dupOpen() || busy() || Date.now() - rec.scannedAt > 20000) return;  // 確認画面中・次の処理中・古い打刻（再送分）は出さない
    GM_setValue('lastScan', { ...ls, seq: j.seq });
    stopWait();
    showBig('#15803d',
      `<div style="font-size:44px">正しくスキャンされました</div>` +
      `<div style="font-size:30px;margin-top:4px">この勤務で <b style="font-size:60px">${escH(j.seq)}</b> 回目の打刻</div>` +
      `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">${escH(j.name || rec.amzLogin || '')}　バッジ …${escH(String(rec.badge).slice(-4))}　${hm(rec.scannedAt)}</div>`, 4000);
  }

  // 前の人の処理中にスキャンされた → 受け付けない
  function warnBlocked(badge) {
    showBig('#b91c1c', '前の人の処理が終わっていませんでした<br><span style="font-size:40px;white-space:nowrap">もう一度スキャンしてください</span>' +
      (badge ? `<br><span style="font-size:18px;font-weight:600;opacity:.9">受け付けなかったバッジ …${escH(badge.slice(-4))}</span>` : ''), 4000);
    beep('ng');
    log(`${hms(Date.now())} 処理中のため受付せず（${badge || 'バッジ不明'}）`);
    render();
  }

  // 二重読込の防止：同じバッジを dupGuardMin 分以内にもう一度スキャン → 打刻せずに止め、取り消すかどうかを選んでもらう
  const getRecent = () => GM_getValue('recent', {});
  function rememberPunch(badge, kind, at) {
    const r = getRecent(), lim = Date.now() - 30 * 60000;
    for (const k of Object.keys(r)) if (r[k].at < lim) delete r[k];
    r[badge] = { at, kind };
    GM_setValue('recent', r);
  }
  function forgetPunch(badge) { const r = getRecent(); delete r[badge]; GM_setValue('recent', r); }

  // 確認画面（ここが出ている間はスキャンを受け付けない）
  const dupBox = document.createElement('div');
  dupBox.setAttribute('data-pr-own', '1');
  dupBox.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center;font-family:"Segoe UI",Meiryo,sans-serif';
  dupBox.innerHTML = `<div style="background:#fff;color:#111827;border-radius:16px;padding:28px 36px;min-width:460px;max-width:92vw;text-align:center;box-shadow:0 12px 44px rgba(0,0,0,.5)">
      <div id="prDupMsg" style="font:bold 26px/1.5 'Segoe UI',Meiryo,sans-serif"></div>
      <div style="font:600 17px/1.5 'Segoe UI',Meiryo,sans-serif;color:#4b5563;margin:8px 0 20px">まだ打刻していません。どちらかを選んでください</div>
      <div style="display:flex;gap:16px;justify-content:center">
        <button id="prDupCancel" style="font:bold 22px 'Segoe UI',Meiryo,sans-serif;padding:16px 26px;border:0;border-radius:10px;background:#b91c1c;color:#fff;cursor:pointer">打刻を取り消す</button>
        <button id="prDupMiss" style="font:bold 22px 'Segoe UI',Meiryo,sans-serif;padding:16px 26px;border:0;border-radius:10px;background:#e5e7eb;color:#111827;cursor:pointer">誤ってスキャンした</button>
      </div>
      <div id="prDupSub" style="font:600 14px/1.5 'Segoe UI',Meiryo,sans-serif;color:#6b7280;margin-top:14px"></div>
    </div>`;
  document.body.appendChild(dupBox);
  let dupFor = null, dupT = null;   // 確認中のバッジ
  const dupOpen = () => !!dupFor;
  function openDup(badge, prev) {
    dupFor = badge;
    clearTimeout(bigT); bigBox.style.display = 'none';   // 前の結果表示は消す
    dupBox.querySelector('#prDupMsg').innerHTML = `このバッジは ${hm(prev.at)} に<b>${escH(prev.kind || '打刻')}</b>しています`;
    dupBox.querySelector('#prDupSub').textContent = `バッジ …${badge.slice(-4)}　／　1分たつと「誤ってスキャンした」として閉じます`;
    dupBox.style.display = 'flex';
    beep('ng');
    clearTimeout(dupT); dupT = setTimeout(() => closeDup('timeout'), 60000);
  }
  function closeDup(why) {
    const badge = dupFor;
    dupFor = null; clearTimeout(dupT); dupBox.style.display = 'none';
    const input = findInput();
    if (input) { setVal(input, ''); input.focus(); }
    if (why === 'miss' || why === 'timeout') showBig('#15803d', '<div style="font-size:30px">2回目の連続スキャンは取り消し、</div><div style="font-size:36px">1回目のスキャンを確定しました</div>' +
      (badge ? `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">バッジ …${escH(badge.slice(-4))}</div>` : ''), 3500);
    return badge;
  }
  // 入力欄に値を入れる（画面側の仕組みにも値の変更が伝わるように）
  function setVal(input, v) {
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (d && d.set) d.set.call(input, v); else input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // 「打刻を取り消す」：同じバッジをAmazonの画面へ送る（Amazonの仕組みで前の打刻の取消になる）
  let autoSubmit = false;
  function submitBadge(badge) {
    const input = findInput();
    if (!input) { showBig('#b91c1c', '<div style="font-size:30px">入力欄が見つかりません</div><div style="font-size:20px">もう一度スキャンしてください</div>', 4000); beep('ng'); return; }
    setVal(input, badge);
    input.focus();
    startScan(badge);   // 結果の読み取りと送信（通常のスキャンと同じ）
    autoSubmit = true;
    try {
      if (input.form && input.form.requestSubmit) input.form.requestSubmit();
      else ['keydown', 'keypress', 'keyup'].forEach((t) => input.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
    } finally { autoSubmit = false; }
    log(`${hms(Date.now())} ${badge} 取消を選択 → 送信`);
  }
  dupBox.querySelector('#prDupCancel').onclick = () => { const b = closeDup('cancel'); if (b) submitBadge(b); };
  dupBox.querySelector('#prDupMiss').onclick = () => { const b = closeDup('miss'); if (b) log(`${hms(Date.now())} ${b} 誤スキャン（打刻せず）`); render(); };

  // 同じバッジの続けての読み取り（スタンドに置いたスキャナーが、かざしている間にもう一度読んだもの）
  //  最後にスキャンしたバッジと時刻はPC内に保存するので、打刻で画面が読み込み直されたあとも効く
  //  スキャンから echoSec 秒まで（結果がまだ出ていなければ、出るまでずっと）。
  //  エラー・「打刻されていません」のときは解除するので、すぐにスキャンし直せる
  const isEcho = (badge) => {
    const sec = Number(cfg.echoSec) || 0, ls = GM_getValue('lastScan', null), now = Date.now();
    if (!sec || !badge || !ls || ls.badge !== badge) return false;
    if (now - ls.at < sec * 1000) return true;
    return !ls.done && now - ls.at < 15000;   // 結果待ちのまま15秒を超えたら解除（念のため）
  };
  function scanDone(badge, ok, kind, unconfirmed) {
    const ls = GM_getValue('lastScan', null);
    if (!ls || ls.badge !== badge) return;
    GM_setValue('lastScan', ok ? { ...ls, done: Date.now(), kind: kind || '', unconfirmed: !!unconfirmed } : null);
    stopWait();   // 結果が出た → 待ちの表示はやめて、結果の表示にする
  }
  // 読み捨てたときの表示：残りの秒数を数える
  //  ・まだ結果が出ていない → 「前のスキャンを処理しています　◯秒後にスキャンしてください」（0になったら「スキャンしてください」）
  //  ・もう打刻できている   → 「打刻済みです（出勤）　もう一度スキャンする必要はありません」（取消にならないように、スキャンを促さない）
  let waitIv = null;
  function stopWait() { clearInterval(waitIv); waitIv = null; }
  function showWait() {
    stopWait();
    const sec = Number(cfg.echoSec) || 0;
    const paint = () => {
      const ls = GM_getValue('lastScan', null);
      if (!ls) { stopWait(); return; }
      const left = Math.ceil((ls.at + sec * 1000 - Date.now()) / 1000);
      if (ls.done && ls.unconfirmed) {
        // Amazonの結果を確認できていない打刻：「打刻済み」とは言わない（v2.11.1）
        showBig('#b91c1c', '<div style="font-size:36px">打刻を確認できていません</div><div style="font-size:22px;font-weight:700">Amazonの「打刻をしました」が出ていなければ、もう一度スキャンしてください</div>' +
          (left > 0 ? `<div style="font-size:18px;font-weight:600;opacity:.95;margin-top:6px">あと${left}秒でスキャンできます</div>` : ''), 3000);
        stopWait(); return;
      }
      if (ls.done) {
        showBig('#15803d', `<div style="font-size:36px">打刻済みです${ls.kind ? '（' + escH(ls.kind) + '）' : ''}</div>` +
          (ls.seq ? `<div style="font-size:26px">この勤務で ${escH(ls.seq)} 回目</div>` : '') + `<div style="font-size:24px">もう一度スキャンする必要はありません</div>` +
          (left > 0 ? `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">同じバッジは あと${left}秒 読み取りません</div>` : ''), 3000);
        stopWait(); return;
      }
      if (left > 0) showBig('#1d4ed8', `<div style="font-size:28px">前のスキャンを処理しています</div><div style="font-size:44px;white-space:nowrap"><b style="font-size:60px">${left}</b> 秒後にスキャンしてください</div>`, 1500);
      else if (Date.now() - ls.at < 15000) showBig('#1d4ed8', '<div style="font-size:28px">前のスキャンを処理しています</div><div style="font-size:36px">画面の表示が出るまでお待ちください</div>', 1500);
      else { showBig('#1d4ed8', '<div style="font-size:44px">スキャンしてください</div>', 3000); stopWait(); }
    };
    paint();
    if (waitIv === null && !(GM_getValue('lastScan', null) || {}).done) waitIv = setInterval(paint, 250);
  }
  function dropEcho(input, badge) {
    if (input) setVal(input, '');
    log(`${hms(Date.now())} ${badge} 続けての読み取りを読み捨て（${Number(cfg.echoSec) || 0}秒以内の同じバッジ）`);
    showWait();
    render();
  }
  let blockBuf = '';
  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    const input = findInput();
    // 確認画面が出ている間：スキャンを受け付けない（ボタンで選ぶ）
    if (dupOpen()) {
      if (e.key.length === 1 || e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    // 前の人の処理中：次のスキャンを受け付けない
    if (busy()) {
      if (input && e.target !== input && e.target !== document.body) return;   // ほかの入力欄は邪魔しない
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopImmediatePropagation();
        const b = blockBuf.trim(); blockBuf = '';
        if (isEcho(b)) { dropEcho(input, b); return; }   // 処理中の人と同じバッジの二度読み → 何も出さない
        if (input) setVal(input, ''); warnBlocked(b); return;
      }
      if (e.key.length === 1) { blockBuf += e.key; e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    blockBuf = '';
    if (e.key !== 'Enter' || !input || e.target !== input) return;
    const badge = (input.value || '').trim();
    if (badge.length < 3) return;
    if (isEcho(badge)) { e.preventDefault(); e.stopImmediatePropagation(); dropEcho(input, badge); return; }   // 続けての読み取り → 打刻しない・確認も出さない
    const g = Number(cfg.dupGuardMin) || 0, prev = getRecent()[badge];
    if (g > 0 && prev && Date.now() - prev.at < g * 60000) {
      e.preventDefault(); e.stopImmediatePropagation();   // 打刻しない
      setVal(input, '');
      openDup(badge, prev);
      log(`${hms(Date.now())} ${badge} ${g}分以内の再スキャン → 確認（${hm(prev.at)} ${prev.kind || ''}済み）`);
      render();
    }
  }, true);

  // timeClock 画面を読み込み直す（location.reload は使わない）
  //  打刻のあとの画面はフォーム送信（POST）の結果なので、reload すると「フォームを再送信しますか」が出て、
  //  「再送信」を押すと前の人の打刻がもう一度送られてしまう（取消になる）。URLを開き直して、送信なしで読み込む
  function freshLoad() { location.replace(location.origin + location.pathname + location.search); }

  // ---------------- スキャンの検知 ----------------
  let lastEnterAt = 0;
  let unloading = false;   // Amazonが打刻を受け付けるとページが読み込み直される
  window.addEventListener('beforeunload', () => { unloading = true; });
  window.addEventListener('pagehide', () => { unloading = true; });
  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.key !== 'Enter') return;   // 取消の自動送信（submitBadge）はここを通さない
    const input = findInput();
    if (!input || e.target !== input) return;
    const badge = (input.value || '').trim();
    if (badge.length < 3) return;
    startScan(badge);
  }, true);
  function startScan(badge) {
    const at = Date.now();
    GM_setValue('lastScan', { badge, at, done: 0 });   // 続けての読み取りの判定用（画面の読み込み直しをまたいで使う）
    lastEnterAt = at;
    lock(cfg.lockMs || 5000);   // 結果が出るまで次のスキャンを受け付けない
    const before = textLines();   // Amazonが画面を変える前の状態
    const rec = { clientId: `${cfg.terminal || 'pc'}-${at}-${badge}`, badge, scannedAt: at, pending: true };
    upsertBox(rec);   // 先に保存（この直後に画面が切り替わっても失われない）
    render();

    (async () => {
      const errs = cfg.errorWords.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      let diff = '', amz = null, isErr = false, overlapped = false;
      while (Date.now() - at < cfg.watchMs) {
        await sleep(300);
        if (lastEnterAt !== at) { overlapped = true; break; }   // 次の人がスキャンした → 以降の表示は次の人の結果
        diff = [...textLines()].filter((l) => !before.has(l)).join(' / ');
        amz = parseAmazon(diff);
        if (amz) break;
        if (diff && errs.some((w) => diff.toLowerCase().includes(w))) { isErr = true; break; }
      }
      // 画面が反応しなかった（ページも変わらず、メッセージも出ず、バッジが入力欄に残ったまま）→ 打刻されていない
      const inp = findInput();
      if (!amz && !isErr && !overlapped && !unloading && !diff && inp && (inp.value || '').trim() === badge) {
        removeBox(rec.clientId);   // 打刻されていないので監視システムへは送らない
        notExecuted(badge, inp);
        return;
      }
      unlock();   // 結果が出た（または待ち時間が過ぎた）→ 次のスキャンを受け付ける
      const done = { clientId: rec.clientId, badge, scannedAt: at, message: cleanMsg(diff) };
      if (amz) Object.assign(done, { amzKind: amz.amzKind, amzLogin: amz.amzLogin, canceled: amz.canceled });
      else if (isErr) done.error = true;
      else done.message = overlapped ? '結果未確認（続けてスキャン）' : (done.message || '結果未確認（メッセージを読めず）');
      upsertBox(done);
      afterResult(badge, at, amz, isErr);
      flush();
    })();
  }
  // スキャンしたのに打刻されなかった → 知らせて、画面を読み込み直す（読み込み直した画面ならスキャンが効く）
  function notExecuted(badge, inp) {
    // 自動で画面を読み込み直すのはやめた（v2.8.2）：画面は触らず、知らせるだけ
    unlock();
    scanDone(badge, false);   // 打刻されていない → すぐにスキャンし直せるように
    if (inp) setVal(inp, '');
    showBig('#b91c1c', '<div style="font-size:40px">打刻されていません</div><div style="font-size:40px;white-space:nowrap">もう一度スキャンしてください</div>' +
      `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">バッジ …${escH(badge.slice(-4))}</div>`, 6000);
    beep('ng');
    log(`${hms(Date.now())} ${badge} 画面が反応せず打刻されていない`);
  }
  // 読み込み直した直後：「もう一度スキャンしてください」を出す
  (() => {
    const n = GM_getValue('notice', null);
    if (!n) return;
    GM_setValue('notice', null);
    if (Date.now() - n.at > 60000) return;
    setTimeout(() => {
      showBig('#b91c1c', '<div style="font-size:26px">前のスキャンは打刻されていません</div><div style="font-size:40px;white-space:nowrap">もう一度スキャンしてください</div>' +
        `<div style="font-size:16px;font-weight:600;opacity:.9;margin-top:6px">バッジ …${escH(String(n.badge).slice(-4))}</div>`, 8000);
      beep('ng');
    }, 300);
  })();

  // 結果を画面に大きく出し、二重読込の防止用に覚えておく
  function afterResult(badge, at, amz, isErr) {
    // Amazonの表示で確認できたときだけ「打刻済み」。確認できなかったものは「確認できていない」として覚える（v2.11.1）
    if (amz) scanDone(badge, true, !amz.canceled ? amz.amzKind : '');
    else if (isErr) scanDone(badge, false);   // エラー → すぐにスキャンし直せる
    else scanDone(badge, true, '', true);     // 結果不明 → 続けての読み取りは読み捨てるが、表示は赤
    if (amz && amz.canceled) forgetPunch(badge);
    else if (amz) rememberPunch(badge, amz.amzKind, at);
    showResult({ badge, at, kind: amz && amz.amzKind, login: amz && amz.amzLogin, canceled: amz && amz.canceled, error: isErr });
  }

  // ---------------- 表示パネル ----------------
  let lastError = '';
  const logs = GM_getValue('logs', []);
  function log(s) { logs.unshift(s); logs.length = Math.min(logs.length, 20); GM_setValue('logs', logs); }
  const hms = (ms) => new Date(ms).toLocaleTimeString('ja-JP');

  const panel = document.createElement('div');
  panel.setAttribute('data-pr-own', '1');
  panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:300px;background:#111827;color:#f9fafb;font:12px/1.5 "Segoe UI",Meiryo,sans-serif;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.35);overflow:hidden';
  panel.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 10px;background:#1f2937">
      <span id="prDot" style="width:10px;height:10px;border-radius:50%;background:#9ca3af"></span>
      <b style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" id="prTitle">打刻レポーター</b>
      <button id="prGuide" style="font-size:11px;padding:2px 8px;border:0;border-radius:4px;cursor:pointer;background:#facc15;color:#111827;font-weight:700">打刻説明を見る</button>
      <button id="prMin" style="font-size:11px;padding:2px 6px;border:0;border-radius:4px;cursor:pointer">_</button>
    </div>
    <div id="prBody" style="padding:6px 10px">
      <div id="prStatus"></div>
      <div id="prWake" style="color:#9ca3af">画面スリープ防止：準備中</div>
      <div id="prLog" style="margin-top:4px;max-height:110px;overflow:auto;color:#d1d5db;white-space:pre-wrap"></div>
    </div>`;
  document.body.appendChild(panel);
  const $p = (id) => panel.querySelector('#' + id);
  function render() {
    const n = getBox().length;
    let st, color;
    if (!configured()) {
      st = !cfg.terminal ? '未設定です。［設定］からこのPCの名前を入力してください'
        : '送信先・鍵が入っていません。管理画面の設定タブにあるURLからインストールし直してください';
      color = '#ef4444';
    }
    else if (lastError) { st = `送信できません（${lastError}）／未送信 ${n}件・次の打刻で再送`; color = '#ef4444'; }
    else if (n) { st = `送信待ち ${n}件`; color = '#3b82f6'; }
    else { st = '待機中（打刻したときだけ送信）'; color = '#22c55e'; }
    $p('prTitle').textContent = `打刻レポーター ${cfg.terminal || ''}`;
    $p('prStatus').textContent = st;
    $p('prDot').style.background = color;
    $p('prLog').textContent = logs.slice(0, 8).join('\n');
  }
  // 最小化の状態は保存する（ページが読み込み直されても最小化のまま）
  const applyMin = () => { $p('prBody').style.display = GM_getValue('minimized', false) ? 'none' : ''; };
  $p('prMin').onclick = () => { GM_setValue('minimized', !GM_getValue('minimized', false)); applyMin(); };
  applyMin();
  // 設定はPC名だけ（送信先・鍵はインストール時に埋め込み済み）
  function openSettings() {
    const name = prompt('このPCの名前を入力してください（例：HFO1-打刻1）', cfg.terminal);
    if (name === null || !name.trim()) { render(); return; }
    save('terminal', name.trim());
    lastError = '';
    render(); flush();
  }
  // 詳細設定（通常は不要）：鍵・送信先・減光
  function openAdvanced() {
    const t = prompt('トークン（空欄で配布時の鍵に戻す）', filled(cfg.token) ? cfg.token : '');
    if (t === null) return;
    save('token', t.trim() || DEF.token);
    const s = prompt('送信先URL（空欄で配布時の値に戻す）', filled(cfg.server) ? cfg.server : '');
    if (s !== null) save('server', s.trim() || DEF.server);
    const dm = prompt('無操作で画面を暗くするまでの分数（0で暗くしない）', String(cfg.dimMin));
    if (dm !== null && dm.trim() !== '' && !Number.isNaN(Number(dm))) save('dimMin', Math.max(0, Number(dm)));
    lastError = '';
    render(); flush();
  }
  // 設定は小窓には出さない（Tampermonkey のメニュー「打刻レポーター：PC名の設定」「詳細設定」から）
  GM_registerMenuCommand('打刻レポーター：PC名の設定', openSettings);
  GM_registerMenuCommand('打刻レポーター：詳細設定（トークン・送信先・減光）', openAdvanced);
  GM_registerMenuCommand('打刻レポーター：未送信を今すぐ送る', () => { lastError = ''; flush(); });
  GM_registerMenuCommand('打刻レポーター：関連タブを今すぐそろえる（足りないタブだけ開く）', () => openRelatedTabs());
  GM_registerMenuCommand('打刻レポーター：関連タブの自動オープン ON/OFF', () => {
    const on = !GM_getValue('autoTabs', false); GM_setValue('autoTabs', on);
    const u = tabUrls();
    alert(`関連タブの自動オープンを ${on ? 'ON' : 'OFF'} にしました\n\n` + TAB_KINDS.map((x) => `${x.name}：${u[x.k] || '（未登録：そのページを開いてメニューから登録）'}`).join('\n'));
  });

  // 足りない関連タブだけを後ろに開く（開いているかは各タブのこのスクリプトの知らせで判定）
  function openRelatedTabs() {
    if (Date.now() - GM_getValue('tabsOpenedAt', 0) < 30000) return;   // 開いた直後（読み込み中で知らせが来ていない）は重ねて開かない
    const urls = tabUrls();
    try {
      GM_getTabs((tabs) => {
        const open = new Set();
        for (const id in tabs) { const t = tabs[id]; if (t && t.kind) open.add(t.kind); }
        const miss = TAB_KINDS.filter((x) => urls[x.k] && !open.has(x.k));
        const noUrl = TAB_KINDS.filter((x) => !urls[x.k]).map((x) => x.name);
        if (miss.length) GM_setValue('tabsOpenedAt', Date.now());
        miss.forEach((x, i) => setTimeout(() => { try { GM_openInTab(urls[x.k], { active: false, insert: true }); } catch (e) {} }, i * 800));
        log(`${hms(Date.now())} 関連タブ：` + (miss.length ? miss.map((x) => x.name).join('・') + 'を開きました' : 'すべて開いています')
          + (noUrl.length ? `（未登録：${noUrl.join('・')}）` : ''));
        render();
      });
    } catch (e) { log(`${hms(Date.now())} 関連タブを確認できませんでした`); render(); }
  }


  // ---------------- 画面スリープ防止（Screen Wake Lock）＋ 無操作時の減光 ----------------
  // 旧・打刻端末画面（terminal.html）と同じ仕組み。通信は一切しない
  let wakeLock = null, noSleepVideo = null;
  const setWake = (t, ok) => { const el = $p('prWake'); el.textContent = '画面スリープ防止：' + t; el.style.color = ok ? '#86efac' : '#fbbf24'; };
  async function keepAwake() {
    if (document.visibilityState !== 'visible') return;
    if ('wakeLock' in navigator) {
      try {
        if (!wakeLock) {
          wakeLock = await navigator.wakeLock.request('screen');
          wakeLock.addEventListener('release', () => { wakeLock = null; setWake('一時解除（再取得します）', false); });
        }
        setWake('有効', true); return;
      } catch (e) { /* 失敗時は下の代替手段 */ }
    }
    // 代替：無音の極小動画をループ再生してスリープを防ぐ（Wake Lock非対応・拒否時。初回は画面操作が必要）
    try {
      if (!noSleepVideo) {
        noSleepVideo = document.createElement('video');
        noSleepVideo.setAttribute('playsinline', ''); noSleepVideo.muted = true; noSleepVideo.loop = true;
        noSleepVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
        noSleepVideo.src = 'data:video/mp4;base64,AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAAhmcmVlAAAAG21kYXQAAAGzABAHAAABthADAowdbb9/AAAC6W1vb3YAAABsbXZoZAAAAAB8JbCAfCWwgAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAIVdHJhawAAAFx0a2hkAAAAD3wlsIB8JbCAAAAAAQAAAAAAAAPoAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAgAAAAIAAAAAABsW1kaWEAAAAgbWRoZAAAAAB8JbCAfCWwgAAAA+gAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAAVxtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAEcc3RibAAAALhzdHNkAAAAAAAAAAEAAACobXA0dgAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAgACAASAAAAEgAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAAFJlc2RzAAAAAANEAAEABDwgEQAAAAADDUAAAAAABS0AAAGwAQAAAbWJEwAAAQAAAAEgAMSNiB9FAEQBFGMAAAGyTGF2YzUyLjg3LjQGAQIAAAAYc3R0cwAAAAAAAAABAAAAAQAAAAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAFHN0c3oAAAAAAAAAEwAAAAEAAAAUc3RjbwAAAAAAAAABAAAALAAAAGB1ZHRhAAAAWG1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAAK2lsc3QAAAAjqXRvbwAAABtkYXRhAAAAAQAAAABMYXZmNTIuNzguMw==';
        document.body.appendChild(noSleepVideo);
      }
      await noSleepVideo.play();
      setWake('有効（代替方式）', true);
    } catch (e) { setWake('画面をクリックすると有効になります', false); }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
  ['click', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { if (!wakeLock && !(noSleepVideo && !noSleepVideo.paused)) keepAwake(); }, true));
  setInterval(keepAwake, 60000);   // 何らかの理由で解除されても1分ごとに再取得
  keepAwake();

  // 無操作が続いたら画面を暗くする（スリープはしない。スキャン・クリック・マウス操作ですぐ元に戻る）
  // v2.9.0：時計だけの画面から、初めての人向けの「打刻のしかた」（イラスト入り）に変更。時計は右上に残す
  const svCss = document.createElement('style');
  svCss.textContent = '\n#prSv{position:fixed;inset:0;z-index:2147483647;display:none;flex-direction:column;pointer-events:none;box-sizing:border-box;padding:2.2vh 3vw;overflow:hidden;\n  background:radial-gradient(ellipse at 50% 0%,#16233d 0%,#0b1220 70%);color:#e5e7eb;font-family:"Segoe UI",Meiryo,"Hiragino Sans",sans-serif;line-height:normal;text-align:left}\n#prSv *{box-sizing:border-box}\n#prSv>*{animation:prSvDrift 120s ease-in-out infinite}\n@keyframes prSvDrift{0%{transform:translate(0,0)}25%{transform:translate(.6vw,.4vh)}50%{transform:translate(0,.8vh)}75%{transform:translate(-.6vw,.4vh)}100%{transform:translate(0,0)}}\n#prSv .t{display:flex;align-items:baseline;justify-content:space-between}\n#prSv .tt{font-size:3.6vh;font-weight:800;letter-spacing:.1em;color:#fff}\n#prSv .tt small{font-size:2vh;font-weight:600;color:#93a4c3;margin-left:1.2vw;letter-spacing:.04em}\n#prSv .ck{text-align:right;color:#cbd5e1}\n#prSv .ck b{display:block;font-size:5.4vh;font-weight:700;letter-spacing:.06em;color:#fff;line-height:1}\n#prSv .ck span{font-size:1.9vh;letter-spacing:.08em}\n#prSv .wk{margin:1.8vh 0 1.6vh;background:#1d4ed8;border-radius:1.6vh;padding:1.5vh 2vw;display:flex;align-items:center;gap:1.6vw;box-shadow:0 0 0 .4vh rgba(96,165,250,.35)}\n#prSv .wk .n{flex:none;width:6vh;height:6vh;border-radius:50%;background:#fff;color:#1d4ed8;font-size:3.2vh;font-weight:900;display:flex;align-items:center;justify-content:center}\n#prSv .wk p{margin:0;font-size:3vh;font-weight:800;color:#fff;line-height:1.35}\n#prSv .wk p small{display:block;font-size:2vh;font-weight:600;color:#dbeafe}\n#prSv .sp{flex:1;display:grid;grid-template-columns:1fr auto 1fr auto 1fr;gap:1.4vw;min-height:0}\n#prSv .st{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);border-radius:2vh;padding:1.8vh 1.4vw 1.6vh;display:flex;flex-direction:column;align-items:center;text-align:center;min-height:0}\n#prSv .st .no{font-size:2.2vh;font-weight:900;color:#0b1220;background:#facc15;border-radius:99px;padding:.3vh 1.4vw;margin-bottom:1vh}\n#prSv .st svg{width:100%;flex:1;min-height:0;max-height:30vh}\n#prSv .st h3{margin:1.2vh 0 .4vh;font-size:3vh;font-weight:800;color:#fff}\n#prSv .st p{margin:0;font-size:2vh;color:#b8c4d9;line-height:1.5}\n#prSv .aw{display:flex;align-items:center;color:#475a7d;font-size:5vh;font-weight:900}\n#prSv .fw{margin-top:1.8vh;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:2vh;padding:1.4vh 2vw}\n#prSv .fw h4{margin:0 0 1vh;font-size:2.2vh;color:#93a4c3;font-weight:700;letter-spacing:.06em}\n#prSv .fl{display:flex;align-items:center;gap:.8vw}\n#prSv .fl .p{flex:1;text-align:center;border-radius:1.2vh;padding:1vh .4vw;font-size:2.4vh;font-weight:800;color:#fff}\n#prSv .fl .p i{display:block;font-style:normal;font-size:1.6vh;font-weight:700;opacity:.85;margin-bottom:.2vh}\n#prSv .fl .in{background:#15803d} #prSv .fl .br{background:#b45309} #prSv .fl .re{background:#0f766e} #prSv .fl .out{background:#1e40af}\n#prSv .fl .ar{color:#475a7d;font-size:2.6vh;font-weight:900}\n#prSv .fl .p.hl{box-shadow:0 0 0 .5vh #facc15}\n#prSv .fw .nt{margin-top:1vh;font-size:1.8vh;color:#93a4c3}\n#prSv .fw .nt b{color:#e5e7eb}\n#prSv .ft{margin-top:1.4vh;display:flex;gap:2vw;justify-content:center;font-size:2vh;color:#fca5a5;font-weight:700}\n#prSv .ft span::before{content:"×";margin-right:.5vw;color:#f87171}\n@keyframes prSvBeam{0%,100%{opacity:.25}50%{opacity:1}}\n#prSv .beam{animation:prSvBeam 1.6s ease-in-out infinite}\n@keyframes prSvPop{0%,60%{transform:scale(.92);opacity:.5}75%,100%{transform:scale(1);opacity:1}}\n#prSv .pop{transform-origin:center;transform-box:fill-box;animation:prSvPop 3s ease-out infinite}\n';
  document.head.appendChild(svCss);
  const dim = document.createElement('div');
  dim.id = 'prSv';
  dim.innerHTML = `<div class="t"><div class="tt">打刻のしかた<small>はじめての方へ</small></div><div class="ck"><b id="dimClock">--:--</b><span id="dimDate"></span></div></div>
<div class="wk"><div class="n">!</div><p>この画面のときは、スキャンを2回してください<small>1回目で画面が元に戻ります（打刻はされません）。続けてもう一度スキャンすると打刻されます</small></p></div>
<div class="sp">
<div class="st"><div class="no">1</div><svg viewBox="0 0 260 180"><g transform="translate(18,40) rotate(-8)"><rect x="0" y="0" width="104" height="132" rx="10" fill="#f8fafc"/><rect x="0" y="0" width="104" height="26" rx="10" fill="#2563eb"/><rect x="0" y="16" width="104" height="10" fill="#2563eb"/><circle cx="52" cy="56" r="17" fill="#cbd5e1"/><rect x="30" y="76" width="44" height="22" rx="11" fill="#cbd5e1"/><g fill="#111827"><rect x="16" y="106" width="3" height="18"/><rect x="22" y="106" width="2" height="18"/><rect x="27" y="106" width="4" height="18"/><rect x="34" y="106" width="2" height="18"/><rect x="39" y="106" width="3" height="18"/><rect x="45" y="106" width="2" height="18"/><rect x="50" y="106" width="4" height="18"/><rect x="57" y="106" width="2" height="18"/><rect x="62" y="106" width="3" height="18"/><rect x="68" y="106" width="2" height="18"/><rect x="73" y="106" width="4" height="18"/><rect x="80" y="106" width="2" height="18"/><rect x="85" y="106" width="3" height="18"/></g></g><path class="beam" d="M178 92 L84 128 L92 146 Z" fill="#ef4444" opacity=".7"/><line class="beam" x1="70" y1="132" x2="108" y2="146" stroke="#f87171" stroke-width="3"/><g transform="translate(170,52)"><path d="M0 30 Q0 10 20 10 L70 10 Q84 10 84 24 L84 40 Q84 54 70 54 L44 54 L56 118 Q58 128 46 128 L34 128 Q26 128 24 120 L14 60 Q0 56 0 40 Z" fill="#334155" stroke="#64748b" stroke-width="2"/><rect x="-4" y="26" width="10" height="20" rx="3" fill="#ef4444"/></g></svg><h3>バッジをスキャン</h3><p>バーコードに赤い光を当てます</p></div>
<div class="aw">›</div>
<div class="st"><div class="no">2</div><svg viewBox="0 0 260 180"><rect x="30" y="14" width="200" height="128" rx="10" fill="#1f2937" stroke="#64748b" stroke-width="3"/><rect x="112" y="142" width="36" height="16" fill="#475569"/><rect x="86" y="156" width="88" height="10" rx="5" fill="#475569"/><g class="pop"><rect x="48" y="34" width="164" height="88" rx="10" fill="#16a34a"/><circle cx="82" cy="78" r="20" fill="#fff"/><path d="M72 78 l7 8 l14 -16" fill="none" stroke="#16a34a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><rect x="112" y="62" width="84" height="12" rx="6" fill="#dcfce7"/><rect x="112" y="82" width="60" height="10" rx="5" fill="#bbf7d0"/></g></svg><h3>緑の表示が出たらOK</h3><p>「正しくスキャンされました」と出るまで<br>次の人は待ちます</p></div>
<div class="aw">›</div>
<div class="st"><div class="no">3</div><svg viewBox="0 0 260 180"><rect x="30" y="14" width="200" height="128" rx="10" fill="#1f2937" stroke="#64748b" stroke-width="3"/><rect x="112" y="142" width="36" height="16" fill="#475569"/><rect x="86" y="156" width="88" height="10" rx="5" fill="#475569"/><rect x="48" y="34" width="164" height="88" rx="10" fill="#dc2626"/><circle cx="82" cy="78" r="20" fill="#fff"/><rect x="79" y="64" width="6" height="18" rx="3" fill="#dc2626"/><circle cx="82" cy="89" r="3.5" fill="#dc2626"/><rect x="112" y="62" width="84" height="12" rx="6" fill="#fee2e2"/><rect x="112" y="82" width="60" height="10" rx="5" fill="#fecaca"/></svg><h3>赤・青の表示が出たら</h3><p>書いてあるとおりに操作します<br>分からないときは管理者へ</p></div>
</div>
<div class="fw"><h4>1日の打刻の順番（そのつどスキャン）</h4><div class="fl"><div class="p in"><i>来たとき</i>出勤</div><div class="ar">›</div><div class="p br"><i>休憩に入る</i>休憩入</div><div class="ar">›</div><div class="p re"><i>休憩から戻る</i>作業再開</div><div class="ar">›</div><div class="p br"><i>2回目の休憩</i>休憩入</div><div class="ar">›</div><div class="p re"><i>休憩から戻る</i>作業再開</div><div class="ar">›</div><div class="p out"><i>帰るとき</i>退勤</div></div>
<div class="nt">休憩が1回の日は <b>4回</b>、休憩なしの短い勤務は <b>出勤・退勤の2回</b>。退勤のあとは、無線管理でIDカード・機器を返却してください。</div></div>
<div class="ft"><span>同じバッジを続けて2回スキャンしない</span><span>ほかの人のバッジでスキャンしない</span></div>`;
  document.body.appendChild(dim);
  // 無操作の開始時刻は読み込み直しをまたいで引き継ぐ（定期の読み込み直しで暗い画面が解けないように）
  let lastAct = GM_getValue('lastAct', Date.now());
  // 「打刻説明を見る」で開いた説明画面（10分たったときと同じ画面）。スキャン・クリック・キーで閉じる（マウスを動かしただけでは閉じない）
  let guideOpen = false, guideAt = 0;
  const wakeUp = (e) => {
    if (guideOpen && e && e.type === 'mousemove') return;
    if (guideOpen && e && e.type === 'click' && Date.now() - guideAt < 400) return;   // 開いたときのクリック
    guideOpen = false;
    const now = Date.now();
    if (now - lastAct > 10000) GM_setValue('lastAct', now);   // 保存は10秒に1回まで
    lastAct = now; dim.style.display = 'none';
  };
  ['keydown', 'click', 'mousemove', 'touchstart'].forEach((ev) => document.addEventListener(ev, wakeUp, true));

  // 簡易スクリーンセーバー中のスキャン：画面の復帰だけにして、バッジは入力しない（Enterまで読み捨てる）
  //  window で先に受けるので、Amazonの画面にも、このスクリプトの打刻処理にも届かない
  let waking = false, wakeT = null;
  const dimShown = () => dim.style.display === 'flex';
  let wokeAt = 0;
  function wokeByScan() {
    if (Date.now() - wokeAt < 500) return;
    wokeAt = Date.now(); clearTimeout(wakeT);
    setTimeout(() => { waking = false; }, 250);   // Enterのkeyupまで読み捨ててから、通常のスキャンに戻す
    const input = findInput();
    if (input) { setVal(input, ''); input.focus(); }
    showBig('#1d4ed8', '<div style="font-size:28px">画面が復帰しました</div><div style="font-size:40px;white-space:nowrap">もう一度スキャンしてください</div>', 4000);
    beep('ok');
    log(`${hms(Date.now())} スクリーンセーバーから復帰（このスキャンは打刻せず）`);
  }
  ['keydown', 'keypress', 'keyup'].forEach((ev) => window.addEventListener(ev, (e) => {
    if (!e.isTrusted) return;
    if (ev === 'keydown' && dimShown() && !waking) {
      waking = true; wakeUp();
      clearTimeout(wakeT); wakeT = setTimeout(wokeByScan, 1500);   // Enterが来なくても（手でキーを押しただけでも）1.5秒で復帰扱い
    }
    if (!waking) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (ev === 'keydown' && e.key === 'Enter') wokeByScan();
  }, true));
  // 無操作が続いたら timeClock 画面を読み込み直す（打刻の処理中・確認中・送信待ちがあるときはしない）
  setInterval(() => {
    const m = Number(cfg.idleReloadMin) || 0, now = Date.now();
    if (!m || now - lastAct < m * 60000 || now - GM_getValue('lastReload', 0) < m * 60000) return;
    if (busy() || dupOpen() || getBox().some((x) => x.pending)) return;
    GM_setValue('lastAct', lastAct);
    GM_setValue('lastReload', now);
    freshLoad();
  }, 30000);
  setTimeout(() => dimTick(), 0);
  setInterval(dimTick, 5000);
  $p('prGuide').onclick = (e) => { e.stopPropagation(); guideOpen = true; guideAt = Date.now(); dimTick(); };
  // 打刻の順番の札を1つずつ光らせる（説明画面が出ているときだけ）
  let flK = 0;
  setInterval(() => {
    if (!dimShown()) return;
    const ps = dim.querySelectorAll('.fl .p');
    flK = (flK + 1) % (ps.length || 1);
    ps.forEach((p, i) => p.classList.toggle('hl', i === flK));
  }, 1500);
  function dimTick() {
    const idle = guideOpen || (cfg.dimMin > 0 && Date.now() - lastAct > cfg.dimMin * 60000);
    dim.style.display = idle ? 'flex' : 'none';
    if (idle) {
      const d = new Date();
      dim.querySelector('#dimDate').textContent = d.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
      dim.querySelector('#dimClock').textContent = d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    }
  }

  // ページ読み込み直後：直前の打刻（結果待ちのまま画面が切り替わったもの）の結果を、新しい画面から読み取る
  async function resolveAfterReload() {
    const box = getBox();
    const pend = box.filter((x) => x.pending);
    if (!pend.length) { unlock(); return; }
    const latest = pend.reduce((a, b) => (a.scannedAt > b.scannedAt ? a : b));
    // 最新の1件だけ、読み込み後の画面に出ているメッセージを最大7秒読む（30秒以上前の打刻は対象外）
    let amz = null, msg = '';
    if (Date.now() - latest.scannedAt < 30000) {
      // 画面全体にはもともとの文言もあるため、ここではAmazonの打刻メッセージだけを読む（エラー判定はしない）
      const t0 = Date.now();
      while (Date.now() - t0 < cfg.watchMs) {
        const txt = [...textLines()].join(' / ');
        amz = parseAmazon(txt);
        if (amz) { msg = cleanMsg((txt.match(/[^/]*(打刻をしました|打刻がキャンセルされました)[^/]*/) || [txt])[0]); break; }
        if (lastEnterAt > latest.scannedAt) break;   // 読み取り中に次のスキャンがあった
        await sleep(300);
      }
    }
    unlock();   // 読み込み後の画面で結果を読めた（または待ち時間が過ぎた）→ 次のスキャンを受け付ける
    for (const rec of pend) {
      const done = { clientId: rec.clientId, badge: rec.badge, scannedAt: rec.scannedAt };
      if (rec === latest && amz) Object.assign(done, { amzKind: amz.amzKind, amzLogin: amz.amzLogin, canceled: amz.canceled, message: msg });
      if (rec === latest && Date.now() - rec.scannedAt < 30000) afterResult(rec.badge, rec.scannedAt, amz, false);
      else done.message = '結果未確認（画面が切り替わった）';
      upsertBox(done);
    }
  }

  render();
  if (!cfg.terminal) setTimeout(openSettings, 800);   // 初回はPC名だけ聞く
  resolveAfterReload().finally(flush);   // 直前の打刻を確定 → 未送信（通信エラーで残った分も含む）を送る
  // v2.10.0：このタブで初めて timeClock を開いたときだけ関連タブを確認（打刻ごとの読み込み直し・同じタブでの再ログインでは確認しない）
  if (GM_getValue('autoTabs', false) && typeof HFO1 === 'undefined') {   // HFO1：関連タブはマスターPCの見守りが開くので、ここでは開かない
    let first = false;
    try { first = !sessionStorage.getItem('prTabsChecked'); sessionStorage.setItem('prTabsChecked', '1'); } catch (e) {}
    if (first) setTimeout(openRelatedTabs, 5000);   // 他のタブの読み込み（開いている知らせ）を少し待ってから確認
  }
  window.addEventListener('online', () => { lastError = ''; flush(); });
})();