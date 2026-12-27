# 專案交接（pod-recorder）

> **狀態：本機已驗收提交，待 GH 發布員單線建倉與 Pages 發布**

## 目標與使用情境
- 產品名稱：**純淨播客錄音室 Pod Recorder**（9 人陪審團公投榜 #100｜音樂音訊與樂器學習）。
- 對標：Dolby On / Riverside。
- 80/20 核心：零雲端登入、無時長限制、零浮水印 → 瀏覽器高音質錄音＋即時電平表防爆音＋高通濾波與輕量降噪＋一鍵存 16-bit PCM WAV＋時間標記與 JSON 備份。
- 裝置定位：一般全裝置工具（桌面 `1280×800` 兩欄工作室；手機 `390×844` 垂直大拇指熱區，首屏直接操作錄音／電平／波形／下載 WAV）。
- 類別：(C) 可泛化工具（無 `data-region` 硬地區限定）；分享按鈕歸類 R053 純個人即時工具 → 置於「？」說明頁頂端。

## 使用者已確認的偏好、專案例外及原因
- 首發版號：`v002 · Beta`（`version.js` 為 `const RELEASE = 'v002';`，頁首純文字 `v002 · Beta by TaiOne`）。
- 雙語 Beta 期：提供完整繁體中文（`zh-TW`）與英文（`en`）UI，其餘 16 語系保留範本完整系統文字＋英文專業工具詞備援；`tools/directory-names.json` 已填妥全 18 語系公開名稱。
- 當次授權範圍：依使用者明確指示完成建立、實作、自動化測試驗收、本機 Git 首次提交、登記 Local `catalog.mjs` 與釋放鎖；**嚴禁**本對話執行 `gh repo create`、推送 GitHub 或修改 `webApps`。

## 檔案分工、資料保存、版本與快取機制
- `index.html`：主工作室介面、OG 標籤、`#toast` Top Layer `popover="manual"`、`?` 說明對話框與偏好設定。
- `style.css`：無印良品 × 經典廣播器材風格（暖米白 `#f4f2ec`、霧白 `#fcfbf7`、炭墨 `#1f2421`、磚紅錄音鍵 `#b83a2d`、深松綠 `#2c5e4b`），零 `url()` / `@import`。
- `audio-dsp.js`：零依賴純 JS DSP 與 WAV 編碼器（二階 Butterworth 高通 80/120 Hz、自適應降噪門限、Voice EQ、Soft Limiter 防爆音、−18 dB 正規化、16-bit PCM WAV、3.6s 範例合成、波形降採樣）。
- `app.js`：錄音引擎（分段 `Int16Array` PCM + 20 分鐘記憶體軟提醒）、試聽與 A/B 比較、即時電平 Canvas、互動波形 Canvas、Takes/Markers 管理（含 4 秒 Undo Toast）、JSON 備份匯出/匯入、分享功能、快捷鍵與 `localStorage`（`schemaVersion: 1`，`try/catch` 安全包裝）。
- `locales.js`：18 語系結構（完整 `en` + `zh-TW` 雙語 UI）。
- `site.js`：雙快取更新守護（錄音中禁止重載）＋ GoatCounter `/pod-recorder/` 隔離計數。
- `sw.js`：`manual` / `browser` 雙快取，含 `./audio-dsp.js`。
- `tools/icons.mjs`：自製 180/192/512 極簡麥克風＋錄音點 PNG 圖示。
- `offline.html`：由 `node tools/prepare-preview.mjs` 自動建置之離線單檔。
- 持久化範圍：僅將濾波偏好、範例標記與歷史摘要存入 `localStorage`（`pod-recorder.state.v1`）；音檔本體保留於記憶體，透過 WAV 下載保存。

## 單檔離線版產生與驗收、授權和素材來源
- `node tools/prepare-preview.mjs` 產生 `offline.html`（內嵌 `style.css`、`version.js`、`audio-dsp.js`、`locales.js`、`app.js` 與 MIT 授權全文，排除 `site.js`、`download.js`、`versions.js`）。
- 全數程式、DSP 演算法、圖示與範例音訊均為原創實作，採 MIT License（© 2026 TaiOne）。

## 本次更新的通用偏好與範本同步狀態
- 已同步 `../webapp-kit` 2026-12-26 最新範本與規則快照 `docs/WEBAPP-RULES.md`。
- 含 R034 分段加粗說明、R042 頂列純文字署名與「？」底部公開清單連結、R053 分享歸類、R098 Top Layer Toast、R099 刪除 Undo 保護、R100 語言選單收進「？」頂端、意見回饋入口。

