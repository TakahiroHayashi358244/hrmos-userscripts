// HFO1 マスターPC 本体：C4 オーダー送信（元の版 3.2）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

/* -----------------------------------------------------------------
   v3.2（2026-12-05）通信量の削減
   ・表の中身が前回と同じなら、全体を送り直さず時刻（at）だけ書き換える。中身が変わったとき・1時間ごとは全体を送る
   ・担当の確認は、担当の残り時間が2分を切ったときだけ（毎回の読み書きをやめる）
   v3.0（2026-11-20）スプレッドシート（GAS）を使わない運用に変更
   ・C4の表を 2F〜6F に振り分けて、配置ダッシュボードの Firebase（orderData）に直接書く
   ・ログインは配置ダッシュボードと同じ「匿名ログイン」。Googleアカウントのログイン状態に左右されない
   ・重複送信対策：Firebase の orderLease に「担当端末」を記録し、担当だけが書く
       担当が7分送ってこなければ（C4を閉じた等）、次に送った端末が自動で引き継ぐ
       同時に引き継ごうとしたときは、Firebase の条件付き書き込み（ETag）で1台だけが勝つ
   ・端末IDは自動で付けて保存（設定は不要）
   v3.1：タイムアウト防止。10分ごとに C4 の「Refresh」ボタンを押す（＝画面の操作）。
         Refresh ボタンや表が見つからない（タイムアウトした・画面が壊れた）ときはページを再読み込み。
         人が操作している最中（直前2分以内にマウス・キー操作あり）は押さずに次回へ回す。
   ----------------------------------------------------------------- */
