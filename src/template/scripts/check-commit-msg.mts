#!/usr/bin/env node
/**
 * 檢查 commit message。由 scripts/git-hooks/commit-msg 呼叫。
 *
 * 用法：node scripts/check-commit-msg.mjs <commit message 檔案>
 * 擋：
 *   - AI 署名（CLAUDE.md FORBIDDEN #2）：Co-Authored-By 是 AI 工具、"Generated with/by <AI 工具>"、Anthropic 的 noreply 信箱
 *     不擋：主旨或內文正常提到工具名稱（例：「docs: 說明 Claude Code 設定」）
 *     Cursor 自己加的那幾行（見 CURSOR_TRAILERS）直接移除，不擋
 *   - 看不見的字元：BOM、零寬字元（PowerShell 5.1 寫檔預設帶 BOM，git 原樣存進主旨）
 *   - 格式（.claude/rules/shared.md 的 Git 節）：type(scope): 主旨；type 只能是規則列出的 7 種（project-rules.json 的 commitTypes 可以加），
 *     冒號後要空格；scope 不可以是子專案的目錄名稱（有自己 package.json 等的頂層目錄、workspace 的套件目錄）
 *   - 過大的 commit：程式超過 40 個檔案或 5000 行（lockfile、文件、.claude/、.cursor/、內容沒變的改名不算）→ 內文要有一行「不拆：<原因>」
 *     merge / cherry-pick / revert 進行中、merge --squash 之後不檢查大小（拆不了）
 *     已知限制：git commit --amend 時 git diff --cached 只比對被 amend 的 commit，分次 amend 可以累積超過上限（不擋）
 *   git 自己產生的 message（Merge、Revert、Reapply、fixup! / squash!）只檢查 AI 署名與看不見的字元
 *   scope 例外：依功能切套件的 monorepo，由使用者把名稱加進 project-rules.json 的 commitScopeAllow
 * 起因（格式與過大的 commit）：2026-12-08 已套用範本的專案，不少 commit 用目錄當 scope、有主旨開頭帶 BOM、
 *   上百個檔案的 commit 混了拆分與功能，之後好幾個修正都指向它；這些只寫在文件的規則兩種 AI 工具都沒守住
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const AI = '(claude|anthropic|copilot|cursor|chatgpt|openai|gpt-?\\d*|gemini|codex|devin|aider|windsurf|codeium)';
const ATTRIBUTION = [
  { re: new RegExp(`^co-authored-by:.*\\b${AI}\\b`, 'im'), label: 'Co-Authored-By AI 工具' },
  { re: new RegExp(`\\bgenerated\\s+(with|by)\\b.*\\b${AI}\\b`, 'im'), label: 'Generated with / by AI 工具' },
  { re: new RegExp(`^(made|generated)-(with|by):[ -~]*\\b${AI}\\b[ -~]*$`, 'im'), label: 'Made-with / Generated-by AI 工具' },
  { re: /noreply@anthropic\.com/i, label: 'Anthropic noreply 信箱' },
];
/**
 * Cursor 的工具在 git hook 執行前自己加的署名，不是模型寫的：模型改 message 重試還是會再加，擋下等於永遠 commit 不了。
 * 設定可以關，但雲端 agent 與部分 CLI 版本不理會（Cursor 論壇 #153228、#168258；官方回覆建議用 commit-msg hook 移除）。
 * 已知限制：雲端 agent 若在 repo 的 hook 之後才加（論壇 #156050 提到它有自己的 hook），這裡移除不到；沒有用真的 Cursor 實測。
 * 2026-12-23 實地回報：兩個專案各自在 commit-msg 加了移除步驟。只認整行完全相同的寫法，其他署名照擋。
 * Co-authored-by 只看信箱、不看名稱：Cursor CLI 2026.12.23 改用產品名稱（Grok Build），只認 Cursor 會讓每個 commit 都失敗（2026-12-24 實測）
 */
