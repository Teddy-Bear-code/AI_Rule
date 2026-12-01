# commit 時的程式碼檢查

> 🛡️ `scripts/check-staged-code.mjs` 在 pre-commit 掃描**即將 commit 的新增內容**，擋下文字就看得出來的問題。

## 內建規則

| id | 擋什麼 | 為什麼 |
|---|---|---|
| `build-artifacts` | exe、dll、msi、pyc、pyz、apk、ipa、`node_modules/`、`__pycache__/` 等建置產物 | 進了 git 歷史就刪不掉，repo 會一直很大 |
| `cors-wildcard` | `Access-Control-Allow-Origin: *`、`allow_origins=["*"]`、`origin: '*'` | 任何網站都能帶著使用者的身分呼叫 API（見 [web-security.md](../backend/web-security.md)） |
| `tar-extractall` | 用了 `tarfile` 的 Python 檔案裡，`extractall()` 沒有 `filter` | 壓縮檔內的 `../` 路徑會寫到任意位置（見 [file-handling.md](../backend/file-handling.md)） |
| `yaml-unsafe-load` | Python 的 `yaml.unsafe_load`、`Loader=yaml.Loader` / `UnsafeLoader`（`yaml.safe_load` 不擋） | 讀到惡意的 YAML 檔會執行裡面的程式碼（見 [python.md](../../rules/python.md)） |
| `runtime-pip-install` | Python 程式裡呼叫 `pip install`（`scripts/`、`tools/`、`ci/`、`build*.py`、`setup.py` 等建置腳本不檢查） | 使用者電腦上裝到的版本無法控制，打包後的 exe 也裝不了（見 [python.md](../../rules/python.md)） |
| `hooks-deps-disabled` | `eslint-disable` 關掉 `react-hooks/exhaustive-deps`、`rules-of-hooks`、`@tanstack/query/exhaustive-deps`；ESLint 設定把它們設成 `off`；不寫規則名的 `eslint-disable-line` / `-next-line`（整檔的 `/* eslint-disable */` 不擋） | 依賴陣列漏掉值，畫面會拿舊資料做事（見 [frontend.md](../../rules/frontend.md)「生命週期」） |

- 只收**幾乎不會誤判**的寫法：用實際專案的完整 git 歷史驗證過，沒有誤判；Markdown 等文件裡的範例不檢查
- 要看前後文才能判斷的（subprocess 有沒有 timeout、檔名有沒有清理、領獎勵是不是原子操作）不在這裡，靠 AI 照規則做、code review 與測試

## 例外

- 確定沒問題的那一行：加上 `code-check:allow` 註解
- 整條規則不適用這個專案：`.claude/hooks/project-rules.json` 的 `codeDisable` 加上規則 id（例：`["cors-wildcard"]`）
- ❌ 不要用 `git commit --no-verify` 跳過

## 加專案自己的規則

在 `project-rules.json` 的 `code` 加一條（格式照檔案裡的範例），**使用者同意才加**：

- `pattern`：比對新增的每一行（正規表示式）；`files`：限定檔名（可省略）
- `bad`（該擋的例子）與 `good`（相近但不該擋的例子）**必填**，🛡️ `check-guardrails.mjs` 會驗證
- 比對要窄：誤擋太多，大家就會開始跳過檢查
- `reason` 寫成「問題 → 正確做法」（例：「後端用了 console.log → 改用注入的 logger」）：只寫問題時，AI 被擋下 5 次有 4 次直接加 `code-check:allow` 繞過；寫出做法後 0/5（2026-11-30 實測）
