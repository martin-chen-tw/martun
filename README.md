# Martun Studio

Windows 上的 PHP 網站編輯器。Electron 桌面程式以 TypeScript 撰寫。網站範本使用 PHP 和瀏覽器原生 JavaScript。Electron 主程序負責檔案操作，並啟動內建的 Codex App Server 和 PHP 預覽程序。

## 專案結構

- `src/electron/` 放 Electron 主程序和 preload。
- `src/agents/codex/` 管理 Codex App Server、JSON-RPC 通訊、對話工作階段與核准請求。
- `src/gui/` 放桌面介面，負責使用者操作與畫面更新。
- `scripts/` 放建置和啟動腳本。
- `templates/php/` 放 PHP 專案範本和 `AGENTS.md`。

## 建置

在 64 位元 Windows 安裝 Node.js 24 以上和 pnpm。若 pnpm 由 Corepack 提供，也可以在下列指令前加上 `corepack`。`pnpm-lock.yaml` 鎖定 Electron、Electron Builder、TypeScript 和相依套件的版本。建置會下載並驗證 PHP、Visual C++ 執行元件和 Codex 的雜湊，快取在 `.build/cache`。

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

預設輸出 `dist/martun-php/Martun.exe`。可用 `pnpm build --prefix "C:/Tools/Martun Studio"` 指定輸出位置，並用 `pnpm start --prefix "C:/Tools/Martun Studio"` 啟動。

發行只需要單一 `Martun.exe`。它內含 PHP、Electron 的 Chromium 和 Node.js、Visual C++ 執行元件及 Codex，啟動時會自行解壓縮。網站預覽使用 Chrome。

## 操作

- **Create New Project** 在選定的父資料夾建立 PHP 專案，內含 `public/index.php`、`public/app.js`、`public/style.css` 和 `AGENTS.md`。**Open Project** 選取含 `public/index.php` 或 `index.php` 的專案資料夾。
- 點選檔案樹中的 UTF-8 文字檔即可編輯，按 `Ctrl+S` 儲存。
- **Host Website** 啟動 PHP 內建伺服器，待服務就緒後用 Chrome 開啟 `http://localhost:8000/`。按紅色 **Stop** 即可停止。
- **Codex** 自動以目前專案的根目錄啟動 App Server，可透過 `$env:MARTUN_PHP` 執行內建 PHP。下拉選單顯示該專案的既有對話，**New thread** 開始新對話。Codex 讀取目前使用者的登入與設定，需要登入時可按 **Sign in**。
- 按 `Enter` 傳送、`Shift+Enter` 換行，可勾選 **Include current file** 附上目前編輯器文字。**Stop** 中斷進行中的回合。Codex 可在專案工作區讀寫，需要使用者許可的命令或檔案變更會在對話內顯示核准選項。
