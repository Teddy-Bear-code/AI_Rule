---
description: Python 規則（腳本、桌面工具、檔案處理、打包成 exe）；專案沒有 Python 就刪掉這份
paths:
  - "**/*.py"
  - "**/pyproject.toml"
  - "**/requirements*.txt"
  - "**/*.spec"
  - "**/*.iss"
---

# Python Core Rules

> 只放「因為是 Python / 桌面工具才有」的規則；收檔案、暫存檔、呼叫外部程式見 [file-handling.md](../docs/backend/file-handling.md)（桌面工具也適用）。
> 打包成 exe、安裝程式、建置腳本：見 [packaging.md](../docs/python/packaging.md)。

## 環境與相依

- Python 版本寫在設定檔（`pyproject.toml` 的 `requires-python` 或 `.python-version`），不要只寫在 README
- 相依要鎖版本（lockfile，或 `pip-compile` 產生的 requirements）；只寫 `>=` 的話，每台電腦裝到的版本都不一樣
- ❌ 程式執行時不可自己 `pip install`：缺套件就停下來，告訴使用者要裝什麼（🛡️ 由 [code-checks.md](../docs/shared/code-checks.md) 的 commit 檢查擋）；開發時要裝套件照 FORBIDDEN #5 先問
- 新增 package / 目錄時，同步加進 type checker（pyright / mypy）的檢查範圍；起因（實際專案）：整個 UI 目錄不在範圍內，從來沒被檢查過

## 文字與編碼

- 讀寫文字檔**一律寫 `encoding=`**：Windows 沒寫時用系統編碼（台灣是 cp950），不是 UTF-8
- 給 Excel 開的 CSV 用 `utf-8-sig`（沒有 BOM，Excel 會把中文顯示成亂碼）
- ❌ 不要用 `errors="replace"` 默默帶過：Big5 / cp950 的檔案用 UTF-8 讀，整份都會變成替換字元（U+FFFD），原文一個字都不剩；要偵測編碼，或明確告訴使用者「這個編碼不支援」

## 讀取外部資料（CRITICAL）

- ❌ 不可用 `pickle`（含 `dill`、`joblib`、`pandas.read_pickle`）讀使用者上傳或網路下載的檔案：**讀進來就會執行裡面的程式碼**（實測）；pickle 只讀自己產生的檔案，交換資料用 JSON
- YAML 一律用 `yaml.safe_load`：`yaml.unsafe_load`、`Loader=yaml.Loader` 讀到惡意檔案會執行程式碼（實測；🛡️ 由 [code-checks.md](../docs/shared/code-checks.md) 的 commit 檢查擋）

## 桌面 GUI（Tk、Qt…）

- UI 元件**只能在主執行緒**操作：背景工作把進度放進 queue，主執行緒用 `after()`（Qt 用 signal）定時取出更新畫面
- 背景執行緒要 catch 所有例外並回報到畫面；執行緒默默死掉，畫面會永遠停在「處理中」
- 長時間的工作不在主執行緒跑（視窗會「沒有回應」）
- 執行資料（設定、快取、工作目錄）放使用者資料夾，❌ 不要放目前目錄（見 file-handling.md 第 4 節）
- 設定 / 狀態檔原子寫入：先寫暫存檔再 `os.replace`；只存需要的 ID，不存使用者的檔案路徑
- 只允許一個執行中的程式（用 port 或 lock 檔判斷）：打包版改成開啟已在執行的那個；開發版要明確報錯，不然會連到舊的那個，以為已經重啟

## 沒有主控台的程式（`pythonw`、打包時 `console=False`）

- `sys.stdout` / `sys.stderr` 是 **`None`**：`print` 不會出錯，但會寫入它們的函式庫會（例：uvicorn 設定 log 時直接拋 `ValueError`，伺服器起不來；`pythonw` 什麼都不顯示，PyInstaller 的 exe 只跳出英文的「Unhandled exception in script」錯誤視窗）
- 錯誤一律寫進 log 檔（放使用者資料夾）；❌ 錯誤訊息不要寫「詳細資訊已輸出到主控台」
- 打包前先用 `pythonw.exe` 跑一次；從終端機啟動會沿用終端機的輸出，測不出來（見 [gotchas/windows.md](../docs/gotchas/windows.md)）

## 驗證

- 改了相依、打包設定、動態載入的模組：重新打包，**在沒裝 Python 的電腦（或乾淨環境）雙擊 exe**，把主要功能都跑一次；只在開發環境 `python app.py` 測過不算
- type checker 要通過；沒有測試的功能，回報時寫「未實測」
