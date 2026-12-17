// HFO1 マスターPC 本体：Picking Console Sync（元の版 1.8.0）
// 読み込み用スクリプト（hfo1-master.user.js）が GitHub から読んで動かす。Tampermonkey に直接入れない。

/* -----------------------------------------------------------------
   v1.8（2026-12-08）マスタPCの Firefox のメモリ対策
   ・Firebase の読み書きを Tampermonkey 経由（GM_xmlhttpRequest）から fetch に切り替える（担当の取り合いだけは今まで通り）。
     Tampermonkey 経由は中身が拡張機能を通り、Firefox では拡張機能のメモリがたまり続けていた。読み書きの量は変わらない
   v1.6（2026-12-03）20秒ごとに。通信量は減らす
   ・送る間隔を1分 → 20秒に（付与から配置ダッシュボードに出るまでの遅れを 最大60秒 → 最大20秒に）
   ・pickLive は人ごとに分けて、前回から変わった人の分だけ書き換える（受け取る画面には変わった分だけ届く）
       pickLive = {at, site, sender, v:2, pickers/<u>, sc/<u>:[{a,f,z,t,q,n}], pl/<u>, pg/<u>}（sc は人ごと。scb は送らない＝pl から計算できる）
       担当になった最初の1回だけ全部を書き、あとは変わった分だけ
   ・pickProg・aisleArea も変わった分だけ。toteLog の「最後に見た時刻」は1分以上たったときだけ書き換える
   ・pickLiveN（人数）は人数が変わったとき・1分たったときだけ
   ・Firebase への書き込みは返事の中身を受け取らない（print=silent）
   v1.5（2026-12-03）Firebase の通信量を減らす
   ・Active の人数だけを pickLiveN = {at, n} に送る（配置ダッシュボードのヘッダーの「Pick人数」用。pickLive はいつもは受け取らなくなった）
   ・毎分 Firebase から読み直していた pickProg（約20KB）と pickLive/pickers は、担当になった最初の1回だけ読み、あとはこの端末で覚えておく
   v1.4（2026-12-01）
   ・人ごとのスキャナー内のビン一覧を送る（pickLive.pl/<ログイン> = [[ビン, ExSD, 個数], …]）。Pick はビンの若い順に進むので、
     配置ダッシュボードで「次のビン」「選んだCPTの分が何番目か」を出すのに使う
   v1.3（2026-12-01）
   ・人ごとの Pick の進み（今のスキャナーの指示のうち、何個 Pick したか）を記録して送る
       スキャナー内のピックは「残り」しか分からないので、1件ごと（demandId）に覚えておき、消えた分を「Pick済み」とする
       途中で指示が足されたら分母に足す。残りが0になったら、次に指示が入った時点から数え直す（30分見えなければ数え直す）
       pickProg/<ログイン> = {s:始まり, ids:{demandId:個数}, left:残り, at}（担当が替わっても続くように Firebase に置く）
       pickLive.pg/<ログイン> = {s:始まり, t:指示の合計, d:Pick済み}
   v1.2（2026-11-30）
   ・ピッカーが使っていたトート（lastContainerId）を toteLog に記録する（誰が・いつ〜いつ・どこで）
       toteLog/<トート> = {u:ログイン, n:名前, s:最初に見た時刻, e:最後に見た時刻, f:フロア, pa:Pick Area, l:最後のロケ, as:通ったエリア}
       1分ごとの記録なので、1分未満しか使わなかったトートは残らないことがある。36時間より古い記録は消す
   v1.1（2026-11-30）
   ・スキャナー内のピックをビンごとにも送る（scb）。配置ダッシュボードの未付与のビン一覧で、付与済みのビンを除くため
   ・ビンの通路（例 P-4-J109）→ Pick Area（例 p4-j_air）の対応を aisleArea に貯める
     Rodeo の残り数（ビンしか分からない）を Pick Area に振り分けるときに使う
   v1.0（2026-11-30）
   ・Picking Console の画面が裏で読んでいる2つのデータを、同じログインのまま直接読む（画面はどのページでもよい）
       /api/fcs/HFO1/workforce                  … ピッカーごとの今のエリア・ロケ・コンテナ・Active
       /api/fcs/HFO1/process-paths/inScanner    … スキャナー内のピック（誰に・どのエリア・どのExSD）
   ・ピッカーごとに「今のフロア・ゾーンに入った時刻（since）」を記録して一緒に送る
       配置ダッシュボードは、since から10分たっても配置と違う人を自動で移す（移す処理は配置ダッシュボード側）
   ・重複送信対策は C4 送信と同じ：Firebase の pickLease に担当端末を記録し、担当だけが書く
       担当が3分送ってこなければ、次に送った端末が引き継ぐ
   ・Picking Console のログインが切れて読めないときは、画面を読み直す（最大10分に1回）
   ----------------------------------------------------------------- */