(function() {
    'use strict';

    const INTERVAL_MS = 180000;          // 送信間隔：3分
    const LEASE_MIN = 7;                 // 担当の引き継ぎまでの分数
    const SEND_EMPTY_FLOORS = true;      // 0件になった階も空で送る（画面を一部の階に絞って使うなら false）
    const FLOORS = ['2F', '3F', '4F', '5F', '6F'];
    const KEEPALIVE_MS = 10 * 60000;     // タイムアウト防止：Refresh を押す間隔（10分）
    const IDLE_MS = 2 * 60000;           // 直前この時間内に人が操作していたら押さない

    const FB_API_KEY = "AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM";
    const FB_DB = "https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app";

    // ---- 端末ID（自動） ----
    let SENDER_ID = GM_getValue("senderId", "");
    if (!SENDER_ID) { SENDER_ID = "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); GM_setValue("senderId", SENDER_ID); }
    const SENDER_NAME = "端末-" + SENDER_ID.slice(-4).toUpperCase();

    // ---- 右下の状態表示 ----
    let badge = null, state = { role: "", text: "起動中…" };
    function paint() {
        if (!badge) {
            badge = document.createElement("div");
            badge.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:99999;font:700 12px/1.4 sans-serif;padding:6px 10px;border-radius:8px;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);pointer-events:none;max-width:60vw";
            document.body.appendChild(badge);
        }
        badge.style.background = state.role === "holder" ? "#0f766e" : state.role === "skipped" ? "#6b7280" : state.role === "error" ? "#dc2626" : "#334155";
        badge.textContent = `オーダー送信［${SENDER_NAME}］${state.text}`;
    }
    const setState = (role, text) => { state = { role, text }; paint(); };
    const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

    // ---- 通信 ----
    function req(method, url, body, headers) {
        return new Promise((ok, ng) => GM_xmlhttpRequest({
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
    }
    // 匿名ログイン（配置ダッシュボードと同じ方式）。トークンは保存して使い回す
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

    // 担当の確認と更新。担当でなければ担当の名前を返す（null なら自分が担当）
    let myLeaseUntil = 0;
    async function takeLease(tok) {
        if (myLeaseUntil - Date.now() > 120000) return null;   // まだ十分残っている
        const cur = await req("GET", url("orderLease", tok), null, { "X-Firebase-ETag": "true" });
        const L = cur.json, now = Date.now();
        if (L && L.id && L.id !== SENDER_ID && Number(L.until) > now) return L.name || "別の端末";
        try {
            await req("PUT", url("orderLease", tok), { id: SENDER_ID, name: SENDER_NAME, until: now + LEASE_MIN * 60000, at: now }, { "if-match": cur.etag || "null_etag" });
            myLeaseUntil = now + LEASE_MIN * 60000;
        } catch (e) {
            if (e.status === 412) {   // ほぼ同時に別の端末が担当になった
                const again = await req("GET", url("orderLease", tok));
                return (again.json && again.json.name) || "別の端末";
            }
            throw e;
        }
        return null;
    }

    // ---- C4の表を読む ----
    function readTable() {
        const data = {}; FLOORS.forEach(f => data[f] = []);
        let header = null;
        document.querySelectorAll('table').forEach(table => {
            // 非表示タブや裏に隠れているテーブルはスキップ
            const st = window.getComputedStyle(table);
            if (st.display === 'none' || st.visibility === 'hidden' || table.offsetParent === null) return;
            table.querySelectorAll('tr').forEach(row => {
                const cells = [...row.querySelectorAll('th, td')].map(c => c.innerText.trim());
                if (!cells.length) return;
                const text = cells.join(' ');
                if (text.includes('Process Path') && text.includes('Pick Area')) { header = cells; return; }   // 見出し
                if (text.includes('TOTAL')) return;                                                           // 合計行は除く
                const m = text.match(/p([2-6])-/);
                if (m) data[m[1] + 'F'].push(cells);
            });
        });
        return { header, data };
    }

    // ---- 送信 ----
    let busy = false, lastSig = "", lastFull = 0;
    async function syncData() {
        if (busy) return; busy = true;
        try {
            const { header, data } = readTable();
            if (!header) { setState("", "C4の表（Process Path / Pick Area）が見つかりません"); return; }
            const tok = await token();
            const holder = await takeLease(tok);
            if (holder) { myLeaseUntil = 0; lastSig = ""; setState("skipped", `待機中（担当：${holder}）`); return; }
            const now = Date.now();
            const out = { ok: true, at: now, header, floors: {}, sender: { name: SENDER_NAME, id: SENDER_ID } };
            FLOORS.forEach(f => { if (data[f].length || SEND_EMPTY_FLOORS) out.floors[f] = { at: now, rows: data[f] }; });
            const sig = JSON.stringify([header, FLOORS.map(f => out.floors[f] ? out.floors[f].rows : null)]);
            if (sig === lastSig && now - lastFull < 3600000) {
                // 中身が同じ：時刻だけ書き換える（ダッシュボードの「何分前」と止まり判定のため）
                const ts = { at: now };
                FLOORS.forEach(f => { if (out.floors[f]) ts[`floors/${f}/at`] = now; });
                await req("PATCH", url("orderData", tok) + "&print=silent", ts);
                setState("holder", `担当・${hm(now)} 送信（変化なし）`);
            } else {
                await req("PUT", url("orderData", tok) + "&print=silent", out);
                lastSig = sig; lastFull = now;
                setState("holder", `担当・${hm(now)} 送信`);
            }
            console.log("[オーダー送信] 成功", Object.fromEntries(FLOORS.map(f => [f, data[f].length])));
        } catch (e) {
            const m = String(e && e.message || e);
            const why = /401|403|permission|denied/i.test(m) ? "Firebaseの書き込みが許可されていません"
                : /通信エラー|タイムアウト/.test(m) ? "配置ダッシュボード（Firebase）につながりません（Tampermonkeyの外部アクセスの許可を確認）"
                : m.slice(0, 80);
            setState("error", "送信エラー：" + why);
            console.error("[オーダー送信] エラー:", e);
        } finally { busy = false; }
    }

    // ---- タイムアウト防止（10分ごとに Refresh。だめならページを再読み込み） ----
    let lastUser = Date.now(), misses = 0;
    ["mousemove", "mousedown", "keydown", "wheel", "touchstart"].forEach(ev =>
        window.addEventListener(ev, e => { if (e.isTrusted) lastUser = Date.now(); }, { passive: true, capture: true }));
    const findRefresh = () => [...document.querySelectorAll("button")].find(b => b.innerText.trim() === "Refresh" && !b.disabled);
    function keepAlive() {
        if (Date.now() - lastUser < IDLE_MS) { console.log("[タイムアウト防止] 操作中のため見送り"); return; }
        const btn = findRefresh();
        const hasTable = !!readTable().header;
        if (btn && hasTable) {
            misses = 0;
            btn.click();
            console.log("[タイムアウト防止] Refresh を押しました");
            setTimeout(syncData, 20000);   // 表が新しくなってから送る
            return;
        }
        // ボタンも表もない＝タイムアウトや読み込み失敗。2回続いたら（または表がなければすぐ）再読み込み
        misses++;
        if (!hasTable || misses >= 2) {
            console.log("[タイムアウト防止] 画面が使えないため再読み込みします");
            setState("", "画面を再読み込みします…");
            setTimeout(() => location.reload(), 1500);
        }
    }
    setInterval(keepAlive, KEEPALIVE_MS);

    setTimeout(paint, 1000);
    setInterval(syncData, INTERVAL_MS);
    setTimeout(syncData, 5000);   // ページ読み込みの5秒後に初回
})();