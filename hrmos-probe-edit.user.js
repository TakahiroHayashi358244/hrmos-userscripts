// ==UserScript==
// @name         HRMOS勤怠 修正画面の調査（読み取りのみ）
// @namespace    https://gworker.jp/
// @version      1.0.0
// @description  一括承認画面から1人分の修正画面を裏で読み込み、入力欄の作りを書き出す。HRMOSには何も送らない
// @match        https://p.ieyasu.co/*bulk_approvals*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// HRMOSに保存（POST）は一切しない。修正画面を読み込んで中身を書き出すだけ。
(function () {
  'use strict';
  if (!/\/bulk_approvals(\/|$)/.test(location.pathname)) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '修正画面を調査';
  btn.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483646;padding:8px 14px;border:1px solid #94a3b8;border-radius:6px;background:#fff;font-size:13px;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.15)';
  document.body.appendChild(btn);

  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  btn.onclick = async () => {
    // 調べる人：社員番号を聞く（空なら一覧の最初の人）
    const links = [...document.querySelectorAll('#editGraphTable td.cellDate a[href*="/edit/"]')];
    if (!links.length) { alert('一覧の鉛筆アイコンが見つかりません'); return; }
    const no = (prompt('調べる人の社員番号（空なら一覧の最初の人）', '') || '').trim();
    let link = links[0];
    if (no) {
      const hit = links.find((a) => (a.closest('tr')?.querySelector('td.cellName')?.childNodes[0]?.textContent || '').trim() === no);
      if (!hit) { alert(`社員番号 ${no} の行が見つかりません`); return; }
      link = hit;
    }
    btn.disabled = true; btn.textContent = '読み込み中…';
    const out = [];
    try {
      const url = new URL(link.getAttribute('href'), location.origin).href;
      out.push('== 修正画面のURL ==', url.replace(/\d{5,}/g, (m) => m), '');
      const res = await fetch(url, { credentials: 'include' });
      out.push(`HTTP ${res.status}　最終URL ${res.url}`, '');
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const form = doc.getElementById('work_form') || doc.querySelector('form[action*="/works/"]');
      if (!form) { out.push('修正フォームが見つかりません'); }
      else {
        out.push('== フォーム ==');
        out.push(`id=${form.id} action=${form.getAttribute('action')} method=${form.getAttribute('method')} enctype=${form.getAttribute('enctype') || ''}`);
        out.push(`onsubmit=${form.getAttribute('onsubmit') || ''} data=${JSON.stringify(Object.assign({}, form.dataset))}`, '');
        out.push('== 入力欄（並び順） ==');
        form.querySelectorAll('input, select, textarea, button').forEach((el) => {
          const a = [el.tagName.toLowerCase(), el.type ? `type=${el.type}` : '', el.name ? `name=${el.name}` : '', el.id ? `id=${el.id}` : ''];
          if (el.tagName === 'SELECT') a.push(`選択=${el.value}（${txt(el.selectedOptions[0])}）`, `選択肢=${[...el.options].map((o) => `${o.value}:${txt(o)}`).join(' | ')}`);
          else if (el.type === 'checkbox' || el.type === 'radio') a.push(`value=${el.value}`, el.checked ? 'checked' : '未チェック');
          else if (el.name !== 'authenticity_token') a.push(`value=${JSON.stringify(el.value)}`);
          if (el.disabled) a.push('disabled');
          if (el.required) a.push('required');
          if (el.readOnly) a.push('readonly');
          const d = Object.assign({}, el.dataset); if (Object.keys(d).length) a.push(`data=${JSON.stringify(d)}`);
          if (el.getAttribute('onclick')) a.push(`onclick=${el.getAttribute('onclick')}`);
          if (el.getAttribute('onchange')) a.push(`onchange=${el.getAttribute('onchange')}`);
          out.push(a.filter(Boolean).join('  '));
        });
        out.push('');
        out.push('== そのまま送ったときの中身（FormData、送信はしない） ==');
        const fd = new FormData(form);
        for (const [k, v] of fd.entries()) if (k !== 'authenticity_token') out.push(`${k} = ${JSON.stringify(v)}`);
        out.push('');
      }
      // フォームの近くにある説明・エラー表示の場所
      out.push('== 画面上のメッセージ欄らしきもの ==');
      doc.querySelectorAll('#error_explanation, .errorExplanation, .alert, .flash, #flash, .notice, [class*="error"], [class*="alert"], [class*="message"]').forEach((e) => {
        out.push(`${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${[...e.classList].join('.')}  「${txt(e).slice(0, 120)}」`);
      });
      out.push('');
      // 送信前に動くスクリプト（時刻の組み立てなど）
      out.push('== 画面内のスクリプト（送信・時刻・休憩に関係しそうな部分） ==');
      doc.querySelectorAll('script').forEach((s, i) => {
        if (s.src) { out.push(`[外部] ${s.src}`); return; }
        const c = s.textContent;
        if (!/submit|start_at|end_at|break|next_day|work_form|approved/i.test(c)) return;
        out.push(`--- script ${i}（${c.length}文字）---`, c.slice(0, 3000));
      });
    } catch (e) {
      out.push('失敗：' + e.message);
    }
    btn.disabled = false; btn.textContent = '修正画面を調査';
    show(out.join('\n'));
  };

  function show(text) {
    document.getElementById('hba-probe')?.remove();
    const box = document.createElement('div');
    box.id = 'hba-probe';
    box.style.cssText = 'position:fixed;inset:40px;z-index:2147483647;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.2);display:flex;flex-direction:column;padding:12px;gap:8px';
    box.innerHTML = '<div style="display:flex;gap:8px;align-items:center"><b style="flex:1">修正画面の調査結果（HRMOSには何も送っていません）</b><button type="button" class="cp">コピー</button><button type="button" class="x">閉じる</button></div><textarea style="flex:1;width:100%;font:12px monospace;white-space:pre" readonly></textarea>';
    box.querySelector('textarea').value = text;
    box.querySelector('.cp').onclick = async () => { try { await navigator.clipboard.writeText(text); box.querySelector('.cp').textContent = 'コピーしました'; } catch (e) { box.querySelector('textarea').select(); document.execCommand('copy'); } };
    box.querySelector('.x').onclick = () => box.remove();
    document.body.appendChild(box);
  }
})();