## 共用 webApps.html 與 GitHub 公開 webApps 目錄各自的登記及驗收狀態
- **Local 測試清單**：已透過 `node tools/catalog.mjs --add pod-recorder` 與 `--refresh` 登記（詳見收尾回報）。
- **GitHub 公開 `webApps` 目錄**：尚未登記（**待 GH 發布員單線建倉與 Pages 發布後投遞 `directory-queue`**）。

## 本機預覽、測試、建置及發布指令
```sh
node tools/icons.mjs
node tools/prepare-preview.mjs
node --test tools/verify.mjs tools/dsp.test.mjs
node tools/preview.mjs
```

## GitHub 儲存庫、分支、Pages 來源、正式網址
- 預期儲存庫：`peterkuo/pod-recorder`（**尚未建立，待 GH 發布員處理**）
- 本機分支：`main`（已完成首次本機提交）
- 預期 Pages 來源：`main` 根目錄
- 預期正式網址：`https://peterkuo.github.io/pod-recorder/`
- 預計 About：`Clean browser podcast recorder with peak meter, high-pass filter, light denoise, markers and one-click WAV export. Zero uploads.`

## 如何查核線上版本與本機待發布內容
- 待 GH 發布員建倉推送並啟用 Pages 後，查驗 `https://peterkuo.github.io/pod-recorder/version.js`、`offline.html` 與首頁實際載入，並同步 `webApps` 目錄。

## 統計、搜尋驗證及索引狀態
- GoatCounter：`https://taione.goatcounter.com/count`，固定路徑 `/pod-recorder/`，僅在 `https://peterkuo.github.io/pod-recorder/` 線上開啟時送出；本機與離線單檔停用。
- 狀態：程式已就緒，尚未上線。

## 已測項目與結果、實機待測項目
- 已測：
  - `node --test tools/verify.mjs tools/dsp.test.mjs`：全過（含 18 語系目錄名稱、離線單檔、SW 快取、GoatCounter 隔離、高通濾波衰減 50 Hz、降噪壓低底噪、軟限制器防爆音、RIFF/WAVE 標頭）。
  - `webapp-kit/tools/stability-lint.mjs pod-recorder`：0 error（詳見驗收報告）。
  - 無頭 Chrome CDP 自動化驗收（暫存腳本測完已刪除）：0 `console.error` / `pageerror`、桌面 `1280×800` 與手機 `390×844` 無水平溢位、主按鈕可見可點、Hit-Test 通過、核心互動（播放/標記/濾波 A/B/匯出 WAV/JSON 備份/開「？」切換 `zh-TW`、`de`、`ar` RTL/刪除 Undo）全數通過、`file://offline.html` 實開無錯。
- 待實機驗證（上線後）：
  - iPhone / iPad Safari 真實麥克風錄音、`AudioContext.resume()`、鎖屏與超過 20 分鐘記憶體行為。
  - Android Chrome 真實麥克風錄音與 PWA 加入主畫面獨立視窗。

## 已知限制與下一步
1. **待 GH 發布員單線建倉與 Pages 發布**：建立公開 Repo `peterkuo/pod-recorder`、推送 `main`、啟用 Pages、線上驗收後投遞 `directory-queue`。
2. **Beta 轉正式版前**：補齊其餘 16 語系工具介面翻譯、實機麥克風長錄驗收、並通過 Persona QA 5 角色黑盒驗貨。

## GitHub 發布紀錄（GH 發布員）
- **發布時間**：2026-12-26T18:09:23.747Z
- **GitHub 儲存庫**：https://github.com/peterkuo/pod-recorder（Public，分支 `main`）
- **Pages 來源**：`main` 根目錄（`/`）
- **正式網址**：https://peterkuo.github.io/pod-recorder/
- **發布版號**：v001
- **公關佇列**：已透過 `publish-app.mjs pod-recorder --sync --queue` 投遞至 `webApps` 待合批收錄。

## Wave 3 底線修繕紀錄（v002）
- 補齊 `#toast:not(:popover-open):not(.show) { display: none; }`（R098/R154）。
- `renameTake()` 原生 `window.prompt()` 改為內嵌 `<dialog id="renameDialog">`（置於 `#helpDialog` 之後，複用既有 18 語系字典鍵 `takeRename`/`renamePrompt`/`close`）。
- 升版 `v002`、重建 `offline.html` 並封存 `history/v001.html`；`verify.mjs` + `dsp.test.mjs` 25/25 PASS、`stability-lint` 0 error（1 warn）、`stability-smoke` 8/8 PASS。
