#!/usr/bin/env node
/**
 * 從權威來源（CLAUDE.md + .claude/）產生 Cursor 規則 —— Single Source of Truth。
 *
 *   CLAUDE.md                    → .cursor/rules/00-project-overview.mdc  （alwaysApply）
 *   .claude/rules/**\/<name>.md  → .cursor/rules/**\/<name>.mdc           （有 paths → globs；沒有 → alwaysApply）
 *   .claude/docs/**\/*.md        → .cursor/rules/docs/**\/*.mdc           （Agent 依 description 按需讀取）
 *   .claude/skills/<s>/SKILL.md  → 不產生：Cursor 2.4+ 直接讀 .claude/skills/（SKILLS_TO_COMMANDS 可改回產生 .cursor/commands/）
 *
 * 用法：
 *   node scripts/sync-cursor-rules.mjs          產生 / 更新
 *   node scripts/sync-cursor-rules.mjs --check  只檢查是否同步（不寫檔；不同步 exit 1，可放 pre-commit / CI）
 *   node scripts/sync-cursor-rules.mjs --check --strict  套用範本的驗收：再加上【填寫】全部填完、trust.json 的 checkCommand 已設定、
 *                                                        git hooks 已啟用，任一項沒做到 exit 1（安裝步驟的最後一步；不放 pre-commit）
 *
 *   node scripts/sync-cursor-rules.mjs --force  連「被手動改過的 .mdc」也覆蓋（先把修改搬回 .claude/ 再用）
 *
 * 同時檢查來源檔：行數上限（LIMITS）、每次載入的合計行數、控制字元。
 * 一般模式只警告；--check 模式有問題就 exit 1。
 *
 * 安全性：
 *   - 每個產生的檔案都記 hash；發現 .mdc 被手動改過（例：在 Cursor 直接編輯）就不覆蓋，避免修改遺失
 *   - 只會刪除「帶有自動產生標記」且沒被手動改過的過期檔案，手寫的 .mdc 不會被動到
 * 輸出：UTF-8（無 BOM）、LF 換行。不需要安裝任何套件。
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type FrontmatterValue = string | string[];

interface CursorFrontmatter {
  description: FrontmatterValue;
  globs?: string[];
  alwaysApply: boolean;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE_DIR = path.join(ROOT, '.claude');
const CLAUDE_MD = path.join(ROOT, 'CLAUDE.md');
const CURSOR_RULES = path.join(ROOT, '.cursor', 'rules');
const CURSOR_COMMANDS = path.join(ROOT, '.cursor', 'commands');

// skills 要不要另外產生成 .cursor/commands/<s>.md：
// Cursor 官方文件說明會直接讀 .claude/skills/（cursor.com/docs/skills），再產生一份會讓 slash command 出現兩次
// （2026-11-23 在 Cursor 2.4.21 實測確認）。只有不支援 skills 的舊版 Cursor 才需要改成 true。
const SKILLS_TO_COMMANDS = false;
const STRICT = process.argv.includes('--strict');
const CHECK_ONLY = process.argv.includes('--check') || STRICT;
const FORCE = process.argv.includes('--force');
const MARKER = '自動產生，請勿直接修改';
const NOTE_LINE = /^<!-- 自動產生，請勿直接修改：.*-->\n\n/m;

// Cursor .mdc 的 globs 寫法：'comma' = `globs: a/**,b/**`（Cursor 規則編輯器存檔的格式，已在 Cursor 2.4.21 驗證可用）；'list' = YAML 清單
const GLOBS_STYLE = 'comma' as 'comma' | 'list';

// 規則檔行數上限（檔案越長、指令越多，AI 越容易漏看）。第一個符合的生效；原因見 rules-maintenance.md
const LIMITS = [
  { match: (rel: string) => rel === 'CLAUDE.md', max: 200, label: 'CLAUDE.md' },
  { match: (rel: string) => rel.startsWith('.claude/rules/'), max: 200, label: '核心規則' },
  { match: (rel: string) => rel.startsWith('.claude/docs/gotchas/'), max: 150, label: '踩坑紀錄' },
  { match: (rel: string) => rel.startsWith('.claude/docs/'), max: 300, label: '詳細指南' },
];
const ALWAYS_LOADED_MAX = 300; // CLAUDE.md + 沒有 paths 的 rules，每次對話都會載入的合計行數
// 控制字元（不含 tab、換行）會讓 grep 把整份檔案當成 binary，AI 搜尋不到內容
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

// ---------- 檔案工具 ----------

const toPosix = (p: string) => p.split(path.sep).join('/');

function readUtf8(file: string): string {
  const buf = fs.readFileSync(file);
  const start = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0;
  const text = buf.subarray(start).toString('utf8');
  if (text.includes('�')) throw new Error(`不是有效的 UTF-8（請以 UTF-8 重新存檔）：${file}`);
  return text.replace(/\r\n/g, '\n');
}

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function walk(dir: string, filter: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) return walk(full, filter);
    return filter(ent.name) ? [full] : [];
  });
}

// ---------- frontmatter ----------

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** 依逗號切開 inline 陣列，但不切 {} 與引號內的逗號（例：["src/**\/*.{ts,tsx}", "web/**"]） */
function splitInlineArray(s: string): string[] {
  const items: string[] = [];
  let cur = '';
  let depth = 0;
  let quote: string | null = null;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      items.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  items.push(cur);
  return items.map(unquote).filter(Boolean);
}