const CURSOR_TRAILERS = /^(?:co-authored-by: [^<>\r\n]+ <cursoragent@cursor\.com>|(?:made-with|generated-by): Cursor(?: <cursoragent@cursor\.com>)?)[ \t]*(?:\r?\n|$)/gim;
/** 移除 Cursor 自動加的署名行；沒有就原樣回傳 */
export function stripCursorTrailers(raw: string): string {
  const out = raw.replace(CURSOR_TRAILERS, '');
  return out === raw ? raw : out.replace(/\s+$/, '\n');
}
export const TYPES = ['feat', 'fix', 'refactor', 'docs', 'chore', 'test', 'perf'];
const INVISIBLE = /[\uFEFF\u200B-\u200D\u2060\u00AD]/;
// Reapply "…"：git 2.43 起 revert 一個 Revert 時產生的主旨（有衝突、revert --continue 時會跑 commit-msg，PR #41 審查）
const GENERATED = /^(Merge |Revert "|Reapply "|fixup! |squash! |amend! )/;
const SUBJECT = /^([A-Za-z]+)(?:\(([^()]*)\))?(!)?(:)(.*)$/;
export const LARGE = { files: 40, lines: 5000 };
// 不算進「過大」的檔案：lockfile、文件、AI 規則（.claude/、同步產生的 .cursor/）。只算程式：套用範本的第一個 commit 是 17 個檔案、約 2600 行，不會被擋
const NOT_COUNTED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum)$|^\.(claude|cursor)\/|\.(md|mdc|markdown|mdx|txt|rst|adoc)$/i;
const NOT_SPLIT = /^\s*(不拆|not split)\s*[:：]\s*\S/im;
const SCISSORS = /^# -+ >8 -+$/;
// git commit -v 在 scissors 線下面放的 diff 的各種行
const DIFF_LINE = /^($|[+\- ]|@@ |diff --git |index |(new|deleted) file mode |(old|new) mode |(dis)?similarity index |rename (from|to) |copy (from|to) |Binary files |\\ No newline)/;

export interface Staged {
  files: number;
  lines: number;
}

