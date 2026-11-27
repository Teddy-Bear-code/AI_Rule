# Python packaging: exe, installers, build scripts

> Read this before packaging an exe with PyInstaller (or a similar tool), making an installer, or writing build scripts. The rules summary is in [python.md](../../rules/python.md).
> **None of these show up in the dev environment**: `python app.py` works, and only the packaged exe breaks.

## 1. List dynamically loaded modules explicitly

- Modules loaded with `importlib` or by string are invisible to the packager → the exe fails with `ModuleNotFoundError` only when it reaches them
- List them with `collect_submodules("package")` or `hiddenimports`; ❌ don't write the list by hand (you will miss modules you add later)
- ❌ Don't put the collection inside `try/except: pass`: when an earlier line fails, every later collection is skipped, and the build output doesn't show it
- Origin (real project): collecting an optional Windows package and the core modules were in the same `try`; when the optional package failed, the core modules were left out of the exe

## 2. Build environment

- Build in a **clean, pinned** virtual environment; ❌ not your everyday dev environment (whatever you installed there gets packaged)
- Optional packages end up in the exe **only if they are installed on the build machine**; if not, those features fail in the exe → the build script must check optional packages and fail, or clearly list "features not included in this build"
- Always rebuild; ❌ don't decide whether to build by "there is already an exe in `dist/`" (see [deploy-and-scripts.md](../gotchas/deploy-and-scripts.md))
- Add `dist/`, `build/`, `__pycache__/`, and the installer output directory to `.gitignore` before the first commit (🛡️ build artifacts are blocked by the commit check in [code-checks.md](../shared/code-checks.md))

## 3. Exes without a console (`console=False`)

- `sys.stdout` / `sys.stderr` are `None` (PyInstaller docs; `pythonw.exe` behaves the same)
- Set up a log file (in the user's data folder) at the very start; error screens tell the user where the log is
- When you use libraries that write to stdout / stderr (e.g. uvicorn), replace `None` with the log file or `os.devnull` before importing them
- Verify: launch with a double-click in File Explorer or PowerShell `Start-Process`; launching from a terminal doesn't show the problem

## 4. Installers (Inno Setup etc.)

- Generate a real GUID for `AppId` **the first time, and never change it**: upgrades and uninstalls use it to recognize "the same program"; ❌ don't keep the placeholder from an example
- When the product name / output file name changes: grep every doc and script for the old name and change them together (origin: after a rename, the install guide still named the old file)

## 5. Windows batch files (`.bat`)

- Start with `chcp 65001 >nul` (so CJK output isn't garbled), and use `cd /d "%~dp0.."` to switch to the project root (works the same from anywhere)
- Check `if errorlevel 1` after **every step**; on failure, stop and show which step failed; ❌ don't let a failed step carry on

## 6. Checklist

- [ ] Every dynamically loaded module is collected with `collect_submodules`, and no `try/except` swallows failures
- [ ] Built in a clean, pinned environment; optional packages are checked
- [ ] Always rebuilt; no old exe reused
- [ ] The exe without a console writes a log file; tested by double-clicking
- [ ] The installer's `AppId` is a real GUID and matches the previous release
- [ ] Double-clicked the exe on a computer without Python and ran every main feature once
