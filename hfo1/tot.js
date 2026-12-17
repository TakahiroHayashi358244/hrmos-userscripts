// HFO1 マスターPC 本体：Time Off Task Alert（ToT）（元の版 1.7）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

(function () {
    'use strict';

    // ===== 設定 =====
    const CONFIG = {
        pollMinutes: 5,             // 確認間隔（分）。短くしすぎない
        thresholdMinutes: 0,        // Time Off Task の分数（Total Time - Time On Task）がこの値以上で警告。0 なら100%未満はすべて警告
        alertExistingOnStart: false,// その日の初回確認時点で既に該当している人も通知するか
        dayBoundaryHour: 6,         // 検知済み記録を切り替える時刻
        managerFilter: null,        // 例: /Kishigami/ とすると該当マネージャーの配下だけ警告
        desktopNotify: true,
        sound: true,                // パネルの「音を有効化」を押したあとに鳴る

        // Slack 通知（Webhook URL は Tampermonkey のメニュー「Slack Webhook URL を設定」で登録する）
        slack: {
            enabled: true,
            nameFormat: 'full',     // 'full' = 姓,名 / 'surname' = 姓のみ
            includeEmployeeId: false, // 従業員IDも載せるか
            intervalMinutes: 15,    // 送信後、次に送信するまでの最短間隔（分）。その間の新規・増加はまとめて次回に送る
            remindWhileActive: true,// 送信後も該当者が残っていれば、間隔ごとに現在の一覧を再送する
            richFormat: true,       // Block Kit で整形して送る（false なら文字だけ）
            maxDetailItems: 10,     // 「発生」を1件ずつ詳しく出す上限
        },

        // 間接打刻管理への連携（URL と連携キーは Tampermonkey のメニュー「間接打刻管理への連携を設定」で登録する）
        indirect: {
            enabled: true,
            defaultUrl: 'https://indirect-relay-hfo1.takahiro884.workers.dev',
            learnPerPoll: 15,       // 1回の確認で個人ページを読む上限（Employee ID → バッジ・ログイン名の対応を覚える。一度覚えた人は読まない）
            learnGapMs: 1500,       // 個人ページを読む間隔（ミリ秒）
            // v1.4：リレーを通らずにキオスクで直接打った間接打刻を、個人ページ（timeDetails）から読んで送る
            //  読む人は間接打刻管理が選ぶ（On Task が増えているのに、ダイレクト作業でもリレーの間接打刻でも説明できない人。1回の確認で最大6名）
            detail: true,           // Tampermonkey メニュー「リレー外の間接打刻の確認 ON/OFF」でも切り替えられる
            detailGapMs: 2000,      // 個人ページを読む間隔（ミリ秒）
            detailFrameWaitMs: 20000, // 表を画面の描画で作るページだった場合に、隠し画面での読み込みを待つ最大時間
        },
    };

    // レポートの列見出し
    const HEADERS = {
        id: /^employee id/i,
        name: /^employee name/i,
        manager: /^manager/i,
        onTask: /^time on task/i,
        total: /^total time/i,
        percent: /^percent time on task/i,
    };

    const warehouseId = new URLSearchParams(location.search).get('warehouseId') || 'unknown';

    // ===== v1.5：レポートの日付を当日に合わせる =====
    //  ブックマーク・開いたままのページが前の日付だと、毎回その日のデータを読んでしまう（今日の On Task が送られない）
    //  URL の日付（2026/09/18・2026-09-18・09/18/2026 など、書き方はそのまま）を今日に書き換えて開き直す。日付が変わったときも同じ
    //  過去の日を見たいときは、Tampermonkey メニュー「日付を自動で当日に合わせる ON/OFF」で OFF にする
    const AUTO_DATE_KEY = 'autoToday';
    const AUTO_DATE_GUARD = 'totAlert:dateFix';
    function todayUrl() {
        const u = new URL(location.href);
        const span = (u.searchParams.get('spanType') || 'Day').toLowerCase();
        if (span !== 'day') return null;   // 週・月などは触らない
        const d = new Date(), y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0');
        let found = false, changed = false;
        for (const [k, v] of [...u.searchParams.entries()]) {
            let nv = v.replace(/\b\d{4}([-\/])\d{1,2}\1\d{1,2}\b/g, (_, sep) => { found = true; return y + sep + m + sep + dd; })
                      .replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, () => { found = true; return m + '/' + dd + '/' + y; });
            if (/^\d{8}$/.test(v) && /^20\d{6}$/.test(v)) { found = true; nv = '' + y + m + dd; }
            if (nv !== v) { u.searchParams.set(k, nv); changed = true; }
        }
        return !found ? '' : changed ? u.href : location.href;   // 当日なら URL の書き方は変えない
    }
    // 当日でなければ開き直す（1分以内に同じ書き換えを繰り返さない）。開き直すときは true
    function ensureToday() {
        if (!GM_getValue(AUTO_DATE_KEY, true)) return false;
        const want = todayUrl();
        if (!want || want === location.href) return false;
        const last = JSON.parse(sessionStorage.getItem(AUTO_DATE_GUARD) || '{}');
        if (last.url === want && Date.now() - last.at < 60000) return false;   // 書き換えても日付が変わらないページ
        sessionStorage.setItem(AUTO_DATE_GUARD, JSON.stringify({ url: want, at: Date.now() }));
        location.replace(want);
        return true;
    }
    GM_registerMenuCommand('日付を自動で当日に合わせる ON/OFF', () => {
        const on = !GM_getValue(AUTO_DATE_KEY, true);
        GM_setValue(AUTO_DATE_KEY, on);
        alert('レポートの日付を自動で当日に合わせる：' + (on ? 'ON' : 'OFF') + (on ? '' : '\n（過去の日を見ている間は、間接打刻管理への送信と通知も止まります）'));
        if (on) ensureToday();
    });
    if (ensureToday()) return;
    const MODE_KEY = 'totAlert:mode';
    const PAUSE_KEY = 'totAlert:paused';
    const UNSEEN_KEY = 'totAlert:unseen';
    const LAST_RELOAD_KEY = 'totAlert:lastReload';

    // ページの再読み込みで解決する取得エラー（ログインの再確認など）
    class NeedReload extends Error {}

    // ===== 保存 =====
    function shiftDateKey() {
        const d = new Date(Date.now() - CONFIG.dayBoundaryHour * 3600 * 1000);
        return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    }

    function stateKey() {
        return 'totAlert:' + warehouseId + ':' + shiftDateKey();
    }

    function loadState() {
        try {
            const s = JSON.parse(localStorage.getItem(stateKey()) || 'null');
            if (s && s.notified) return s;
        } catch (e) { /* 破損時は作り直す */ }
        return { initialized: false, notified: {} };
    }

    function saveState(s) {
        try {
            localStorage.setItem(stateKey(), JSON.stringify(s));
        } catch (e) {
            console.warn('[TOT Alert] 保存に失敗', e);
        }
    }

    // ===== 修正作業リスト =====
    function workKey() {
        return 'totAlert:work:' + warehouseId + ':' + shiftDateKey();
    }

    function loadWork() {
        try {
            const w = JSON.parse(localStorage.getItem(workKey()) || 'null');
            if (w && Array.isArray(w.items)) return w;
        } catch (e) { /* 作り直す */ }
        return { active: false, items: [] };
    }

    function saveWork(w) {
        try {
            localStorage.setItem(workKey(), JSON.stringify(w));
        } catch (e) {
            console.warn('[TOT Alert] 作業リストの保存に失敗', e);
        }
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ===== 表の解析 =====
    function findTable(doc) {
        for (const table of doc.querySelectorAll('table')) {
            if (table.closest('[data-tot-alert]')) continue;
            const headerRow = table.querySelector('thead tr') || table.querySelector('tr');
            if (!headerRow) continue;
            const headers = [...headerRow.children].map(c => c.textContent.replace(/\s+/g, ' ').trim());
            const cols = {};
            for (const [k, re] of Object.entries(HEADERS)) {
                cols[k] = headers.findIndex(h => re.test(h));
            }
            if (cols.id >= 0 && cols.onTask >= 0 && cols.total >= 0) {
                const rows = [...table.querySelectorAll('tr')].filter(tr => tr !== headerRow && tr.querySelector('td'));
                return { cols, rows };
            }
        }
        return null;
    }

    function parseEmployees(found) {
        const { cols, rows } = found;
        const list = [];
        for (const tr of rows) {
            const cells = [...tr.children];
            const text = i => (i >= 0 && cells[i] ? cells[i].textContent.trim() : '');

            const id = text(cols.id);
            if (!/^\d+$/.test(id)) continue; // 「Total Time」の合計行などを除外

            const onTask = parseFloat(text(cols.onTask));
            const total = parseFloat(text(cols.total));
            if (isNaN(onTask) || isNaN(total)) continue;

            let pct = parseFloat(text(cols.percent));
            if (isNaN(pct)) pct = total > 0 ? (onTask / total) * 100 : 100;

            const a = cells[cols.id].querySelector('a');
            list.push({
                id,
                name: text(cols.name),
                manager: text(cols.manager),
                onTask,
                total,
                pct,
                // レポートの時間は「時間」単位なので分に換算（0.01時間 = 約0.6分の精度）
                totMin: Math.max(0, Math.round((total - onTask) * 600) / 10),
                href: a ? new URL(a.getAttribute('href'), location.href).href : '',
            });
        }
        return list;
    }

    // ===== 取得 =====
    async function waitForTable(timeoutMs) {
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
            if (findTable(document)) return true;
            await new Promise(r => setTimeout(r, 500));
        }
        return false;
    }

    async function getReport() {
        if (sessionStorage.getItem(MODE_KEY) === 'reload') {
            await waitForTable(15000);
            return findTable(document);
        }

        let res;
        try {
            // redirect: 'manual' にして、ログイン画面などへの転送をエラーではなく検知できるようにする
            res = await fetch(location.href, { credentials: 'include', cache: 'no-store', redirect: 'manual' });
        } catch (e) {
            throw new NeedReload('通信エラー（' + e.message + '）');
        }
        if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
            throw new NeedReload('ログインの再確認が必要');
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        const found = findTable(doc);
        if (found) return found;

        // 取得したHTMLに表がない（画面側のJSで表を描画している）場合は、ページ再読み込み方式に切り替える
        if (await waitForTable(5000)) {
            sessionStorage.setItem(MODE_KEY, 'reload');
            console.log('[TOT Alert] 再読み込み方式に切り替えました');
            return findTable(document);
        }
        return null;
    }

    // ===== 通知 =====
    let audioCtx = null;

    function beep() {
        if (!CONFIG.sound || !audioCtx) return;
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.frequency.value = 880;
        g.gain.value = 0.2;
        o.connect(g);
        g.connect(audioCtx.destination);
        o.start();
        o.stop(audioCtx.currentTime + 0.4);
    }

    function notify(alerts) {
        const lines = alerts.slice(0, 5).map(a =>
            a.name + '（' + a.id + '）Time Off Task ' + a.totMin + '分 / ' + a.pct + '%');
        const more = alerts.length > 5 ? '\n他 ' + (alerts.length - 5) + ' 名' : '';

        if (CONFIG.desktopNotify && typeof GM_notification === 'function') {
            GM_notification({
                title: 'Time Off Task ' + warehouseId + '（' + alerts.length + '名）',
                text: lines.join('\n') + more,
                onclick: () => window.focus(),
            });
        }
        beep();
        setUnseen(getUnseen() + alerts.length);
    }

    // ===== Slack =====
    const WEBHOOK_KEY = 'slackWebhook';

    function slackEscape(t) {
        return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function slackName(a) {
        let name = a.name;
        if (CONFIG.slack.nameFormat === 'surname') name = name.split(',')[0];
        if (CONFIG.slack.includeEmployeeId) name += '（' + a.id + '）';
        return name;
    }

    function postSlack(payload, onDone) {
        const url = GM_getValue(WEBHOOK_KEY, '');
        if (!url) {
            onDone && onDone(false, 'Webhook URL が未設定です');
            return;
        }
        const body = typeof payload === 'string' ? { text: payload } : payload;
        GM_xmlhttpRequest({
            method: 'POST',
            url,
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(body),
            timeout: 15000,
            onload: r => onDone && onDone(r.status === 200, 'HTTP ' + r.status + ' ' + (r.responseText || '')),
            onerror: () => onDone && onDone(false, '通信エラー'),
            ontimeout: () => onDone && onDone(false, 'タイムアウト'),
        });
    }

    // 送信間隔の管理（ページを再読み込みしても保持する）
    const SLACK_STATE_KEY = 'totAlert:slack:' + warehouseId;

    function loadSlackState() {
        try {
            const st = JSON.parse(localStorage.getItem(SLACK_STATE_KEY) || 'null');
            if (st && Array.isArray(st.pending)) return st;
        } catch (e) { /* 作り直す */ }
        return { lastSent: 0, pending: [], reminding: false };
    }

    function saveSlackState(st) {
        try {
            localStorage.setItem(SLACK_STATE_KEY, JSON.stringify(st));
        } catch (e) {
            console.warn('[TOT Alert] Slack状態の保存に失敗', e);
        }
    }

    function fmtTime(ms) {
        return new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    }

    function slackLine(a) {
        return '・' + slackEscape(slackName(a)) + '　Time Off Task ' + a.totMin + '分（On Task ' + a.pct + '%）';
    }

    const nameLink = a => (a.href ? '<' + a.href + '|' + slackEscape(slackName(a)) + '>' : slackEscape(slackName(a)));

    // スマホで読みやすいよう、1名を3行に分けて出す
    function detailBlock(a) {
        return {
            type: 'section',
            text: {
                type: 'mrkdwn',
                text: ['*' + nameLink(a) + '*',
                       'Time Off Task ' + a.totMin + '分　On Task ' + a.pct + '%',
                       '※ 打刻はあるが作業に紐づいていない時間があります'].join('\n'),
            },
        };
    }

    function buildPayload(pending, cont, time, total) {
        const fallback = '【Time Off Task】' + warehouseId + '　' + time + '　該当 ' + total + '名';
        if (!CONFIG.slack.richFormat) {
            const lines = [];
            if (pending.length) {
                lines.push('＜Time Off Task 発生＞　すぐに確認してください！');
                pending.forEach(a => lines.push(slackLine(a)));
            }
            if (cont.length) {
                lines.push('＜継続中＞');
                cont.forEach(a => lines.push(slackLine(a)));
            }
            return { text: fallback + '\n' + lines.join('\n') };
        }

        const blocks = [
            { type: 'header', text: { type: 'plain_text', text: 'Time Off Task　' + warehouseId, emoji: false } },
            { type: 'context', elements: [{ type: 'mrkdwn', text: time + '　該当 ' + total + '名（発生 ' + pending.length + ' / 継続中 ' + cont.length + '）' }] },
        ];

        if (pending.length) {
            blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '*発生　すぐに確認してください*' } });
            pending.slice(0, CONFIG.slack.maxDetailItems).forEach(a => blocks.push(detailBlock(a)));
            if (pending.length > CONFIG.slack.maxDetailItems) {
                blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '他 ' + (pending.length - CONFIG.slack.maxDetailItems) + ' 名' }] });
            }
        }

        if (cont.length) {
            blocks.push({ type: 'divider' });
            const lines = cont.slice(0, 20).map(a => '• ' + nameLink(a) + '　' + a.totMin + '分（' + a.pct + '%）');
            if (cont.length > 20) lines.push('• 他 ' + (cont.length - 20) + ' 名');
            blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '*継続中*\n' + lines.join('\n') } });
        }

        return { text: fallback, blocks };
    }

    let slackSending = false;

    // 毎回の確認後に呼ぶ。alerts = 今回TOTが発生した人、activeList = 現在TOTがあり警告対象の人
    function processSlack(alerts, activeList, time) {
        if (!CONFIG.slack.enabled || !GM_getValue(WEBHOOK_KEY, '') || slackSending) return;

        const st = loadSlackState();
        const activeIds = new Set(activeList.map(e => e.id));

        // 保留分に今回の新規・増加を追加（同じ人は最新の値で上書き）
        for (const a of alerts) {
            const i = st.pending.findIndex(p => p.id === a.id);
            const item = { id: a.id, name: a.name };
            if (i >= 0) {
                st.pending[i] = item;
            } else {
                st.pending.push(item);
            }
        }
        // 送信前にTOTが修正された人は保留から外す
        st.pending = st.pending.filter(p => activeIds.has(p.id));
        if (activeList.length === 0) st.reminding = false;

        const intervalMs = CONFIG.slack.intervalMinutes * 60 * 1000;
        // 確認間隔のずれで1回分遅れないよう、1分の余裕を持たせる
        const due = st.lastSent === 0 || Date.now() - st.lastSent >= intervalMs - 60 * 1000;
        const hasPending = st.pending.length > 0;
        const needRemind = CONFIG.slack.remindWhileActive && st.reminding && activeList.length > 0;

        if (!due) {
            saveSlackState(st);
            const next = fmtTime(st.lastSent + intervalMs);
            if (hasPending || needRemind) {
                setSlackStatus('Slack: 次回送信 ' + next + ' 頃' + (hasPending ? '（発生 ' + st.pending.length + '名を保留中）' : ''), false);
            } else {
                setSlackStatus('Slack: 送信待ちなし', false);
            }
            return;
        }
        if (!hasPending && !needRemind) {
            saveSlackState(st);
            setSlackStatus('Slack: 送信待ちなし', false);
            return;
        }

        const byId = new Map(activeList.map(e => [e.id, e]));
        const pendingItems = st.pending.map(p => byId.get(p.id)).filter(Boolean);
        const pendingIds = new Set(st.pending.map(p => p.id));
        const continuing = (needRemind || hasPending) ? activeList.filter(e => !pendingIds.has(e.id)) : [];
        const payload = buildPayload(pendingItems, continuing, time, activeList.length);

        const sentCount = st.pending.length;
        saveSlackState(st);
        slackSending = true;
        postSlack(payload, (ok, detail) => {
            slackSending = false;
            const cur = loadSlackState();
            if (ok) {
                const sentIds = new Set(st.pending.map(p => p.id));
                cur.pending = cur.pending.filter(p => !sentIds.has(p.id));
                cur.lastSent = Date.now();
                cur.reminding = true;
                saveSlackState(cur);
                setSlackStatus(time + ' Slack送信済み（発生 ' + sentCount + '名 / 該当 ' + activeList.length + '名）　次回 ' + fmtTime(cur.lastSent + intervalMs) + ' 以降', false);
            } else {
                // 失敗時は保留を残し、次の確認で再送する
                setSlackStatus(time + ' Slack送信失敗: ' + detail + '（次の確認で再送）', true);
                console.error('[TOT Alert] Slack送信失敗', detail);
            }
        });
    }

    GM_registerMenuCommand('Slack Webhook URL を設定', () => {
        const current = GM_getValue(WEBHOOK_KEY, '');
        const input = prompt('Slack の Incoming Webhook URL を入力してください（空欄で解除）', current);
        if (input === null) return;
        const v = input.trim();
        if (v && !/^https:\/\/hooks\.slack\.com\/services\//.test(v)) {
            alert('https://hooks.slack.com/services/ で始まる URL を入力してください');
            return;
        }
        GM_setValue(WEBHOOK_KEY, v);
        setSlackStatus(v ? 'Slack: 設定済み' : 'Slack: 未設定', false);
    });

    GM_registerMenuCommand('Slack にテスト送信', () => {
        postSlack('【Time Off Task Alert】' + warehouseId + ' テスト送信です', (ok, detail) => {
            alert(ok ? 'テスト送信に成功しました' : 'テスト送信に失敗しました: ' + detail);
        });
    });

    // ===== 間接打刻管理への連携 =====
    // 確認のたびに全員の On Task・勤務時間を送る。出勤者だけに絞るのは間接打刻管理側で行う
    const INDIRECT_URL_KEY = 'indirectUrl';
    const INDIRECT_KEY_KEY = 'indirectKey';
    let indirectSending = false;

    // FCLM の Employee ID と、社員証のバッジ・ログイン名の対応（個人ページから覚えて、このPCに保存）
    const IDMAP_KEY = 'fclmIdMap';
    function loadIdMap() {
        try { return JSON.parse(GM_getValue(IDMAP_KEY, '{}')) || {}; } catch (e) { return {}; }
    }
    function readEmpInfo(doc) {
        const out = { badge: '', login: '' };
        for (const el of doc.querySelectorAll('td, th, dt, dd, span, div, label, b, strong, p')) {
            if (el.children.length) continue;
            const t = el.textContent.replace(/\s+/g, ' ').trim();
            if (t !== 'Badge' && t !== 'Login') continue;
            let v = el.nextElementSibling ? el.nextElementSibling.textContent.trim() : '';
            if (!v && el.parentElement && el.parentElement.nextElementSibling) v = el.parentElement.nextElementSibling.textContent.trim();
            if (t === 'Badge' && !out.badge && /^[0-9A-Za-z]+$/.test(v)) out.badge = v;
            if (t === 'Login' && !out.login && /^[a-z0-9]+$/i.test(v)) out.login = v;
        }
        if (!out.login) {
            // 見出し「氏名 (login)(287m)」からも拾う
            const m = (doc.body ? doc.body.textContent : '').match(/\(([a-z][a-z0-9]{2,})\)\s*\(\d+m\)/);
            if (m) out.login = m[1];
        }
        return out;
    }
    let learning = false;
    async function learnIds(employees) {
        if (learning) return;
        learning = true;
        try {
            const map = loadIdMap();
            const now = Date.now();
            // 読めなかった人は1日後に読み直す。TOT のある人を先に覚える
            const todo = employees
                .filter(e => e.href && (!map[e.id] || (!map[e.id].badge && !map[e.id].login && now - (map[e.id].at || 0) > 86400000)))
                .sort((a, b) => (a.pct < 100 ? 0 : 1) - (b.pct < 100 ? 0 : 1))
                .slice(0, CONFIG.indirect.learnPerPoll);
            for (const e of todo) {
                try {
                    const res = await fetch(e.href, { credentials: 'include', cache: 'no-store', redirect: 'manual' });
                    if (res.type === 'opaqueredirect' || !res.ok) break;   // ログインの再確認など → 次の確認で続き
                    const info = readEmpInfo(new DOMParser().parseFromString(await res.text(), 'text/html'));
                    map[e.id] = { ...info, at: Date.now() };
                    GM_setValue(IDMAP_KEY, JSON.stringify(map));
                } catch (err) {
                    console.warn('[TOT Alert] 個人ページの読み取りに失敗', e.id, err);
                }
                await new Promise(r => setTimeout(r, CONFIG.indirect.learnGapMs));
            }
        } finally {
            learning = false;
        }
    }

    function sendIndirect(employees, time) {
        if (!CONFIG.indirect.enabled) return;
        const url = GM_getValue(INDIRECT_URL_KEY, CONFIG.indirect.defaultUrl);
        const key = GM_getValue(INDIRECT_KEY_KEY, '');
        if (!url || !key) {
            setIndirectStatus('間接打刻管理: 未設定（Tampermonkey メニューから設定）', false);
            return;
        }
        if (indirectSending) return;
        indirectSending = true;
        const idMap = loadIdMap();
        const known = employees.filter(e => idMap[e.id] && (idMap[e.id].badge || idMap[e.id].login)).length;
        const learnNote = known < employees.length ? '（ID対応 ' + known + '/' + employees.length + ' 名を学習済み・学習中）' : '';
        GM_xmlhttpRequest({
            method: 'POST',
            url: url.replace(/\/$/, '') + '/api/tot/sync',
            headers: { 'Content-Type': 'application/json', 'x-token': key },
            data: JSON.stringify({
                warehouse: warehouseId,
                rows: employees.map(e => {
                    const m = idMap[e.id] || {};
                    return { id: e.id, badge: m.badge || '', login: m.login || '', name: e.name, onTask: e.onTask, total: e.total, pct: e.pct };
                }),
            }),
            timeout: 30000,
            onload: r => {
                indirectSending = false;
                let j = {};
                try { j = JSON.parse(r.responseText); } catch (e) { /* 下で扱う */ }
                if (r.status === 200 && j.ok) {
                    setIndirectStatus(time + ' 間接打刻管理へ送信（出勤者 ' + j.attendees + '名中 ' + j.matched + '名を照合・TOT ' + j.tot + '名）' + learnNote, false);
                    if (Array.isArray(j.detail) && j.detail.length) readDetails(j.detail, employees, time);   // v1.4：リレー外の間接打刻の確認
                } else {
                    setIndirectStatus(time + ' 間接打刻管理への送信エラー: ' + (j.error || ('HTTP ' + r.status)), true);
                }
            },
            onerror: () => { indirectSending = false; setIndirectStatus(time + ' 間接打刻管理: 通信エラー', true); },
            ontimeout: () => { indirectSending = false; setIndirectStatus(time + ' 間接打刻管理: タイムアウト', true); },
        });
    }

    GM_registerMenuCommand('Employee ID の対応を覚え直す', () => {
        if (!confirm('覚えた Employee ID とバッジ・ログイン名の対応を消して、覚え直します。よろしいですか？')) return;
        GM_setValue(IDMAP_KEY, '{}');
        setIndirectStatus('間接打刻管理: ID対応を消去しました（次回の確認から覚え直します）', false);
    });

    GM_registerMenuCommand('間接打刻管理への連携を設定', () => {
        const u = prompt('間接打刻管理のURL', GM_getValue(INDIRECT_URL_KEY, CONFIG.indirect.defaultUrl));
        if (u === null) return;
        GM_setValue(INDIRECT_URL_KEY, u.trim() || CONFIG.indirect.defaultUrl);
        const k = prompt('連携キー（間接打刻管理の管理画面 → 設定 → TOT連携）', GM_getValue(INDIRECT_KEY_KEY, ''));
        if (k === null) return;
        GM_setValue(INDIRECT_KEY_KEY, k.trim());
        setIndirectStatus(k.trim() ? '間接打刻管理: 設定済み（次回の確認で送信）' : '間接打刻管理: 未設定', false);
    });

    // ===== リレー外の間接打刻（v1.4）：個人ページ（timeDetails）から間接の区間を読む =====
    //  ページの表（title / start / end / duration）と、各行の帯の色を凡例（Indirect Function など）と照らして種類を決める
    //  まずページの HTML を取得して読む。帯の色が HTML に入っていない（画面の描画で付ける）ページなら、隠し画面で開いて読む
    const DETAIL_KEY = 'detailOn';
    const detailOn = () => CONFIG.indirect.detail && GM_getValue(DETAIL_KEY, true);
    const LEGEND = ['Clock/Paid', 'Clock/Unpaid', 'Direct Function', 'Direct Job', 'Exempt Job', 'Leav Job', 'Edited Function',
        'Indirect Function', 'Indirect Job', 'Labor Transfer', 'Master Indirect Job', 'Master Job', 'Time Off Task'];
    // 凡例が読めなかったときの色（FCLM の凡例の見た目から）
    const LEGEND_DEF = { 'Clock/Paid': '#008000', 'Direct Function': '#9900cc', 'Direct Job': '#5f3c99', 'Exempt Job': '#3366ff', 'Leav Job': '#daa520',
        'Edited Function': '#ff33ff', 'Indirect Function': '#33ccff', 'Labor Transfer': '#ff7f50', 'Master Indirect Job': '#ff0000', 'Master Job': '#33ffcc', 'Time Off Task': '#000000' };
    let colorCtx = null;
    function rgbOf(str) {
        if (!str) return null;
        str = String(str).trim();
        if (!str || /^(transparent|none|initial|inherit)$/i.test(str)) return null;
        if (!colorCtx) colorCtx = document.createElement('canvas').getContext('2d');
        colorCtx.fillStyle = '#010203';
        colorCtx.fillStyle = str;
        const v = colorCtx.fillStyle;
        if (v === '#010203' && !/010203/.test(str)) return null;   // 色として読めなかった
        let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
        if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
        m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?/i.exec(v);
        if (m && (m[4] === undefined || Number(m[4]) > 0.3)) return [Number(m[1]), Number(m[2]), Number(m[3])];
        return null;
    }
    // 要素の背景色（隠し画面なら表示上の色、HTML だけなら bgcolor・style から）
    function bgOf(el, win) {
        if (!el || el.nodeType !== 1) return null;
        if (win) { try { return rgbOf(win.getComputedStyle(el).backgroundColor); } catch (e) { /* 下へ */ } }
        const st = el.getAttribute('style') || '';
        const m = /background(?:-color)?\s*:\s*([^;]+)/i.exec(st);
        return rgbOf(el.getAttribute('bgcolor')) || (m ? rgbOf(m[1].replace(/!important/i, '').trim().split(/\s+(?![^(]*\))/)[0]) : null);
    }
    const dist = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
    const norm = t => String(t || '').replace(/\s+/g, ' ').trim();
    function legendOf(doc, win) {
        const out = {};
        const leaves = [...doc.querySelectorAll('td, th, div, span, b, label, p')].filter(el => !el.children.length || el.children.length === 1 && el.children[0].tagName === 'BR');
        for (const kind of LEGEND) {
            const el = leaves.find(x => norm(x.textContent).toLowerCase() === kind.toLowerCase());
            if (!el) continue;
            let col = null;
            const cell = el.closest('td, th');
            if (cell && cell.parentElement) {
                // 表の形（見出しの行の下の行に色のマス）
                const idx = [...cell.parentElement.children].indexOf(cell);
                const next = cell.parentElement.nextElementSibling;
                const c2 = next && next.children[idx];
                if (c2) col = bgOf(c2, win) || [...c2.querySelectorAll('*')].map(x => bgOf(x, win)).find(Boolean) || null;
            }
            if (!col) {   // 見出しのすぐ後ろの要素に色
                let n = el.nextElementSibling || (el.parentElement && el.parentElement.nextElementSibling);
                for (let i = 0; n && i < 3 && !col; i++, n = n.nextElementSibling) col = bgOf(n, win) || [...n.querySelectorAll('*')].map(x => bgOf(x, win)).find(Boolean) || null;
            }
            if (col) out[kind] = col;
        }
        return out;
    }
    function kindOf(col, legend) {
        if (!col) return '';
        let best = '', bd = 1e9;
        const src = Object.keys(legend).length >= 5 ? legend : Object.fromEntries(Object.entries(LEGEND_DEF).map(([k, v]) => [k, rgbOf(v)]));
        for (const [k, c] of Object.entries(src)) { const d = dist(col, c); if (d < bd) { bd = d; best = k; } }
        return bd <= 70 ? best : '';
    }
    function segTableOf(doc) {
        for (const table of doc.querySelectorAll('table')) {
            const rows = [...table.querySelectorAll('tr')];
            const hi = rows.findIndex(tr => { const h = [...tr.children].map(c => norm(c.textContent).toLowerCase()); return h.includes('title') && h.includes('start') && h.includes('end'); });
            if (hi < 0) continue;
            const h = [...rows[hi].children].map(c => norm(c.textContent).toLowerCase());
            return { rows: rows.slice(hi + 1), cols: { title: h.indexOf('title'), start: h.indexOf('start'), end: h.indexOf('end'), dur: h.indexOf('duration') } };
        }
        return null;
    }
    // ページの日付（「2026/09/18 00:00 JST - 2026/09/19 00:00 JST」「Day 2026/09/18」）
    function dayOf(doc, href) {
        const t = doc.body ? doc.body.textContent : '';
        let m = /(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})\s*JST\s*-\s*(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})\s*JST/.exec(t);
        if (m) return { y: +m[1], mo: +m[2], day0: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]), day1: Date.UTC(+m[6], +m[7] - 1, +m[8], +m[9] - 9, +m[10]) };
        m = /Day\s+(\d{4})\/(\d{2})\/(\d{2})/.exec(t);
        if (!m) { const st = new URL(href, location.href).searchParams.get('startTime') || ''; m = /(\d{4})-?(\d{2})-?(\d{2})/.exec(st); }
        if (!m) return null;
        const day0 = Date.UTC(+m[1], +m[2] - 1, +m[3], -9);
        return { y: +m[1], mo: +m[2], day0, day1: day0 + 86400000 };
    }
    // 「09/18-00:47:27」→ ms（日本時間）
    function tsOf(text, day) {
        const m = /(\d{1,2})\/(\d{1,2})-(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text || '');
        if (!m) return NaN;
        let y = day.y;
        if (+m[1] < day.mo - 6) y++; else if (+m[1] > day.mo + 6) y--;   // 年をまたぐ
        return Date.UTC(y, +m[1] - 1, +m[2], +m[3] - 9, +m[4], +(m[5] || 0));
    }
    // v1.6：キオスクで打った間接は、作業の行（例：Ship Dock Support♦Outbound Dock Crew。色は紫＝Direct Function のこともある）の下に
    //  「M」「I」の印が付いたジョブの行（Master Indirect Job＝赤／Indirect Job＝水色）として出る
    //  → 同じ作業名が続く行を1つのまとまりにし、その下に間接のジョブがあれば、まとまり全体を1本の間接の区間として送る
    //  （ジョブの行がない作業の行は送らない。直接作業のプロセス内の水色の時間などを間接と取り違えないため）
    const TS_CELL = /^\d{1,2}\/\d{1,2}-\d{1,2}:\d{2}/;
    function parseDetail(doc, win, href) {
        const tbl = segTableOf(doc);
        const day = dayOf(doc, href);
        if (!tbl || !day) return { ok: false, why: !tbl ? '表（title / start / end）が見つかりません' : 'ページの日付が読めません' };
        const legend = legendOf(doc, win);
        const rows = [];
        let colored = 0;
        for (const tr of tbl.rows) {
            const cells = [...tr.children];
            // 時刻の列は行ごとに探す（ジョブの行は「M」「I」の列が増えて、列がずれる）
            const ti = cells.findIndex(c => TS_CELL.test(norm(c.textContent)));
            if (ti < 1 || !cells[ti + 1]) continue;
            const a = tsOf(cells[ti].textContent, day), b = tsOf(cells[ti + 1].textContent, day);
            if (isNaN(a) || isNaN(b) || b < a) continue;
            let head = cells.slice(0, ti).map(c => norm(c.textContent)).filter(Boolean);
            let mark = '';
            if (head.length >= 2 && head[0].length <= 3) { mark = head[0]; head = head.slice(1); }
            else if (head.length === 1) { const m = /^([A-Z]{1,2})\s+(.+)$/.exec(head[0]); if (m && cells.slice(0, ti).some(c => c.querySelector('a'))) { mark = m[1]; head = [m[2]]; } }
            const title = head.join(' ');
            if (!title) continue;
            // 帯の色：時刻・時間の列より右のマスの中で、色の付いた要素（マス自体は行の地の色のことがあるので中の要素を優先）
            let col = null;
            for (const c of cells.slice(ti + 2)) {
                col = [...c.querySelectorAll('*')].map(x => bgOf(x, win)).find(Boolean) || null;
                if (col) break;
            }
            if (col) colored++;
            let kind = kindOf(col, legend);
            if (mark && !kind) kind = mark === 'I' ? 'Indirect Job' : '';
            if (mark && kind === 'Indirect Function') kind = 'Indirect Job';   // 水色は Function と Job で同じ色 → ジョブの行なら Indirect Job
            rows.push({ a, b, title, mark, job: !!mark, kind });
        }
        // 作業のまとまり → 間接のジョブがあるまとまりだけ区間にする
        const segs = [];
        let blk = null;
        const flush = () => {
            if (blk) {
                const ind = blk.jobs.filter(x => /indirect/i.test(x.kind));
                if (ind.length && blk.b > blk.a) {
                    const fn = (blk.title.split(/[♦◆]/)[1] || blk.title).trim().toLowerCase();
                    const extra = [...new Set(ind.map(x => x.title))].filter(n => n.toLowerCase() !== fn);
                    segs.push({ a: blk.a, b: blk.b, title: blk.title + (extra.length ? ' / ' + extra.join(' / ') : ''), kind: ind[0].kind });
                }
            }
            blk = null;
        };
        for (const x of rows) {
            if (x.job) { if (blk && x.a >= blk.a - 60000 && x.a <= blk.b + 60000) blk.jobs.push(x); continue; }
            if (/^(off|on)clock/i.test(x.title)) { flush(); continue; }
            if (blk && blk.title === x.title && x.a <= blk.b + 60000) blk.b = Math.max(blk.b, x.b);
            else { flush(); blk = { title: x.title, a: x.a, b: x.b, jobs: [] }; }
        }
        flush();
        return { ok: true, day, rows, segs, colored, legend: Object.keys(legend).length };
    }
    // 隠し画面で開いて、描画後の画面から読む
    function readInFrame(href) {
        return new Promise(resolve => {
            const f = document.createElement('iframe');
            f.setAttribute('data-tot-alert', '');
            f.style.cssText = 'position:fixed;left:-20000px;top:0;width:1400px;height:900px;border:0;visibility:hidden;';
            const end = Date.now() + CONFIG.indirect.detailFrameWaitMs;
            let done = false;
            const finish = (res) => { if (done) return; done = true; clearInterval(iv); setTimeout(() => f.remove(), 0); resolve(res); };
            const iv = setInterval(() => {
                let res = null;
                try {
                    const d = f.contentDocument;
                    if (d && d.readyState !== 'loading') { res = parseDetail(d, f.contentWindow, href); if (res.ok && res.rows.length && res.colored) return finish(res); }
                } catch (e) { return finish({ ok: false, why: 'ページを読めません（' + e.message + '）' }); }
                if (Date.now() > end) finish(res && res.ok ? res : { ok: false, why: (res && res.why) || '時間内に表示されませんでした' });
            }, 700);
            f.src = href;
            document.body.appendChild(f);
        });
    }
    async function readDetail(href) {
        try {
            const res = await fetch(href, { credentials: 'include', cache: 'no-store', redirect: 'manual' });
            if (res.type === 'opaqueredirect' || !res.ok) return { ok: false, why: 'ログインの再確認が必要（HTTP ' + res.status + '）' };
            const got = parseDetail(new DOMParser().parseFromString(await res.text(), 'text/html'), null, href);
            if (got.ok && got.rows.length && got.colored) return got;
        } catch (e) { /* 隠し画面で読む */ }
        return readInFrame(href);
    }
    const detailHref = (e) => {
        if (e.href && /timeDetails/i.test(e.href)) return e.href;
        const u = new URL('/employee/timeDetails', location.origin);
        u.searchParams.set('employeeId', e.id);
        u.searchParams.set('warehouseId', warehouseId);
        return u.href;
    };
    function postDetail(body) {
        return new Promise(resolve => {
            const url = GM_getValue(INDIRECT_URL_KEY, CONFIG.indirect.defaultUrl);
            GM_xmlhttpRequest({
                method: 'POST', url: url.replace(/\/$/, '') + '/api/tot/detail',
                headers: { 'Content-Type': 'application/json', 'x-token': GM_getValue(INDIRECT_KEY_KEY, '') },
                data: JSON.stringify(body), timeout: 20000,
                onload: r => { let j = {}; try { j = JSON.parse(r.responseText); } catch (e) { /* 下で扱う */ } resolve(r.status === 200 && j.ok ? j : { ok: false, error: j.error || 'HTTP ' + r.status }); },
                onerror: () => resolve({ ok: false, error: '通信エラー' }),
                ontimeout: () => resolve({ ok: false, error: 'タイムアウト' }),
            });
        });
    }
    let detailRunning = false;
    async function readDetails(ids, employees, time) {
        if (!detailOn() || detailRunning) return;
        detailRunning = true;
        const byId = new Map(employees.map(e => [e.id, e]));
        let n = 0, segs = 0, fail = '';
        const done = [];   // 読んだ人（名前・区間数）
        try {
            for (const id of ids.slice(0, 10)) {
                const e = byId.get(String(id)) || { id: String(id), href: '' };
                setDetailStatus(time + ' リレー外の間接：' + (n + 1) + '/' + ids.length + '名目を確認中', false);
                const got = await readDetail(detailHref(e));
                if (!got.ok) { fail = got.why; if (/ログイン/.test(got.why)) break; continue; }
                const ind = got.segs;
                const sent = await postDetail({ warehouse: warehouseId, id: e.id, day0: got.day.day0, day1: got.day.day1, segs: got.segs.slice(0, 200) });
                if (!sent.ok) { fail = sent.error; continue; }
                n++; segs += ind.length;
                done.push((e.name || e.id).split(',')[0] + (ind.length ? '（' + ind.length + '）' : ''));
                await new Promise(r => setTimeout(r, CONFIG.indirect.detailGapMs));
            }
            setDetailStatus(time + ' リレー外の間接：' + n + '名の個人ページを確認（間接 ' + segs + '区間）' + (done.length ? '　' + done.join('・') : '') + (fail ? '　※' + fail : ''), !!fail && !n);
        } finally {
            detailRunning = false;
        }
    }
    GM_registerMenuCommand('リレー外の間接打刻の確認 ON/OFF', () => {
        const on = !GM_getValue(DETAIL_KEY, true);
        GM_setValue(DETAIL_KEY, on);
        setDetailStatus('リレー外の間接打刻の確認：' + (on ? 'ON' : 'OFF'), false);
        alert('リレー外の間接打刻の確認を ' + (on ? 'ON' : 'OFF') + ' にしました');
    });
    // 読み取りの確認用（送信はしない）：Employee ID を入れると、その人の個人ページを読んで結果を表示する
    GM_registerMenuCommand('リレー外の間接：個人ページの読み取りテスト', async () => {
        const id = prompt('確認する人の Employee ID（レポートの左端の番号）');
        if (!id) return;
        const e = (lastEmployees.find(x => x.id === id.trim())) || { id: id.trim(), href: '' };
        setDetailStatus('読み取りテスト中…（' + e.id + '）', false);
        const got = await readDetail(detailHref(e));
        if (!got.ok) { alert('読み取れませんでした：' + got.why); setDetailStatus('読み取りテスト：失敗（' + got.why + '）', true); return; }
        const cnt = {};
        got.rows.forEach(x => { const k = (x.job ? 'ジョブ ' : '作業 ') + (x.kind || '（色不明）'); cnt[k] = (cnt[k] || 0) + 1; });
        const hm = t => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
        const ind = got.segs;
        alert('読み取りテスト（' + e.id + '）\n凡例の色 ' + got.legend + '/' + LEGEND.length + ' 件・行 ' + got.rows.length + ' 件（色あり ' + got.colored + '）\n\n行の種類ごと\n'
            + Object.entries(cnt).map(([k, v]) => '・' + k + '　' + v + '件').join('\n')
            + '\n\n間接として送る区間（' + ind.length + '）\n' + (ind.slice(0, 10).map(x => '・' + hm(x.a) + '〜' + hm(x.b) + '　' + x.title + '（' + x.kind + '）').join('\n') || 'なし'));
        setDetailStatus('読み取りテスト：行 ' + got.rows.length + '件・間接 ' + ind.length + '区間', false);
        // v1.7：この内容をそのまま間接打刻管理に送る（自動の順番を待たずに反映したいとき）
        if (!GM_getValue(INDIRECT_KEY_KEY, '')) return;
        if (!confirm('この内容（間接 ' + ind.length + '区間）を間接打刻管理に送りますか？\n送ると、この人のこの日の分を入れ直します')) return;
        const sent = await postDetail({ warehouse: warehouseId, id: e.id, day0: got.day.day0, day1: got.day.day1, segs: got.segs.slice(0, 200) });
        alert(sent.ok ? '送りました（' + sent.saved + '区間）。管理画面は1〜3分ほどで反映されます' : '送れませんでした：' + sent.error);
        setDetailStatus('読み取りテスト：' + (sent.ok ? '送信済み（' + sent.saved + '区間）' : '送信エラー：' + sent.error), !sent.ok);
    });

    // ===== パネル =====
    const originalTitle = document.title.replace(/^【Time Off Task \d+】/, '');

    function getUnseen() {
        return Number(sessionStorage.getItem(UNSEEN_KEY) || 0);
    }

    function setUnseen(n) {
        sessionStorage.setItem(UNSEEN_KEY, String(n));
        document.title = n > 0 ? '【Time Off Task ' + n + '】' + originalTitle : originalTitle;
    }

    function isPaused() {
        return sessionStorage.getItem(PAUSE_KEY) === '1';
    }

    const panel = document.createElement('div');
    panel.setAttribute('data-tot-alert', '');
    panel.style.cssText = [
        'position:fixed', 'right:12px', 'bottom:12px', 'z-index:99999', 'width:380px',
        'background:#fff', 'color:#222', 'border:2px solid #c0392b', 'border-radius:6px',
        'font:12px/1.5 sans-serif', 'box-shadow:0 2px 8px rgba(0,0,0,.25)',
    ].join(';');
    panel.innerHTML = `
        <div style="background:#c0392b;color:#fff;padding:4px 8px;font-weight:bold;display:flex;justify-content:space-between;align-items:center;">
            <span>Time Off Task Alert ${escapeHtml(warehouseId)}</span>
            <button data-act="fold" style="font-size:11px;">最小化</button>
        </div>
        <div data-body style="padding:6px 8px;">
            <div data-status>起動中...</div>
            <div data-slack style="color:#555;"></div>
            <div data-indirect style="color:#555;"></div>
            <div data-detail style="color:#555;"></div>
            <div style="font-weight:bold;margin-top:6px;color:#c0392b;">Time Off Task 発生</div>
            <div data-new style="max-height:140px;overflow-y:auto;"></div>
            <div style="font-weight:bold;margin-top:6px;">Time Off Task 継続中</div>
            <div data-cont style="max-height:140px;overflow-y:auto;"></div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">
                <button data-act="work">修正作業</button>
                <button data-act="now">今すぐ確認</button>
                <button data-act="sound">音を有効化</button>
                <button data-act="pause">${isPaused() ? '再開' : '一時停止'}</button>
                <button data-act="ack">確認済みにする</button>
                <button data-act="reset">履歴リセット</button>
            </div>
        </div>`;
    document.body.appendChild(panel);

    const $status = panel.querySelector('[data-status]');
    const $slack = panel.querySelector('[data-slack]');
    const $indirect = panel.querySelector('[data-indirect]');
    const $detail = panel.querySelector('[data-detail]');
    function setDetailStatus(text, isError) {
        $detail.textContent = text;
        $detail.style.color = isError ? '#c0392b' : '#555';
    }

    function setIndirectStatus(text, isError) {
        $indirect.textContent = text;
        $indirect.style.color = isError ? '#c0392b' : '#555';
    }
    setIndirectStatus(!CONFIG.indirect.enabled ? '間接打刻管理: 無効' : (GM_getValue(INDIRECT_KEY_KEY, '') ? '間接打刻管理: 設定済み' : '間接打刻管理: 未設定（Tampermonkey メニューから設定）'), false);

    setDetailStatus(detailOn() ? 'リレー外の間接打刻の確認：ON（間接打刻管理が選んだ人だけ個人ページを確認）' : 'リレー外の間接打刻の確認：OFF', false);

    function setSlackStatus(text, isError) {
        $slack.textContent = text;
        $slack.style.color = isError ? '#c0392b' : '#555';
    }
    setSlackStatus(!CONFIG.slack.enabled ? 'Slack: 無効' : (GM_getValue(WEBHOOK_KEY, '') ? 'Slack: 設定済み' : 'Slack: 未設定（Tampermonkey メニューから設定）'), false);
    const $new = panel.querySelector('[data-new]');
    const $cont = panel.querySelector('[data-cont]');
    const $body = panel.querySelector('[data-body]');

    function setStatus(text, isError) {
        $status.textContent = text;
        $status.style.color = isError ? '#c0392b' : '#222';
    }

    function rowHtml(e) {
        return `
            <div style="display:grid;grid-template-columns:90px 1fr 60px 50px;gap:4px;border-bottom:1px solid #eee;padding:2px 0;">
                <span>${e.href
                    ? `<a href="${escapeHtml(e.href)}" data-open="${escapeHtml(e.href)}" data-id="${escapeHtml(e.id)}" data-label="${escapeHtml(e.id + '　' + e.name)}">${escapeHtml(e.id)}</a>`
                    : escapeHtml(e.id)}</span>
                <span>${escapeHtml(e.name)}</span>
                <span style="text-align:right;font-weight:bold;">${e.totMin}分</span>
                <span style="text-align:right;">${e.pct}%</span>
            </div>`;
    }

    function renderLists(newList, contList) {
        $new.innerHTML = newList.length ? newList.map(rowHtml).join('') : '<div style="color:#888;">なし</div>';
        $cont.innerHTML = contList.length ? contList.map(rowHtml).join('') : '<div style="color:#888;">なし</div>';
    }

    // ===== 修正作業ウィンドウ（左：作業リスト／右：timeDetails） =====
    const modal = document.createElement('div');
    modal.setAttribute('data-tot-alert', '');
    modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);';
    modal.innerHTML = `
        <div style="position:absolute;inset:3%;background:#fff;border-radius:6px;display:flex;flex-direction:column;overflow:hidden;">
            <div style="background:#c0392b;color:#fff;padding:6px 10px;display:flex;justify-content:space-between;align-items:center;font:bold 13px sans-serif;">
                <span>修正作業　${escapeHtml(warehouseId)}　<span data-workprog></span></span>
                <span>
                    <button data-act="work-add">現在の該当者を追加</button>
                    <button data-act="modal-reload">再読み込み</button>
                    <button data-act="modal-tab">別タブで開く</button>
                    <button data-act="work-end">作業終了</button>
                    <button data-act="modal-close">閉じる</button>
                </span>
            </div>
            <div style="flex:1;display:flex;min-height:0;">
                <div data-work style="width:280px;overflow-y:auto;border-right:1px solid #ddd;font:12px/1.5 sans-serif;"></div>
                <div style="flex:1;display:flex;flex-direction:column;min-width:0;">
                    <div data-modal-title style="padding:4px 8px;font:bold 12px sans-serif;border-bottom:1px solid #eee;"></div>
                    <div data-modal-msg style="display:none;padding:10px;color:#c0392b;font:12px sans-serif;"></div>
                    <iframe data-modal-frame style="flex:1;border:0;width:100%;"></iframe>
                </div>
            </div>
        </div>`;
    document.body.appendChild(modal);

    const $frame = modal.querySelector('[data-modal-frame]');
    const $modalTitle = modal.querySelector('[data-modal-title]');
    const $modalMsg = modal.querySelector('[data-modal-msg]');
    const $work = modal.querySelector('[data-work]');
    const $workProg = modal.querySelector('[data-workprog]');
    let modalUrl = '';
    let selectedId = '';
    let frameTimer = null;
    let frameLoaded = false;

    $frame.addEventListener('load', () => {
        frameLoaded = true;
        $modalMsg.style.display = 'none';
    });

    function loadInFrame(url, label, id) {
        if (!url) {
            $frame.src = 'about:blank';
            $modalTitle.textContent = '左の一覧から対象者を選んでください';
            return;
        }
        modalUrl = url;
        selectedId = id || '';
        frameLoaded = false;
        $modalTitle.textContent = label || '';
        $modalMsg.style.display = 'none';
        $frame.src = url;
        clearTimeout(frameTimer);
        // 埋め込みが拒否された場合に備えて案内を出す
        frameTimer = setTimeout(() => {
            if (!frameLoaded) {
                $modalMsg.textContent = 'ページを埋め込めませんでした。「別タブで開く」から開いてください。';
                $modalMsg.style.display = '';
            }
        }, 5000);
        renderWork();
    }

    function openWorkWindow(url, label, id) {
        const w = loadWork();
        w.active = true;
        addToWork(w, lastOffList);
        saveWork(w);
        modal.style.display = '';
        renderWork();
        if (url) loadInFrame(url, label, id);
        else if (!modalUrl) {
            const first = loadWork().items.find(i => !i.done && i.href);
            if (first) loadInFrame(first.href, first.id + '　' + first.name, first.id);
            else loadInFrame('');
        }
    }

    function closeModal() {
        modal.style.display = 'none';
        $frame.src = 'about:blank';
        modalUrl = '';
        clearTimeout(frameTimer);
        poll(); // 修正結果をすぐ反映する
    }

    function renderWork() {
        const w = loadWork();
        const done = w.items.filter(i => i.done).length;
        $workProg.textContent = '完了 ' + done + ' / ' + w.items.length;
        const btn = panel.querySelector('[data-act="work"]');
        if (btn) btn.textContent = w.active && w.items.length ? '修正作業（' + done + '/' + w.items.length + '）' : '修正作業';

        $work.innerHTML = w.items.length === 0
            ? '<div style="color:#888;padding:6px;">対象なし</div>'
            : w.items.map(i => `
                <div data-row="${escapeHtml(i.id)}" style="padding:4px 6px;border-bottom:1px solid #eee;cursor:pointer;${
                    i.done ? 'background:#e8f5e9;color:#1b7f3b;' : ''}${
                    i.id === selectedId ? 'outline:2px solid #c0392b;outline-offset:-2px;' : ''}">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <span><b>${escapeHtml(i.name)}</b>　${escapeHtml(i.id)}</span>
                        <button data-done="${escapeHtml(i.id)}">${i.done ? '戻す' : '完了'}</button>
                    </div>
                    <div>${i.done ? '済' + (i.auto ? '（自動修正確認）' : '') : i.totMin + '分（On Task ' + i.pct + '%）'}</div>
                </div>`).join('');
    }

    modal.addEventListener('click', ev => {
        const doneId = ev.target.getAttribute('data-done');
        if (doneId) {
            ev.stopPropagation();
            const w = loadWork();
            const item = w.items.find(i => i.id === doneId);
            if (item) {
                item.done = !item.done;
                item.auto = false;
                saveWork(w);
                renderWork();
            }
            return;
        }

        const row = ev.target.closest && ev.target.closest('[data-row]');
        if (row) {
            const item = loadWork().items.find(i => i.id === row.getAttribute('data-row'));
            if (item && item.href) loadInFrame(item.href, item.id + '　' + item.name, item.id);
            return;
        }

        const act = ev.target.getAttribute('data-act');
        if (act === 'modal-close' || ev.target === modal) closeModal();
        if (act === 'modal-reload') loadInFrame(modalUrl, $modalTitle.textContent, selectedId);
        if (act === 'modal-tab' && modalUrl) window.open(modalUrl, '_blank', 'noopener');
        if (act === 'work-add') {
            const w = loadWork();
            addToWork(w, lastOffList);
            saveWork(w);
            renderWork();
        }
        if (act === 'work-end') {
            if (confirm('修正作業を終了し、作業リストを消去します。よろしいですか？')) {
                saveWork({ active: false, items: [] });
                renderWork();
                closeModal();
            }
        }
    });

    document.addEventListener('keydown', ev => {
        if (ev.key === 'Escape' && modal.style.display !== 'none') closeModal();
    });

    panel.addEventListener('click', ev => {
        const open = ev.target.closest && ev.target.closest('[data-open]');
        if (open) {
            ev.preventDefault();
            openWorkWindow(open.getAttribute('data-open'), open.getAttribute('data-label'), open.getAttribute('data-id'));
            return;
        }
        const act = ev.target.getAttribute('data-act');
        if (!act) return;
        if (act === 'work') openWorkWindow();
        if (act === 'now') {
            if (sessionStorage.getItem(MODE_KEY) === 'reload') location.reload();
            else poll();
        }
        if (act === 'sound') {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            audioCtx.resume();
            beep();
            ev.target.textContent = '音 ON';
        }
        if (act === 'pause') {
            const next = !isPaused();
            sessionStorage.setItem(PAUSE_KEY, next ? '1' : '0');
            ev.target.textContent = next ? '再開' : '一時停止';
            setStatus(next ? '一時停止中' : '再開しました');
            if (!next) schedule();
        }
        if (act === 'ack') setUnseen(0);
        if (act === 'reset') {
            if (confirm('本日分の検知済み記録を消去します。次回の確認で、現在該当している人が改めて「発生」として通知されます。よろしいですか？')) {
                localStorage.removeItem(stateKey());
            }
        }
        if (act === 'fold') {
            const hidden = $body.style.display === 'none';
            $body.style.display = hidden ? '' : 'none';
            ev.target.textContent = hidden ? '最小化' : '展開';
        }
    });

    // ===== 判定 =====
    async function poll() {
        if (isPaused()) return;
        if (ensureToday()) return;   // 日付が変わった → 当日のレポートを開き直す
        if (!GM_getValue(AUTO_DATE_KEY, true) && todayUrl() && todayUrl() !== location.href) {
            setStatus('過去の日のレポートを表示中（送信・通知は止めています）', true);
            return;
        }
        const now = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

        try {
            const found = await getReport();
            if (!found) {
                setStatus(now + ' レポートの表が見つかりません', true);
                return;
            }

            const employees = parseEmployees(found);
            lastEmployees = employees;
            sendIndirect(employees, now);
            if (CONFIG.indirect.enabled && GM_getValue(INDIRECT_KEY_KEY, '')) learnIds(employees);   // 裏で少しずつ（次回の送信から使う）
            const state = loadState();
            const silent = !state.initialized && !CONFIG.alertExistingOnStart;
            const alerts = [];

            for (const e of employees) {
                const prev = state.notified[e.id];

                // 100%に戻った（修正された）人は履歴から外し、次の発生で改めて通知する
                if (e.pct >= 100) {
                    if (prev !== undefined) delete state.notified[e.id];
                    continue;
                }
                if (CONFIG.managerFilter && !CONFIG.managerFilter.test(e.manager)) continue;
                if (CONFIG.thresholdMinutes > 0 && e.totMin < CONFIG.thresholdMinutes) continue;

                // Time Off Task が新たに始まった人だけをアラート対象にする
                if (prev === undefined) {
                    alerts.push(e);
                }
                state.notified[e.id] = e.totMin;
            }

            state.initialized = true;
            saveState(state);

            if (alerts.length > 0 && !silent) notify(alerts);

            const offList = employees
                .filter(e => e.pct < 100 && (!CONFIG.managerFilter || CONFIG.managerFilter.test(e.manager)))
                .sort((a, b) => b.totMin - a.totMin);

            const activeList = offList.filter(e => !(CONFIG.thresholdMinutes > 0 && e.totMin < CONFIG.thresholdMinutes));
            processSlack(silent ? [] : alerts, activeList, now);

            lastOffList = offList;
            updateWork(offList, now);

            const alertIds = new Set(alerts.map(e => e.id));
            renderLists(
                silent ? [] : offList.filter(e => alertIds.has(e.id)),
                offList.filter(e => silent || !alertIds.has(e.id)));
            setStatus(now + ' 確認　' + employees.length + '名中 ' + offList.length + '名が Time Off Task あり' +
                (alerts.length > 0 ? (silent ? '（初回のため記録のみ）' : '（発生 ' + alerts.length + '名）') : ''));
        } catch (err) {
            console.error('[TOT Alert]', err);
            if (err instanceof NeedReload) {
                reloadPage(now, err.message);
            } else {
                setStatus(now + ' 取得エラー: ' + err.message, true);
            }
        }
    }

    // 裏での取得に失敗したら、ページごと再読み込みしてログインを更新する（短時間の連続再読み込みは防ぐ）
    function reloadPage(now, reason) {
        const last = Number(sessionStorage.getItem(LAST_RELOAD_KEY) || 0);
        if (Date.now() - last < 3 * 60 * 1000) {
            setStatus(now + ' ' + reason + '。再読み込み直後のため、次回の確認で再試行します', true);
            return;
        }
        sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
        setStatus(now + ' ' + reason + '。3秒後にページを再読み込みします', true);
        setTimeout(() => location.reload(), 3000);
    }

    let lastOffList = [];
    let lastEmployees = [];

    function addToWork(w, list) {
        for (const e of list) {
            if (!w.items.some(i => i.id === e.id)) {
                w.items.push({ id: e.id, name: e.name, totMin: e.totMin, pct: e.pct, href: e.href, done: false });
            }
        }
    }

    // 確認のたびに、作業リストの値を更新し、100%に戻った人を自動で完了にする
    function updateWork(offList, time) {
        const w = loadWork();
        if (!w.active) return;
        addToWork(w, offList);
        for (const i of w.items) {
            const cur = offList.find(e => e.id === i.id);
            if (cur) {
                i.totMin = cur.totMin;
                i.pct = cur.pct;
                i.href = cur.href || i.href;
            } else if (!i.done) {
                i.done = true;
                i.auto = true;
                i.doneAt = time;
            }
        }
        saveWork(w);
        renderWork();
    }

    let timer = null;
    function schedule() {
        clearInterval(timer);
        clearTimeout(timer);
        const ms = CONFIG.pollMinutes * 60 * 1000;
        if (sessionStorage.getItem(MODE_KEY) === 'reload') {
            timer = setTimeout(() => { if (!isPaused()) location.reload(); }, ms);
        } else {
            timer = setInterval(poll, ms);
        }
    }

    // 再読み込み後も音が鳴るよう、起動時に音声の準備を試みる（ブラウザ側で自動再生が許可されていれば有効になる）
    try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        audioCtx.resume().then(() => {
            if (audioCtx.state === 'running') {
                panel.querySelector('[data-act="sound"]').textContent = '音 ON';
            }
        });
    } catch (e) { /* 音なしで続行 */ }

    setUnseen(getUnseen());
    renderLists([], []);
    renderWork();
    poll().then(schedule);
})();