/** 檢查 message，回傳問題清單（空的＝通過）。staged：這次 commit 的檔案數與行數；subprojects：子專案目錄名稱 */
export function problemsOf(raw: string, { types = TYPES, subprojects = [], staged = null }: { types?: string[]; subprojects?: string[]; staged?: Staged | null } = {}): string[] {
  // git 會在 commit-msg 之後才去掉 # 註解行，先排除避免誤判。
  // git commit -v 的 diff 不是 # 開頭，放在 scissors 線（# ------------------------ >8 ------------------------）下面，
  // 用編輯器寫 message 時 git 會把這條線以下全部去掉；但 -m / -F 不經編輯器時 git 只整理空白，線與下面的內容會原樣存進 commit。
  // 所以線以下也照樣檢查（否則把署名藏在自己寫的 scissors 線下面就能 commit 進去；--cleanup=strip 時這條線只是註解，
  // 線以下就是 message，主旨也要檢查），只略過 -v 產生的 diff 行（+ - 空白開頭、diff --git、@@ 等，線以下有 diff --git 才算）：
  // staged 的程式裡有署名的字樣、diff 裡的「不拆：」不算 message。
  // 已知限制：-m 自己寫 scissors 線與 diff --git，再把署名寫成 diff 樣式的行（+、-、空白開頭等），不擋（git 不會把它當成 trailer）（PR #41、#47 審查）
  // 已知限制：-m / -F 不經編輯器時 git 不去掉 # 開頭的行（cleanup=whitespace），但這裡一律當註解略過：
  // git commit -m "#bad subject"、-F 檔案裡的 # Co-Authored-By: … 不擋（PR #47 審查）。hook 看不出這次 commit 有沒有經過編輯器；
  // 改成檢查 # 行會讓編輯器裡 git 預設的說明註解（# Please enter the commit message…）被當成內容
  const all = raw.replace(/\r\n/g, '\n').split('\n');
  const cut = all.findIndex((line) => SCISSORS.test(line));
  const above = cut >= 0 ? all.slice(0, cut) : all;
  const below = cut >= 0 ? all.slice(cut) : [];
  const verboseDiff = below.some((line) => line.startsWith('diff --git '));
  const message = [...above, ...below.filter((line) => !(verboseDiff && DIFF_LINE.test(line)))].filter((line) => !line.startsWith('#')).join('\n');
  const problems: string[] = [];
  const ai = ATTRIBUTION.filter((r) => r.re.test(message));
  if (ai.length) problems.push(`commit message 含有 AI 署名（${ai.map((h) => h.label).join('、')}）：專案規則禁止在 commit 加任何 AI 署名（CLAUDE.md FORBIDDEN #2），請移除 / contains AI attribution; remove it`);
  // 主旨：線以上有內容就取線以上的第一行（-v 經編輯器時一定是這樣）；線以上是空的（--cleanup=strip -F、線放第一行）就取線以下
  // 第一個非 # 行、不略過 diff 樣式的行：git 存進 commit 的主旨就是它（PR #47 審查：先略過 diff 行，自己寫 diff --git 就能藏住不合格式的主旨）
  const firstLine = (ls: string[]): string | undefined => ls.find((l) => !l.startsWith('#') && l.trim());
  // 線以上空的、線以下是 -v 的 diff：git commit -v 在編輯器留空（放棄 commit）是這樣，git 會截掉線以下、因為空 message 中止。
  // 不拿 diff 行當主旨報錯（會讓人以為主旨寫錯，PR #48 審查）；--cleanup=strip -F 自己寫的同一種內容也照樣擋
  if (firstLine(above) === undefined && verboseDiff) {
    problems.push('scissors 線以上沒有主旨：git commit -v 時線以下的 diff 會被去掉，message 是空的。要放棄 commit 就不用理會這則訊息；要 commit 請在線以上寫 type(scope): 主旨 / there is no subject above the scissors line');
    return problems;
  }
  const subject = firstLine(above) ?? firstLine(below) ?? '';
  // 內文（找「不拆：」）：略過 diff 行之後、主旨以下的行；主旨本身是 diff 樣式的行（不在 message 裡）時整份都算內文
  const lines = message.split('\n');
  const at = lines.indexOf(subject);
  const body = (at >= 0 ? lines.slice(at + 1) : lines).join('\n');
  if (INVISIBLE.test(subject)) problems.push('主旨有看不見的字元（BOM 或零寬字元）：PowerShell 5.1 的 Set-Content / Out-File 寫檔預設帶 BOM，改用 git commit -F 讀不帶 BOM 的檔案，或直接用 -m / the subject has an invisible character (BOM or zero-width); PowerShell 5.1 writes a BOM by default');
  if (!subject || GENERATED.test(subject)) return problems;

  const m = subject.replace(INVISIBLE, '').match(SUBJECT);
  const format = `格式是 type(scope): 主旨，type 用 ${types.join(' / ')}（.claude/rules/shared.md 的 Git 節） / use type(scope): subject with one of these types`;
  if (!m) problems.push(`主旨不符合 Conventional Commits：${subject.trim().slice(0, 60)}；${format}`);
  else {
    const [, type, scope, , , rest] = m;
    if (!types.includes(type)) problems.push(`type「${type}」不在允許清單；${format}。純文件用 docs，建置 / CI 設定用 chore 或 fix 加 scope（例 fix(ci):）；專案真的需要別的 type，由使用者加進 project-rules.json 的 commitTypes / type "${type}" is not allowed`);
    if (!/^ \S/.test(rest)) problems.push(`冒號後面要一個空格再接主旨：${subject.trim().slice(0, 60)} / put one space after the colon, then the subject`);
    const dirs = (scope ?? '').split(/[,/]/).map((s) => s.trim()).filter((s) => subprojects.includes(s));
    if (dirs.length) problems.push(`scope「${dirs.join('、')}」是子專案目錄名稱：scope 寫「功能」不寫「目錄」，例 feat(order):、fix(auth):（.claude/rules/shared.md 的 Git 節）；套件本來就依功能切（packages/order 就是 order 功能）→ 由使用者把名稱加進 project-rules.json 的 commitScopeAllow / the scope is a directory name; name the feature instead (if packages are split by feature, the user can list the name in commitScopeAllow)`);
  }
  if (staged && (staged.files > LARGE.files || staged.lines > LARGE.lines) && !NOT_SPLIT.test(body)) {
    problems.push(`這個 commit 有 ${staged.files} 個檔案、${staged.lines} 行（上限 ${LARGE.files} 個檔案或 ${LARGE.lines} 行，lockfile、文件、.claude/、.cursor/ 不算）：先照 .claude/docs/shared/commit-split.md 拆開（拆分、改名與功能改動分開）；確定不能拆，就在內文加一行「不拆：<原因>」 / this commit is large; split it, or add a line "Not split: <reason>" to the body`);
  }
  return problems;
}

const git = (root: string, args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const readJson = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
};
const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** 子專案目錄名稱：有自己 package.json / pyproject.toml / go.mod / Cargo.toml 的頂層目錄，與 workspace 設定（package.json、pnpm-workspace.yaml）列出的套件目錄 */
export function subprojectsOf(root: string): string[] {
  const names = new Set<string>();
  const MANIFESTS = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'composer.json', 'Gemfile'];
  let top: fs.Dirent[] = [];
  try {
    top = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of top) if (e.isDirectory() && !e.name.startsWith('.') && MANIFESTS.some((f) => fs.existsSync(path.join(root, e.name, f)))) names.add(e.name);
  const pkg = readJson(path.join(root, 'package.json'));
  const globs: string[] = [...(Array.isArray(pkg?.workspaces) ? pkg.workspaces : Array.isArray(pkg?.workspaces?.packages) ? pkg.workspaces.packages : [])];
  try {
    const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
    for (const m of yaml.matchAll(/^\s*-\s*["']?([^"'#\n]+?)["']?\s*$/gm)) globs.push(m[1]);
  } catch {
    // 沒有 pnpm workspace
  }
  // 只展開 a/* 與 a/b 兩種寫法（實務上的 workspace 幾乎都是這樣）；! 開頭的排除規則略過
  for (const g of globs.filter((x) => typeof x === 'string' && !x.startsWith('!'))) {
    const clean = g.replace(/^\.\//, '').replace(/\/+$/, '');
    if (/^[^*]+\/\*{1,2}$/.test(clean)) {
      const base = path.join(root, clean.replace(/\/\*+$/, ''));
      try {
        for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) names.add(e.name);
      } catch {
        // 目錄不存在
      }
    } else if (!clean.includes('*') && isDir(path.join(root, clean))) names.add(path.basename(clean));
  }
  return [...names];
}