/** 展開 brace：src/**\/*.{ts,tsx} → src/**\/*.ts、src/**\/*.tsx（Cursor 的逗號格式無法表達 brace 內的逗號） */
function expandBraces(glob: string): string[] {
  const m = glob.match(/^(.*?)\{([^{}]*)\}(.*)$/);
  return m ? m[2].split(',').flatMap((alt) => expandBraces(`${m[1]}${alt}${m[3]}`)) : [glob];
}

/** 解析簡單的 YAML frontmatter（key: value、key: [a, b]、以及 `- item` 清單） */
function parseFrontmatter(md: string): { data: Record<string, FrontmatterValue>; body: string } {
  if (!md.startsWith('---\n')) return { data: {}, body: md };
  const end = md.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: md };
  const data: Record<string, any> = {};
  let listKey: string | null = null;
  for (const line of md.slice(4, end).split('\n')) {
    const item = line.match(/^\s*-\s+(.+)$/);
    if (item && listKey) {
      data[listKey].push(unquote(item[1]));
      continue;
    }
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, raw] = kv;
    if (raw === '') {
      data[key] = [];
      listKey = key;
    } else {
      listKey = null;
      data[key] = raw.startsWith('[') ? splitInlineArray(raw.slice(1, -1)) : unquote(raw);
    }
  }
  return { data, body: md.slice(end + 4).replace(/^\n+/, '') };
}

