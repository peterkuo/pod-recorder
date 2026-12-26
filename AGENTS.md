# pod-recorder 專案規則

此為獨立的 GitHub Pages 靜態 Web App「純淨播客錄音室 Pod Recorder」（Top 100 #100，對標 Dolby On / Riverside）。先讀相鄰 `../webapp-kit/AGENTS.md` 及其共用章節；無法存取時讀 [完整規則快照](docs/WEBAPP-RULES.md)。本專案使用繁體中文溝通。

## 核心設計與技術邊界

- **產品類別**：(C) 可泛化工具（不標記硬地區限定 `data-region`）。
- **分享歸類（R053）**：純個人即時工具，分享按鈕收置於「？」說明頁頂端顯眼處，守住主頁 80/20 極簡。
- **Beta 標記**：`version.js` 維持嚴格格式 `const RELEASE = 'v001';`，頁首純文字顯示 `v001 · Beta by TaiOne`（`dir="ltr"`，不可點擊）。Beta 期提供完整繁中（`zh-TW`）與英文（`en`）雙語 UI，其餘 16 語系保留範本完整系統文字與英文工具標籤備援，並已填妥 `tools/directory-names.json` 全 18 語系目錄名稱；轉正前須補齊 16 語系工具標籤並通過 Persona QA。
- **零外部依賴與 iOS Safari 穩健性**：
  - 禁止引入 40MB+ AI 降噪模型或需 COOP/COEP 的 FFmpeg.wasm。
  - 音訊擷取採 Web Audio API 分段 `Int16Array` PCM（`ScriptProcessorNode` 零跨執行緒依賴，支援 `file://` 與 `offline.html`），單段錄音達 20 分鐘顯示記憶體軟提醒。
  - 原始音訊保留於本機記憶體，高通濾波／降噪／EQ／防爆音限制器採非破壞性套用，試聽與匯出 WAV 結果一致。
  - `localStorage` 僅存輕量設定、範例標記與歷史摘要（`schemaVersion: 1`，全程 `try/catch`），並附 JSON 備份匯出／匯入；音檔本體請透過「下載 WAV」保存。
- **驗收白名單**：`tools/verify.mjs` 僅放行官方意見回饋連結 `https://peterkuo.github.io/webApps/feedback/?...` 與官方公開清單連結 `https://peterkuo.github.io/webApps/`，其餘外部 `href`/`src` 嚴格禁止。

## 開發與預覽指令

```sh
node tools/icons.mjs
node tools/prepare-preview.mjs
node --test tools/verify.mjs tools/dsp.test.mjs
node tools/preview.mjs
```

- 每次改動交付內容後先執行 `node tools/prepare-preview.mjs` 同步離線單檔，再跑驗證測試。
- 發布遵循「新 App 首發 GH 單線解耦規範」：本專案首發不於個別開發對話跑 `gh repo create`，待「GH 發布員」單線建倉、啟用 Pages 並投遞 `directory-queue`。