/** 這次 commit 的檔案數與行數（commit-msg 執行時 index 還是要 commit 的內容）；讀不到 → null（不檢查） */
export function stagedSize(root: string): Staged | null {
  const r = git(root, ['diff', '--cached', '--numstat', '-M', '-z']);
  if (r.status !== 0) return null;
  let files = 0;
  let lines = 0;
  // -z：一般是「加\t刪\t路徑\0」；改名是「加\t刪\t\0舊路徑\0新路徑\0」
  const parts = r.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/s);
    if (!m) continue;
    let file = m[3];
    if (!file) {
      file = parts[i + 2] ?? '';
      i += 2;
      // 內容完全相同（0 行增刪）的改名不算檔案數：純改名本來就該跟功能分開 commit，不要因此被當成過大（PR #41 審查）
      if (m[1] === '0' && m[2] === '0') continue;
    }
    if (NOT_COUNTED.test(file)) continue;
    files++;
    if (m[1] !== '-') lines += Number(m[1]) + Number(m[2]);
  }
  return { files, lines };
}

/**
 * 這次 commit 拆不了 → 不檢查大小，回傳原因；一般 commit → null。
 * merge / cherry-pick / revert 進行中（MERGE_HEAD、CHERRY_PICK_HEAD、REVERT_HEAD）、merge --squash 之後（SQUASH_MSG）：
 * git diff --cached 是對方分支或原本 commit 帶進來的全部檔案，拆不了（PR #41 審查）。
 * squash 的預設 message「Squashed commit of the following:」不算 git 產生的格式，照樣要改成 type(scope): 主旨
 * 已知限制：merge --squash 後用 restore --staged 放棄（不是 git reset），SQUASH_MSG 會留著，下一個 commit 也不檢查大小（PR #47 審查）
 */
export function unsplittable(root: string): string | null {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) if (git(root, ['rev-parse', '-q', '--verify', ref]).status === 0) return ref;
  // --git-path 回傳相對於 cwd（root）的路徑；worktree 也找得到正確的 .git 目錄
  const squash = git(root, ['rev-parse', '--git-path', 'SQUASH_MSG']).stdout?.trim();
  if (squash && fs.existsSync(path.resolve(root, squash))) return 'SQUASH_MSG';
  return null;
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const file = process.argv[2];
  if (!file) {
    console.error('用法：node scripts/check-commit-msg.mjs <commit message 檔案>');
    process.exit(2);
  }
  // git hook 在 repo 最上層執行（範本 repo 自己是從 template/scripts/ 呼叫）
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).stdout?.trim() || process.cwd();
  const rules = readJson(path.join(root, '.claude', 'hooks', 'project-rules.json'));
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);
  const allowed = strings(rules?.commitScopeAllow);
  const subprojects = subprojectsOf(root).filter((s) => !allowed.includes(s));
  const raw = fs.readFileSync(file, 'utf8');
  const message = stripCursorTrailers(raw);
  if (message !== raw) {
    fs.writeFileSync(file, message);
    console.error('ℹ 已移除 Cursor 自動加在 commit message 的署名 / removed the attribution Cursor added to the commit message');
  }
  const problems = problemsOf(message, { types: [...TYPES, ...strings(rules?.commitTypes)], subprojects, staged: unsplittable(root) ? null : stagedSize(root) });
  if (problems.length) {
    console.error('✗ commit message 不符合規則，commit 已取消 / The commit message breaks the rules. Commit cancelled:');
    problems.forEach((p) => console.error(`  - ${p}`));
    console.error('  → 改好 message 再 commit 一次；不可以用 --no-verify 跳過 / fix the message and commit again; never bypass with --no-verify');
    process.exit(1);
  }
}