const toArray = (v: FrontmatterValue | undefined): string[] => (Array.isArray(v) ? v : v ? [v] : []);
const firstHeading = (body: string) => body.match(/^#\s+(.+)$/m)?.[1].trim();

function cursorFrontmatter({ description, globs = [], alwaysApply }: CursorFrontmatter): string {
  const lines = ['---', `description: ${JSON.stringify(description)}`];
  if (GLOBS_STYLE === 'list' && globs.length) {
    lines.push('globs:', ...globs.map((g) => `  - ${JSON.stringify(g)}`));
  } else {
    lines.push(globs.length ? `globs: ${globs.flatMap(expandBraces).join(',')}` : 'globs:');
  }
  lines.push(`alwaysApply: ${alwaysApply}`, '---', '');
  return lines.join('\n');
}

// ---------- 路徑對應與連結改寫 ----------

/** .claude 內的檔案 → 同步後在 .cursor 的位置；其他檔案維持原位置 */
function mapToCursor(absPath: string): string {
  const rel = toPosix(path.relative(ROOT, absPath));
  let m: RegExpMatchArray | null;
  if ((m = rel.match(/^\.claude\/rules\/(.+)\.md$/))) return path.join(CURSOR_RULES, `${m[1]}.mdc`);
  if (rel === '.claude/rules') return CURSOR_RULES;
  if ((m = rel.match(/^\.claude\/docs\/(.+)\.md$/))) return path.join(CURSOR_RULES, 'docs', `${m[1]}.mdc`);
  if (rel === '.claude/docs' || rel.startsWith('.claude/docs/')) {
    return path.join(CURSOR_RULES, 'docs', rel.slice('.claude/docs'.length));
  }
  if (SKILLS_TO_COMMANDS && (m = rel.match(/^\.claude\/skills\/([^/]+)\/SKILL\.md$/))) {
    return path.join(CURSOR_COMMANDS, `${m[1]}.md`);
  }
  return absPath;
}

/** 改寫 markdown 相對連結，讓檔案搬到 .cursor 後仍指向正確位置；同時改寫內文提到的 .claude 路徑 */
function rewriteLinks(body: string, srcFile: string, destFile: string): string {
  const linked = body.replace(/\]\(([^)\s]+)\)/g, (match: string, target: string) => {
    if (/^(https?:|mailto:|#)/.test(target)) return match;
    const [p, hash] = target.split('#');
    const abs = path.resolve(path.dirname(srcFile), p);
    if (!abs.startsWith(ROOT)) return match;
    const newRel = toPosix(path.relative(path.dirname(destFile), mapToCursor(abs))) || '.';
    return `](${newRel}${hash ? `#${hash}` : ''})`;
  });
  const text = linked
    .replace(/\.claude\/rules\/([\w/-]+)\.md/g, (_: string, n: string) => `.cursor/rules/${n}.mdc`)
    .replace(/\.claude\/docs\/([\w/-]+)\.md/g, (_: string, p: string) => `.cursor/rules/docs/${p}.mdc`);
  return SKILLS_TO_COMMANDS
    ? text.replace(/\.claude\/skills\/([\w-]+)\/SKILL\.md/g, (_: string, s: string) => `.cursor/commands/${s}.md`)
    : text;
}

// ---------- 手動修改偵測 ----------

const hashOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

/** 產生後被手動改過？（舊格式沒有 hash 的檔案無法判斷，視為沒改過） */
function isHandEdited(text: string): boolean {
  const m = text.match(/；hash:([0-9a-f]{12}) -->/);
  return Boolean(m) && hashOf(text.replace(NOTE_LINE, '')) !== m![1];
}

const sourceOf = (text: string) => text.match(/：來源 (\S+)；/)?.[1] ?? '對應的 .claude/ 來源';

// ---------- 產生內容（只在記憶體） ----------

function build() {
  const out = new Map<string, string>();
  const add = (dest: string, src: string, fm: CursorFrontmatter | null, body: string) => {
    const head = fm ? cursorFrontmatter(fm) : '';
    const content = `${rewriteLinks(body, src, dest).trimEnd()}\n`;
    const note = `<!-- ${MARKER}：來源 ${toPosix(path.relative(ROOT, src))}；改完來源後執行 node scripts/sync-cursor-rules.mjs；hash:${hashOf(head + content)} -->`;
    out.set(dest, `${head}${note}\n\n${content}`);
  };

  if (fs.existsSync(CLAUDE_MD)) {
    const { body } = parseFrontmatter(readUtf8(CLAUDE_MD));
    const dest = path.join(CURSOR_RULES, '00-project-overview.mdc');
    add(dest, CLAUDE_MD, { description: '專案總覽：最高原則、禁止事項、指令、規則導覽（來自 CLAUDE.md）', alwaysApply: true }, body);
  } else {
    console.warn('⚠ 找不到 CLAUDE.md，略過 00-project-overview.mdc');
  }

  const rulesRoot = path.join(CLAUDE_DIR, 'rules');
  for (const file of walk(rulesRoot, (n) => n.endsWith('.md'))) {
    const rel = toPosix(path.relative(rulesRoot, file)).replace(/\.md$/, '');
    const { data, body } = parseFrontmatter(readUtf8(file));
    const globs = toArray(data.paths);
    const description = data.description || firstHeading(body) || rel;
    add(path.join(CURSOR_RULES, `${rel}.mdc`), file, { description, globs, alwaysApply: globs.length === 0 }, body);
  }

  const docsRoot = path.join(CLAUDE_DIR, 'docs');
  for (const file of walk(docsRoot, (n) => n.endsWith('.md'))) {
    const rel = toPosix(path.relative(docsRoot, file));
    const { data, body } = parseFrontmatter(readUtf8(file));
    const description = data.description || `詳細指南：${firstHeading(body) || rel}`;
    add(path.join(CURSOR_RULES, 'docs', rel.replace(/\.md$/, '.mdc')), file, { description, alwaysApply: false }, body);
  }

  const skillsRoot = path.join(CLAUDE_DIR, 'skills');
  if (SKILLS_TO_COMMANDS && fs.existsSync(skillsRoot)) {
    for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      const src = path.join(skillsRoot, ent.name, 'SKILL.md');
      if (!ent.isDirectory() || !fs.existsSync(src)) continue;
      add(path.join(CURSOR_COMMANDS, `${ent.name}.md`), src, null, parseFrontmatter(readUtf8(src)).body);
    }
  }
  return out;
}

