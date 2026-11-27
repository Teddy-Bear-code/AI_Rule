# Python 打包：exe、安裝程式、建置腳本

> 用 PyInstaller（或類似工具）打包 exe、做安裝程式、寫建置腳本之前讀這份。規則摘要在 [python.md](../../rules/python.md)。
> 這些問題在開發環境**全部測不出來**：`python app.py` 正常，打包後的 exe 才壞。

## 1. 動態載入的模組要明確列出

- 用 `importlib` 或字串載入的模組，打包工具看不到 → exe 執行到那裡才 `ModuleNotFoundError`
- 用 `collect_submodules("套件名")` 或 `hiddenimports` 列出；❌ 不要手寫清單（新增模組時一定會漏）
- ❌ 不要把收集放進 `try/except: pass`：前面一行失敗，後面的收集全部被跳過，打包過程卻看不出來
- 起因（實際專案）：選用的 Windows 套件與核心模組的收集寫在同一個 `try` 裡，選用套件一失敗，核心模組就沒被收進 exe

## 2. 建置環境

- 用**乾淨、鎖定版本**的虛擬環境建置；❌ 不要用平常開發的環境（裝過什麼就會包進什麼）
- 選用套件只有**建置的電腦有裝**才會被包進 exe；沒裝的話對應功能在 exe 裡會失敗 → 建置腳本要檢查選用套件，缺了就報錯或明確列出「這版不含哪些功能」
- 每次都重新建置，❌ 不要用「`dist/` 裡已經有 exe」判斷要不要建置（見 [deploy-and-scripts.md](../gotchas/deploy-and-scripts.md)）
- `dist/`、`build/`、`__pycache__/`、安裝程式輸出目錄在第一個 commit 前就加進 `.gitignore`（🛡️ 建置產物由 [code-checks.md](../shared/code-checks.md) 的 commit 檢查擋）

## 3. 沒有主控台的 exe（`console=False`）

- `sys.stdout` / `sys.stderr` 是 `None`（PyInstaller 官方文件；`pythonw.exe` 也一樣）
- 程式一開始就設定 log 檔（使用者資料夾）；錯誤畫面告訴使用者 log 在哪裡
- 用到會寫 stdout / stderr 的函式庫（例：uvicorn）時，在 import 它們之前把 `None` 換成 log 檔或 `os.devnull`
- 驗證：用檔案總管雙擊或 PowerShell `Start-Process` 啟動；從終端機啟動測不出來

## 4. 安裝程式（Inno Setup 等）

- `AppId` **第一次就產生真的 GUID，之後永遠不改**：升級與解除安裝都靠它認出「同一個程式」；❌ 不要沿用範例裡的佔位值
- 產品改名 / 輸出檔名改了：grep 全部文件與腳本裡的舊名稱，一起改（起因：改名後安裝說明還寫舊的檔名）

## 5. Windows 批次檔（`.bat`）

- 開頭 `chcp 65001 >nul`（中文輸出才不會亂碼），並用 `cd /d "%~dp0.."` 切到專案根目錄（從哪裡執行都一樣）
- **每一步**後面檢查 `if errorlevel 1`，失敗就停下並顯示是哪一步失敗；❌ 不要讓失敗的步驟繼續往下跑

## 6. 檢查清單

- [ ] 動態載入的模組都用 `collect_submodules` 收集，沒有被 `try/except` 吞掉
- [ ] 在乾淨、鎖定版本的環境建置；選用套件有檢查
- [ ] 每次都重新建置，沒有沿用舊的 exe
- [ ] 沒有主控台的 exe 會寫 log 檔；用雙擊啟動測過
- [ ] 安裝程式的 `AppId` 是真的 GUID，而且和上一版相同
- [ ] 在沒裝 Python 的電腦雙擊 exe，主要功能都跑過一次
