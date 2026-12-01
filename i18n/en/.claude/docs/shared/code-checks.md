# Code checks at commit time

> 🛡️ `scripts/check-staged-code.mjs` runs in pre-commit, scans **what is being added in this commit**, and blocks problems you can spot from the text alone.

## Built-in rules

| id | Blocks | Why |
|---|---|---|
| `build-artifacts` | Build artifacts such as exe, dll, msi, pyc, pyz, apk, ipa, `node_modules/`, `__pycache__/` | Once in git history they can't be removed, and the repo stays large |
| `cors-wildcard` | `Access-Control-Allow-Origin: *`, `allow_origins=["*"]`, `origin: '*'` | Any website can call the API with the user's identity (see [web-security.md](../backend/web-security.md)) |
| `tar-extractall` | In Python files that use `tarfile`, `extractall()` without `filter` | A `../` path inside the archive writes anywhere (see [file-handling.md](../backend/file-handling.md)) |
| `yaml-unsafe-load` | Python `yaml.unsafe_load`, `Loader=yaml.Loader` / `UnsafeLoader` (`yaml.safe_load` is not blocked) | A malicious YAML file runs the code inside it (see [python.md](../../rules/python.md)) |
| `runtime-pip-install` | Python code that calls `pip install` (build scripts such as `scripts/`, `tools/`, `ci/`, `build*.py`, `setup.py` are not checked) | You can't control what version ends up on the user's computer, and a packaged exe can't install anything (see [python.md](../../rules/python.md)) |
| `hooks-deps-disabled` | `eslint-disable` that turns off `react-hooks/exhaustive-deps`, `rules-of-hooks`, `@tanstack/query/exhaustive-deps`; ESLint config that sets them to `off`; `eslint-disable-line` / `-next-line` without a rule name (a whole-file `/* eslint-disable */` is not blocked) | A value missing from a dependency array makes the screen act on stale data (see "Lifecycle" in [frontend.md](../../rules/frontend.md)) |

- Only patterns that **almost never misfire** are included: checked against the full git history of real projects with no false positives; examples inside Markdown and other docs are not checked
- Things that need context (does subprocess have a timeout, is the file name sanitized, is claiming a reward atomic) are not here; they rely on the AI following the rules, code review, and tests

## Exceptions

- A line that is definitely fine: add a `code-check:allow` comment
- A whole rule doesn't fit this project: add the rule id to `codeDisable` in `.claude/hooks/project-rules.json` (e.g. `["cors-wildcard"]`)
- ❌ Don't skip it with `git commit --no-verify`

## Adding the project's own rules

Add an entry to `code` in `project-rules.json` (follow the example in the file), **only with the user's approval**:

- `pattern`: matched against each added line (regular expression); `files`: limits which file names (optional)
- `bad` (examples to block) and `good` (similar examples not to block) are **required**; 🛡️ `check-guardrails.mjs` verifies them
- Keep the match narrow: if it blocks too much, people start skipping the check
- Write `reason` as "problem → the right way" (e.g. "console.log in the backend → use the injected logger"): with only the problem, the AI added `code-check:allow` to get around it 4 times out of 5; with the fix spelled out, 0 of 5 (tested 2026-11-30)