// ---------- 來源檢查（Policy as Code） ----------

function lintSources() {
  const isMd = (n: string) => n.endsWith('.md');
  const files = [
    CLAUDE_MD,
    ...walk(path.join(CLAUDE_DIR, 'rules'), isMd),
    ...walk(path.join(CLAUDE_DIR, 'docs'), isMd),
    ...walk(path.join(CLAUDE_DIR, 'skills'), (n) => n === 'SKILL.md'),
  ].filter((f) => fs.existsSync(f));

  const problems: string[] = [];
  let alwaysLoaded = 0;
  for (const file of files) {
    const relPath = toPosix(path.relative(ROOT, file));
    const text = readUtf8(file);
    const lines = text.replace(/\n$/, '').split('\n');
    const badLine = lines.findIndex((l) => CONTROL_CHARS.test(l));
    if (badLine !== -1) {
      problems.push(`${relPath}:${badLine + 1} 含控制字元（grep 會把整份檔案當成 binary，AI 搜尋不到內容） / contains a control character`);
    }
    const limit = LIMITS.find((l) => l.match(relPath));
    if (limit && lines.length > limit.max) {
      problems.push(`${relPath} 有 ${lines.length} 行，超過${limit.label}上限 ${limit.max} 行，請拆分 / ${lines.length} lines, over the ${limit.max}-line limit; split it`);
    }
    const isAlways =
      file === CLAUDE_MD ||
      (relPath.startsWith('.claude/rules/') && toArray(parseFrontmatter(text).data.paths).length === 0);
    if (isAlways) alwaysLoaded += lines.length;
  }
  if (alwaysLoaded > ALWAYS_LOADED_MAX) {
    problems.push(
      `每次對話都會載入的內容（CLAUDE.md + 沒有 paths 的 rules）合計 ${alwaysLoaded} 行，超過 ${ALWAYS_LOADED_MAX} 行；` +
        '把只跟部分目錄有關的規則移到有 paths 的 rules，或把範例移到 docs',
    );
  }
  return problems;
}

const isUnfilled = (line: string) => line.includes('【填寫') || line.includes('[FILL IN');
const ruleFiles = () => [CLAUDE_MD, ...walk(CLAUDE_DIR, (n) => n.endsWith('.md'))];

/** 還沒填寫的【填寫】處數（只提醒、不擋：專案可以先用，之後再填；--strict 逐行列出並擋下） */
function remindUnfilled() {
  if (STRICT) return;
  const counts = ruleFiles().map((f): [string, number] => [f, (readIfExists(f) ?? '').split('\n').filter(isUnfilled).length]).filter(([, n]) => n > 0);
  if (!counts.length) return;
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  const top = counts.sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f, n]) => `${toPosix(path.relative(ROOT, f))}（${n}）`);
  console.log(`ℹ 還有 ${total} 處【填寫】沒填（${counts.length} 個檔案，最多的：${top.join('、')}）。沒填的地方 AI 會讀到佔位文字 / ${total} [FILL IN] placeholders left in ${counts.length} files`);
}