(function () {
    'use strict';

    const SITE = 'HFO1';
    const INTERVAL_MS = 20000;           // 送信間隔：20秒
    const LEASE_MIN = 3;                 // 担当の引き継ぎまでの分数
    const RELOAD_GAP_MS = 10 * 60000;    // 読めないときの画面の読み直し間隔
    const IDLE_MS = 2 * 60000;           // 直前この時間内に人が操作していたら読み直さない

    const FB_API_KEY = "AIzaSyD01thIqlq4VQpSe8fxU-0a_M9ynO6p0IM";
    const FB_DB = "https://gworker-haichi-default-rtdb.asia-southeast1.firebasedatabase.app";
    const API_WF = `/api/fcs/${SITE}/workforce`;
    const API_SC = `/api/fcs/${SITE}/process-paths/inScanner`;

    // ---- 端末ID（自動） ----
    let SENDER_ID = GM_getValue("senderId", "");
    if (!SENDER_ID) { SENDER_ID = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); GM_setValue("senderId", SENDER_ID); }
    const SENDER_NAME = "端末-" + SENDER_ID.slice(-4).toUpperCase();

    // ---- 右下の状態表示（小さく。押すと詳細を開閉） ----
    let badge = null, state = { role: "", text: "起動中…" }, small = GM_getValue("small", true);
    function paint() {
        if (!document.body) return;
        if (!badge) {
            badge = document.createElement("div");
            badge.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:99999;font:700 12px/1.4 sans-serif;padding:5px 9px;border-radius:8px;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);cursor:pointer;max-width:60vw";
            badge.title = "押すと表示を小さく／大きく";
            badge.onclick = () => { small = !small; GM_setValue("small", small); paint(); };
            document.body.appendChild(badge);
        }
        badge.style.background = state.role === "holder" ? "#1d4ed8" : state.role === "skipped" ? "#6b7280" : state.role === "error" ? "#dc2626" : "#334155";
        badge.textContent = small ? (state.role === "error" ? "ピック送信：エラー" : "ピック送信 " + (state.short || "…")) : `ピック送信［${SENDER_NAME}］${state.text}`;
    }
    const setState = (role, text, short) => { state = { role, text, short }; paint(); };
    const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

    // ---- Firebase 通信（C4 送信と同じ匿名ログイン） ----
    function req(method, url, body, headers) {
        // 書き込みは返事の中身を受け取らない（print=silent：ダウンロード量を減らす）
        // （if-match を付ける条件付き書き込みとは一緒に使えないので除く）
        if ((method === "PUT" || method === "PATCH") && /firebasedatabase\.app/.test(url) && !/print=silent/.test(url) && !Object.keys(headers || {}).some(k => /^if-match$/i.test(k))) url += (url.includes("?") ? "&" : "?") + "print=silent";
        const viaGM = () => new Promise((ok, ng) => GM_xmlhttpRequest({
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
        // 1.8：Firebase の読み書きは fetch で（拡張機能のメモリをためない）
        if (fbCanDirect(url, headers)) return fbViaDirect(method, url, body, Object.assign({ "Content-Type": "application/json" }, headers || {}), viaGM);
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

    // 1.7：担当の延長は残りが90秒を切ったときだけ（毎回の確認・書き込みをやめて通信回数を減らす）
    let myLeaseUntil = 0;
    async function takeLease(tok) {
        if (myLeaseUntil - Date.now() > 90000) return null;
        const cur = await req("GET", url("pickLease", tok), null, { "X-Firebase-ETag": "true" });
        const L = cur.json, now = Date.now();
        if (L && L.id && L.id !== SENDER_ID && Number(L.until) > now) return L.name || "別の端末";
        try {
            await req("PUT", url("pickLease", tok), { id: SENDER_ID, name: SENDER_NAME, until: now + LEASE_MIN * 60000, at: now }, { "if-match": cur.etag || "null_etag" });
            myLeaseUntil = now + LEASE_MIN * 60000;
        } catch (e) {
            if (e.status === 412) { const again = await req("GET", url("pickLease", tok)); return (again.json && again.json.name) || "別の端末"; }
            throw e;
        }
        return null;
    }

    // ---- Picking Console のデータ（同じページのログインで読む） ----
    async function getJson(path) {
        const r = await fetch(path, { credentials: "include", cache: "no-store", headers: { "Accept": "application/json" } });
        if (!r.ok) throw Object.assign(new Error("Picking Console " + r.status), { pc: true });
        const t = await r.text();
        try { return JSON.parse(t); } catch (e) { throw Object.assign(new Error("Picking Console の応答が読めません（ログイン切れの可能性）"), { pc: true }); }
    }
    // "p2-h_air" → { f: "2F", z: "H" }
    const areaOf = a => { const m = String(a || "").match(/^p(\d+)\s*-\s*([a-z])/i); return m ? { f: m[1] + "F", z: m[2].toUpperCase() } : { f: "", z: "" }; };

    // ---- 送信 ----
    let busy = false, pcFails = 0, lastReload = 0, lastUser = 0;
    ["mousemove", "mousedown", "keydown", "wheel", "touchstart"].forEach(ev =>
        window.addEventListener(ev, e => { if (e.isTrusted) lastUser = Date.now(); }, { passive: true, capture: true }));

    // ---- トートの記録（toteLog） ----
    let toteMem = null, lastPrune = 0;
    const safeKey = k => String(k || "").replace(/[.#$\[\]\/]/g, "_");
    async function logTotes(tok, pickers, now) {
        if (!toteMem) { try { toteMem = (await req("GET", url("toteLog", tok))).json || {}; } catch (e) { toteMem = {}; } }
        const upd = {};
        Object.entries(pickers).forEach(([u, p]) => {
            const c = String(p.c || "").trim(); if (!c) return;
            const k = safeKey(c), o = toteMem[k];
            if (o && o.u === u) {
                const as = String(o.as || "").split(",").filter(Boolean); if (p.pa && !as.includes(p.pa)) as.push(p.pa);
                // 変わったのが「最後に見た時刻」だけで、前回から1分たっていなければ書かない
                if (now - (Number(o.e) || 0) < 60000 && as.join(",") === String(o.as || "") && (p.l || o.l) === o.l && (p.pa || o.pa) === o.pa && (p.f || o.f) === o.f) return;
                const v = Object.assign({}, o, { e: now, l: p.l || o.l, pa: p.pa || o.pa, f: p.f || o.f, as: as.slice(-6).join(",") });
                toteMem[k] = v; upd[k] = v;
            } else {
                const v = { u, n: p.n || "", s: now, e: now, f: p.f || "", pa: p.pa || "", l: p.l || "", as: p.pa || "" };
                toteMem[k] = v; upd[k] = v;
            }
        });
        if (now - lastPrune > 60 * 60000) {
            lastPrune = now;
            Object.entries(toteMem).forEach(([k, o]) => { if (!o || now - (Number(o.e) || 0) > 36 * 3600000) { upd[k] = null; delete toteMem[k]; } });
        }
        if (Object.keys(upd).length) await req("PATCH", url("toteLog", tok), upd);
    }

    // ---- 人ごとの Pick の進み（v1.3） ----
    const PROG_GAP = 30 * 60000, PROG_KEEP = 2 * 3600000;
    let progMem = null, pickersMem = null, liveMem = null, aisleMem = {}, nMem = { n: -1, at: 0 };   // 担当の間はこの端末で覚えておく（毎分 Firebase から読み直さない）
    async function progress(tok, list, now) {
        const cur = {};
        list.forEach(x => {
            const u = String(x.pickerLogin || "").trim(), id = String(x.demandId || "").replace(/[.#$\[\]\/]/g, "_");
            if (!u || !id || /[.#$\[\]\/]/.test(u)) return;
            (cur[u] = cur[u] || {})[id] = (cur[u][id] || 0) + (Number(x.pickQuantity) || 0);
        });
        if (!progMem) progMem = (await req("GET", url("pickProg", tok))).json || {};
        const prev = progMem;
        const next = {}, pg = {};
        new Set(Object.keys(prev).concat(Object.keys(cur))).forEach(u => {
            const c = cur[u] || {}, o = prev[u], left = Object.values(c).reduce((s, q) => s + q, 0);
            let r;
            if (!o || now - (Number(o.at) || 0) > PROG_GAP || (!(Number(o.left) > 0) && left > 0)) {
                if (!left) { if (o && now - (Number(o.at) || 0) < PROG_KEEP) next[u] = o; return; }
                r = { s: now, ids: Object.assign({}, c) };   // 新しい指示：ここから数える
            } else {
                r = { s: o.s || now, ids: Object.assign({}, o.ids || {}) };
                Object.entries(c).forEach(([id, q]) => { if (!(r.ids[id] >= q)) r.ids[id] = q; });   // 足された指示は分母へ
            }
            r.left = left; r.at = left ? now : (o && !(Number(o.left) > 0) ? o.at : now);
            next[u] = r;
            const t = Object.values(r.ids).reduce((s, q) => s + q, 0);
            pg[u] = { s: r.s, t, d: Math.max(0, t - left) };
        });
        const upd = {};
        new Set(Object.keys(prev).concat(Object.keys(next))).forEach(u => { if (JSON.stringify(prev[u]) !== JSON.stringify(next[u])) upd[u] = next[u] || null; });
        if (Object.keys(upd).length) await req("PATCH", url("pickProg", tok), upd);
        progMem = next;
        return pg;
    }

    async function sync() {
        if (busy) return; busy = true;
        try {
            const tok = await token();
            const holder = await takeLease(tok);
            if (holder) { toteMem = null; progMem = null; pickersMem = null; liveMem = null; setState("skipped", `待機中（担当：${holder}）`, "待機"); return; }

            const [wf, sc] = await Promise.all([getJson(API_WF), getJson(API_SC)]);
            pcFails = 0;
            const now = Date.now();

            // 前回の since を引き継ぐ（担当が替わっても続くように Firebase から読む）
            let prev = pickersMem;
            if (!prev) { try { prev = (await req("GET", url("pickLive/pickers", tok))).json || {}; } catch (e) { prev = {}; } }

            const pickers = {};
            (wf.pickerStatusList || []).forEach(p => {
                const u = String(p.userId || "").trim(); if (!u || /[.#$\[\]\/]/.test(u)) return;
                const { f, z } = areaOf(p.pickArea);
                const old = prev[u];
                // 同じフロア・ゾーンが続いていれば since はそのまま。変わったら今から数え直す
                const since = old && old.f === f && old.z === z && old.since ? old.since : now;
                pickers[u] = {
                    n: p.name || "", e: p.employeeId || "", a: !!p.active,
                    t: p.lastActivityTime ? Math.round(p.lastActivityTime * 1000) : 0,
                    c: p.lastContainerId || "", l: p.location || "", pa: p.pickArea || "", pp: p.processPath || "",
                    f, z, since
                };
            });

            // スキャナー内：ピッカー × エリア × ExSD でまとめる
            const g = {};
            (sc.inScannerPickList || []).forEach(x => {
                const u = String(x.pickerLogin || "").trim(), { f, z } = areaOf(x.pickArea);
                const t = x.expectedShipmentDate ? Math.round(x.expectedShipmentDate * 1000) : 0;
                const k = [u, x.pickArea, t].join("|");
                if (!g[k]) g[k] = { u, a: x.pickArea || "", f, z, t, q: 0, n: 0 };
                g[k].q += Number(x.pickQuantity) || 0; g[k].n += 1;
            });
            const scRows = Object.values(g);
            // 人ごとに分ける（変わった人の分だけ書き換えるため）
            const scU = {};
            scRows.forEach(r => { if (!r.u || /[.#$\[\]\/]/.test(r.u)) return; (scU[r.u] = scU[r.u] || []).push({ a: r.a, f: r.f, z: r.z, t: r.t, q: r.q, n: r.n }); });

            // 人ごとのビン一覧（v1.4）：ビンの若い順
            const pl = {};
            (sc.inScannerPickList || []).forEach(x => {
                const u = String(x.pickerLogin || "").trim(), b = String(x.scannableId || "").toUpperCase(); if (!u || !b || /[.#$\[\]\/]/.test(u)) return;
                const t = x.expectedShipmentDate ? Math.round(x.expectedShipmentDate * 1000) : 0, L = pl[u] = pl[u] || [];
                const o = L.find(r => r[0] === b && r[1] === t); if (o) o[2] += Number(x.pickQuantity) || 0; else L.push([b, t, Number(x.pickQuantity) || 0]);
            });
            Object.values(pl).forEach(L => L.sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }) || a[1] - b[1]));

            // 人ごとの Pick の進み（v1.3）
            let pg = {};
            try { pg = await progress(tok, sc.inScannerPickList || [], now); } catch (e) { console.warn("[ピック送信] 進み", e); }

            // ビンごと（未付与のビン一覧用）と、通路 → Pick Area の対応
            const gb = {}, aisle = {};
            const aisleOf = b => (String(b || "").toUpperCase().match(/^(P-\d+-[A-Z]+\d+)/) || [])[1] || "";
            (sc.inScannerPickList || []).forEach(x => {
                const b = String(x.scannableId || "").toUpperCase(), t = x.expectedShipmentDate ? Math.round(x.expectedShipmentDate * 1000) : 0;
                if (b){ const k = b + "|" + t; gb[k] = gb[k] || { b, t, q: 0 }; gb[k].q += Number(x.pickQuantity) || 0; }
                const a = aisleOf(b); if (a && x.pickArea) aisle[a] = String(x.pickArea).toLowerCase();
            });
            (wf.pickerStatusList || []).forEach(p => { const a = aisleOf(p.location); if (a && p.pickArea) aisle[a] = String(p.pickArea).toLowerCase(); });
            const scb = Object.values(gb);

            const parts = { pickers, sc: scU, pl, pg };
            try {
                if (!liveMem) {
                    // 担当になった最初の1回：全部書く
                    await req("PUT", url("pickLive", tok), Object.assign({ at: now, site: SITE, sender: { id: SENDER_ID, name: SENDER_NAME }, v: 2 }, parts));
                } else {
                    // 2回目から：前回から変わった人の分だけ
                    const upd = { at: now };
                    Object.keys(parts).forEach(k => {
                        const A = liveMem[k] || {}, Bp = parts[k] || {};
                        new Set(Object.keys(A).concat(Object.keys(Bp))).forEach(u => { if (JSON.stringify(A[u]) !== JSON.stringify(Bp[u])) upd[k + "/" + u] = Bp[u] == null ? null : Bp[u]; });
                    });
                    await req("PATCH", url("pickLive", tok), upd);
                }
                liveMem = JSON.parse(JSON.stringify(parts));
            } catch (e) { liveMem = null; throw e; }
            pickersMem = pickers;
            const nAct = Object.values(pickers).filter(p => p.a).length;
            if (nAct !== nMem.n || now - nMem.at >= 60000) { try { await req("PUT", url("pickLiveN", tok), { at: now, n: nAct }); nMem = { n: nAct, at: now }; } catch (e) { console.warn("[ピック送信] 人数", e); } }
            const aUpd = {}; Object.entries(aisle).forEach(([k, v]) => { if (aisleMem[k] !== v) aUpd[k] = v; });
            if (Object.keys(aUpd).length) { try { await req("PATCH", url("aisleArea", tok), aUpd); Object.assign(aisleMem, aUpd); } catch (e) { console.warn("[ピック送信] 通路の対応", e); } }
            try { await logTotes(tok, pickers, now); } catch (e) { console.warn("[ピック送信] トートの記録", e); }
            const act = Object.values(pickers).filter(p => p.a).length;
            setState("holder", `担当・${hm(now)} 送信（Active ${act}人・スキャナー内 ${scRows.reduce((s, r) => s + r.q, 0)}）`, hm(now));
        } catch (e) {
            const m = String(e && e.message || e);
            if (e && e.pc) {
                pcFails++;
                setState("error", m, "");
                // 2回続けて読めない＝ログイン切れ等。人が操作していなければ画面を読み直す
                if (pcFails >= 2 && Date.now() - lastReload > RELOAD_GAP_MS && Date.now() - lastUser > IDLE_MS) {
                    lastReload = Date.now(); GM_setValue("lastReload", lastReload);
                    setTimeout(() => location.reload(), 1500);
                }
            } else {
                const why = /401|403|permission|denied/i.test(m) ? "Firebaseの書き込みが許可されていません"
                    : /通信エラー|タイムアウト/.test(m) ? "配置ダッシュボード（Firebase）につながりません（Tampermonkeyの外部アクセスの許可を確認）"
                    : m.slice(0, 80);
                setState("error", "送信エラー：" + why, "");
            }
            console.error("[ピック送信] エラー:", e);
        } finally { busy = false; }
    }

    lastReload = GM_getValue("lastReload", 0);
    setTimeout(paint, 1000);
    setTimeout(sync, 4000);
    setInterval(sync, INTERVAL_MS);
})();