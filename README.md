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

---

# HFO1 マスターPC（`hfo1/`）

マスターPCのスクリプトを1本の読み込み用スクリプトにまとめたもの。中身は画面を開くたびに GitHub から読む（読めないときは前回の中身で動く）。

- マスターPC 1：ドックマスター（IDX）の画面だけを開いておけば、Rodeo・Picking Console・FC Eligibility を裏のタブで開き、止まったら開き直す。左下の枠に各画面とデータ収集の接続状況を出す
- 同じ画面を2つ開いたときは片方だけが動く（もう片方は「ほかのタブで動いています」を出して待つ）

## ファイル
- `hfo1/hfo1-master.user.js`：マスターPCに入れる読み込み用スクリプト（boot）。仕組み（core）を読んで動かすだけ。入れ直しが要るのは @match・@connect・@grant を足すときだけ
- `hfo1/core.stable.js`：仕組み（タブの見張り・二重起動の防止・本体の読み込みと更新・設定・AFT-X Menu の自動操作）。直したら version.json の core を上げる
- `hfo1/<本体>.stable.js`：安定版の本体（マスターPCが使う）。`idx`・`rodeo`・`picking`・`elig`・`sup`（見守り）
- `hfo1/<本体>.js`：調整中の本体（設定で「調整中の版」にしたPCだけが使う）
- `hfo1/version.json`：本体ごとの版。**本体を直したら必ず版を上げる**（各PCは10分ごとにここを見て、変わった本体だけ取りに行く）

## 秘密の値
Rodeo の送信先（GAS の URL・トークン）などは GitHub に置かない。各PCの「HFO1 マスターPC の設定」に設定コードを貼って入れる。

## マスターPC 2
打刻（timeClock）の画面を開いておけば、間接打刻（laborTrackingKiosk）・ToT（Time Off Task）・Function Rollup・C4 を裏のタブで開いて見守る。
本体：`punch`（打刻レポーター）・`kiosk`（間接打刻リレー）・`tot`（Time Off Task Alert）・`fr`（FR Activity Monitor）・`c4`（C4 オーダー送信）。
打刻専用の鍵は GitHub に置かず、PC2 の設定コードで入れる。