/**
 * --strict：套用範本的驗收。起因：2026-12-08 已套用範本的專案把「填【填寫】、設 checkCommand」標成完成，
 * 實際還有【填寫】沒填、checkCommand 是空字串；AI 自己回報完成，沒有東西檢查
 */
function strictProblems(): string[] {
  const problems: string[] = [];
  // CI 設定的【填寫】也算（CI 的安裝步驟沒填，checkCommand 在 CI 會因為沒裝相依被略過，PR #41 審查）
  const ciFiles = [...walk(path.join(ROOT, '.github'), () => true), ...walk(path.join(ROOT, '.gitlab'), () => true), path.join(ROOT, '.gitlab-ci.yml')];
  for (const f of [...ruleFiles(), ...ciFiles]) {
    (readIfExists(f) ?? '').split('\n').forEach((line, i) => {
      if (isUnfilled(line)) problems.push(`${toPosix(path.relative(ROOT, f))}:${i + 1} 還沒填寫（填好，或不採用就改寫成「不採用：原因」） / not filled in：${line.trim().slice(0, 80)}`);
    });
  }
  const trustFile = path.join(CLAUDE_DIR, 'trust.json');
  if (fs.existsSync(trustFile)) {
    let command: unknown = '';
    try {
      command = JSON.parse(readIfExists(trustFile) ?? '').checkCommand;
    } catch {
      problems.push('.claude/trust.json 不是有效的 JSON / is not valid JSON');
    }
    if (!command) problems.push('.claude/trust.json 的 checkCommand 沒有設定：改完程式不會自動檢查（node scripts/trust.mjs 會列出建議值；由使用者決定） / checkCommand is not set');
  }
  // 範本的 git hooks 有沒有啟用（同 trust.mjs 的 gitHooksActive；這支不 import 別的腳本，只升級這支也能用）
  if (fs.existsSync(path.join(ROOT, 'scripts', 'git-hooks', 'pre-commit'))) {
    const git = (args: string[]) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';
    const dir = git(['config', '--get', 'core.hooksPath']) || git(['rev-parse', '--git-path', 'hooks']);
    const hooks = dir ? path.resolve(ROOT, dir) : '';
    // husky v9：core.hooksPath 是 .husky/_，裡面的 pre-commit 只是轉呼叫 .husky/pre-commit
    const text = hooks ? `${readIfExists(path.join(hooks, 'pre-commit')) ?? ''}${path.basename(hooks) === '_' ? (readIfExists(path.join(hooks, '..', 'pre-commit')) ?? '') : ''}` : '';
    if (!/check-staged-secrets/.test(text)) {
      problems.push('git hooks 沒有啟用：git config core.hooksPath scripts/git-hooks（改防護設定，使用者同意才執行） / git hooks are not enabled');
    }
    // core.hooksPath 是每個 clone 自己的設定：新 clone、雲端 agent（每次重新 clone）都沒有。
    //   2026-12-17 實地回報：3 個套用範本的專案都沒有 prepare，雲端 agent 的 commit 沒寫「不拆：」也進了版控
    const pkg = readIfExists(path.join(ROOT, 'package.json'));
    if (pkg !== null) {
      let scripts: Record<string, unknown> = {};
      try {
        scripts = JSON.parse(pkg).scripts ?? {};
      } catch {
        // package.json 壞掉交給專案自己的工具報錯
      }
      if (!/core\.hooksPath|husky/.test(`${scripts.prepare ?? ''} ${scripts.postinstall ?? ''}`)) {
        problems.push('package.json 沒有 prepare 設定 git hooks：新 clone 與雲端 agent 不會啟用，加 "prepare": "git config core.hooksPath scripts/git-hooks || exit 0"（改防護設定，使用者同意才加） / package.json has no prepare script that enables the git hooks, so fresh clones and cloud agents skip them');
      }
    }
  }
  return problems;
}

// ---------- 主流程 ----------

const problems = lintSources();
if (problems.length) {
  console.error('⚠ 規則檔檢查未通過（拆分方式見 .claude/docs/shared/rules-maintenance.md「檔案大小與拆分」） / Rule file check failed (see rules-maintenance.md):');
  problems.forEach((p) => console.error(`  - ${p}`));
}

