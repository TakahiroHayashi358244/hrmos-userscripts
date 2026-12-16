# hrmos-userscripts

HRMOS勤怠の一括承認画面（bulk_approvals）で使う「一括アシスト」。

## インストール（配布版）
インストール手順のページ：https://takahirohayashi358244.github.io/hrmos-userscripts/

## ファイル
- `hrmos-bulk-assist-dist.user.js`：配布版の読み込み用スクリプト。安定版の本体を読み込む
- `hrmos-bulk-assist.stable.js`：安定版の本体（配布する人が使う）
- `hrmos-bulk-assist.user.js`：管理者用の読み込み用スクリプト。最新の本体を読み込む
- `hrmos-bulk-assist.js`：最新の本体（調整中）
- `index.html`：インストール手順のページ

---

# XJK1（高槻）CPT別 未Pick・進捗送信（`xjk1/`）

Picker Eligibilities のヘッダーと Rodeo の表の下に CPT 別の未Pick を出し、進捗（Rodeo・Picking Console・FCLM）を配置ダッシュボードに送る。

## ファイル
- `xjk1/xjk1-cptbar-dist.user.js`：フロアのPC用の読み込み用スクリプト。安定版の本体を読み込む
- `xjk1/xjk1-cptbar.stable.js`：安定版の本体（フロアのPCが使う）
- `xjk1/xjk1-cptbar.user.js`：管理者用の読み込み用スクリプト。最新の本体を読み込む（フロア用と同じPCに同時に入れない）
- `xjk1/xjk1-cptbar.js`：最新の本体（調整中）

## インストール（フロアのPC）
https://raw.githubusercontent.com/TakahiroHayashi358244/hrmos-userscripts/main/xjk1/xjk1-cptbar-dist.user.js を開いて Tampermonkey に入れる。
本体を直したら、画面を開き直すだけで全部の PC に入る（GitHub に届かないときは前回の本体で動く）。