const out = build();
const onDisk = [...walk(CURSOR_RULES, (n) => n.endsWith('.mdc')), ...walk(CURSOR_COMMANDS, (n) => n.endsWith('.md'))];
const generatedOnDisk = onDisk.filter((f) => readIfExists(f)?.includes(MARKER));
const rel = (f: string) => toPosix(path.relative(ROOT, f));

// 覆蓋 / 刪除會遺失內容的檔案：被手動改過的產生檔，或剛好與產生路徑同名的手寫檔
const isConflict = (f: string) => {
  const cur = readIfExists(f);
  return cur !== null && (!cur.includes(MARKER) || isHandEdited(cur));
};
const staleAll = generatedOnDisk.filter((f) => !out.has(f));
const changedAll = [...out.keys()].filter((f) => readIfExists(f) !== out.get(f));
const conflicts = FORCE ? [] : [...changedAll, ...staleAll].filter(isConflict);
const stale = staleAll.filter((f) => !conflicts.includes(f));
const changed = changedAll.filter((f) => !conflicts.includes(f));

// 手寫的 Cursor 規則（沒有產生標記）：Claude Code 看不到，提醒但不擋
const handwritten = onDisk.filter((f) => !out.has(f) && !generatedOnDisk.includes(f));
handwritten.forEach((f) => console.warn(`ℹ 手寫的 Cursor 規則（Claude Code 看不到）：${rel(f)}；兩邊都需要的話請搬到 .claude/`));

function reportConflicts(log: (message: string) => void) {
  conflicts.forEach((f) => {
    const cur = readIfExists(f);
    if (!out.has(f)) {
      log(`✗ 來源已刪除，但這個檔案被手動修改過，未刪除：${rel(f)} → 確認內容不需要後執行 --force 刪除，或搬到 .claude/ 成為新的來源`);
      return;
    }
    const src = cur!.includes(MARKER) ? sourceOf(cur!) : '對應的 .claude/ 來源';
    log(`✗ 被手動修改過，未覆蓋：${rel(f)} → 請把修改搬回 ${src}，再執行 node scripts/sync-cursor-rules.mjs --force / Edited by hand, not overwritten: move the change to the .claude/ source, then run with --force`);
  });
}

if (CHECK_ONLY) {
  if (changed.length === 0 && stale.length === 0 && conflicts.length === 0) {
    remindUnfilled();
    console.log(`✓ .cursor 規則已與 .claude 同步（${out.size} 個檔案）`);
    const unfinished = STRICT ? strictProblems() : [];
    if (unfinished.length) {
      console.error(`✗ 範本還沒套用完成（${unfinished.length} 項） / The template is not fully set up:`);
      unfinished.forEach((p) => console.error(`  - ${p}`));
    } else if (STRICT) console.log('✓ 套用完成：規則檔與 CI 設定的【填寫】都填完、checkCommand 已設定、git hooks 已啟用 / setup complete');
    process.exit(problems.length || unfinished.length ? 1 : 0);
  }
  changed.forEach((f) => console.error(`✗ 需要更新 / needs update：${rel(f)}`));
  stale.forEach((f) => console.error(`✗ 來源已刪除，應移除 / source deleted, remove：${rel(f)}`));
  reportConflicts(console.error);
  console.error('\n請執行 / Run：node scripts/sync-cursor-rules.mjs');
  process.exit(1);
}

reportConflicts(console.error);
if (conflicts.length || problems.length) process.exitCode = 1;

for (const f of changed) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, out.get(f)!, 'utf8');
  console.log(`✓ 更新  ${rel(f)}`);
}
for (const f of stale) {
  fs.rmSync(f);
  const dir = path.dirname(f);
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  console.log(`✓ 移除  ${rel(f)}（來源已不存在，或設定為不再產生）`);
}
remindUnfilled();
console.log(
  `完成：共 ${out.size} 個檔案，更新 ${changed.length}、移除 ${stale.length}` +
    (conflicts.length ? `、${conflicts.length} 個因手動修改未覆蓋。` : '。'),
);
