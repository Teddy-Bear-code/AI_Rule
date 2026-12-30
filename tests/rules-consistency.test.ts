// 規則內容的一致性：規則寫的事和程式 / 設定 / 其他規則對得上（寫了但不是真的的規則比沒寫更糟）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { brokenLinks, frontmatterOf, listFiles, read, RULE_ROOT, runHook, sync, TEMPLATE } from './helpers.ts';

const T = TEMPLATE;
const mdFiles = listFiles(T, '', (f) => /\.(md|mdc)$/.test(f));
const sourceMd = mdFiles.filter((f) => f.endsWith('.md') && !f.startsWith('.cursor/'));
const ruleFiles = listFiles(T, '.claude/rules', (f) => f.endsWith('.md'));
const docFiles = listFiles(T, '.claude/docs', (f) => f.endsWith('.md'));
/** settings.json 裡用到的部分 */
interface HookEntry {
  matcher?: string;
  hooks: { command: string }[];
}
interface Settings {
  permissions: { ask: string[]; deny: string[] };
  hooks: Record<string, HookEntry[]>;
}

const settings: Settings = JSON.parse(read(T, '.claude/settings.json'));

/** 第一個沒有語言標記的 code block（目錄樹）：只看開頭的 ```，前面 ```bash 區塊結尾的 ``` 不算 */
function firstPlainBlock(text: string): string {
  let lang: string | null = null;
  const body: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const fence = line.trim().startsWith('```');
    if (lang === null) {
      if (fence) lang = line.trim().slice(3);
    } else if (fence) {
      if (lang === '') return body.join('\n');
      lang = null;
      body.length = 0;
    } else if (lang === '') body.push(line);
  }
  throw new Error('找不到沒有語言標記的 code block');
}

/** 讀 rule 的 paths（只處理範本用到的清單寫法） */
const pathsOf = (rel: string): string[] => [...(frontmatterOf(read(T, rel)) ?? '').matchAll(/^\s*-\s+"?([^"\n]+)"?$/gm)].map((m) => m[1]);

describe('連結與檔案', () => {
  test('範本裡所有 markdown 相對連結都指得到檔案', () => {
    assert.deepEqual(brokenLinks(T, mdFiles), []);
  });

  test('根目錄 README（中英）與 CLAUDE.md 的連結都指得到檔案', () => {
    assert.deepEqual(brokenLinks(RULE_ROOT, ['README.md', 'README.zh-TW.md', 'CLAUDE.md', 'SECURITY.md']), []);
  });

  test('範本內沒有控制字元（會讓 grep 把檔案當 binary）', () => {
    const bad = listFiles(T).filter((f) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(read(T, f)));
    assert.deepEqual(bad, []);
  });

  test('範本的 .cursor 已與來源同步、大小檢查通過', () => {
    const r = sync(T, '--check');
    assert.equal(r.code, 0, r.out);
  });

  test('規則提到的腳本 / hook 檔案都存在（【填寫】範例行除外）', () => {
    const missing = [];
    for (const f of [...sourceMd, 'AGENTS.md']) {
      for (const line of read(T, f).split('\n')) {
        if (line.includes('【填寫')) continue;
        for (const m of line.matchAll(/(?:scripts|\.claude\/hooks)\/[\w./-]*[\w-]/g)) {
          const ref = m[0];
          if (ref.includes('*') || ref.endsWith('/')) continue;
          if (!fs.existsSync(path.join(T, ref))) missing.push(`${f}: ${ref}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  test('.claude/README.md 與根目錄 README 的目錄樹列出的檔名都存在', () => {
    const names = new Set([...listFiles(T), ...listFiles(RULE_ROOT, '', (f) => !f.startsWith('tests/'))].map((f) => path.basename(f)));
    const missing: string[] = [];
    for (const [root, f] of [[T, '.claude/README.md'], [RULE_ROOT, 'README.md']]) {
      const tree = firstPlainBlock(read(root, f));
      for (const m of tree.matchAll(/[\w-]+\.(?:mjs|mts|ts|md|json|mdc)\b/g)) if (!names.has(m[0])) missing.push(`${f}: ${m[0]}`);
    }
    assert.deepEqual(missing, []);
  });
});

describe('規則檔結構', () => {
  test('每份 rules 都有 description', () => {
    for (const f of ruleFiles) assert.match(frontmatterOf(read(T, f)) ?? '', /^description: .+/m, f);
  });

  test('每份 docs 都有標題；gotchas 主題檔都有 description（Cursor 靠它挑檔）', () => {
    for (const f of docFiles) assert.match(read(T, f), /^# .+/m, f);
    for (const f of docFiles.filter((d) => d.startsWith('.claude/docs/gotchas/'))) {
      assert.match(frontmatterOf(read(T, f)) ?? '', /^description: .+/m, f);
    }
  });

  test('paths 實際命中預期的檔案', () => {
    const SAMPLES = {
      'backend/src/main.ts': ['backend'],
      'backend/src/database/migrations/1700000000000-Init.ts': ['backend', 'database'],
      'backend/src/modules/orders/entities/order.entity.ts': ['backend', 'database'],
      'infra/db/001_init.sql': ['database'],
      'frontend/src/App.tsx': ['frontend'],
      'mobile/src/App.tsx': ['frontend', 'mobile'],
      'packages/shared/src/money.ts': ['frontend'],
      'ios/App/Info.plist': ['mobile-native'],
      'android/app/build.gradle': ['mobile-native'],
      'app.json': ['mobile-native'],
      'app.config.ts': ['mobile-native'],
      'eas.json': ['mobile-native'],
      'converter/handlers/pdf.py': ['python'],
      'backend/app/main.py': ['backend', 'python'],
      'pyproject.toml': ['python'],
      'requirements-build.txt': ['python'],
      'scripts/app.spec': ['python'],
      'scripts/installer.iss': ['python'],
      'docs/plan/feature-x.md': ['plan-docs'],
      'README.md': [],
    };
    const scoped = ruleFiles.map((f) => ({ name: path.basename(f, '.md'), paths: pathsOf(f) })).filter((r) => r.paths.length);
    for (const [file, expected] of Object.entries(SAMPLES)) {
      const hit = scoped.filter((r) => r.paths.some((p) => path.posix.matchesGlob(file, p))).map((r) => r.name).sort();
      assert.deepEqual(hit, [...expected].sort(), file);
    }
  });

  test('只有 shared.md 沒有 paths（每次載入的內容要少）', () => {
    const always = ruleFiles.filter((f) => pathsOf(f).length === 0);
    assert.deepEqual(always, ['.claude/rules/shared.md']);
  });

  test('CLAUDE.md「規則檔導覽」列出每一份 rules', () => {
    const claude = read(T, 'CLAUDE.md');
    for (const f of ruleFiles) assert.ok(claude.includes(`](${f})`), `CLAUDE.md 沒有連到 ${f}`);
  });

  test('每份 docs 至少被一個其他檔案連到（沒有孤兒文件）', () => {
    const all = sourceMd.map((f) => [f, read(T, f)]);
    const orphans = docFiles.filter((doc) => {
      const base = path.basename(doc);
      return !all.some(([f, text]) => f !== doc && text.includes(`${base})`));
    });
    assert.deepEqual(orphans, []);
  });

  test('gotchas 索引與實際檔案一致', () => {
    const index = read(T, '.claude/docs/gotchas/README.md');
    const listed = [...index.matchAll(/^\| \[([\w-]+\.md)\]/gm)].map((m) => m[1]).sort();
    const actual = docFiles.filter((f) => f.startsWith('.claude/docs/gotchas/') && !f.endsWith('README.md')).map((f) => path.basename(f)).sort();
    assert.deepEqual(listed, actual);
  });
});

describe('同一件事在不同地方寫的數字要一致', () => {
  const script = read(T, 'scripts/sync-cursor-rules.mjs');
  const limitOf = (label: string): number => Number(script.match(new RegExp(`max: (\\d+), label: '${label}'`))![1]);
  const LIMITS = {
    claude: limitOf('CLAUDE.md'),
    rules: limitOf('核心規則'),
    docs: limitOf('詳細指南'),
    gotchas: limitOf('踩坑紀錄'),
    always: Number(script.match(/ALWAYS_LOADED_MAX = (\d+)/)![1]),
  };

  test('規則檔上限：腳本 = CLAUDE.md = rules-maintenance = gotchas 索引 = 每份 gotchas', () => {
    const m = read(T, 'CLAUDE.md').match(/CLAUDE\.md ≤(\d+)、每份 rules ≤(\d+)、每份 docs ≤(\d+)、每份 gotchas ≤(\d+)/);
    assert.deepEqual(m!.slice(1).map(Number), [LIMITS.claude, LIMITS.rules, LIMITS.docs, LIMITS.gotchas], 'CLAUDE.md');

    const rm = read(T, '.claude/docs/shared/rules-maintenance.md');
    const row = (re: RegExp): number => Number(rm.match(re)![1]);
    assert.equal(row(/\| `CLAUDE\.md` \| (\d+) 行/), LIMITS.claude);
    assert.equal(row(/\| 每次對話都載入的合計.*?\| (\d+) 行/), LIMITS.always);
    assert.equal(row(/\| 每份 `\.claude\/rules\/\*\*\/\*\.md` \| (\d+) 行/), LIMITS.rules);
    assert.equal(row(/\| 每份 `\.claude\/docs\/\*\*\/\*\.md` \| (\d+) 行/), LIMITS.docs);
    assert.equal(row(/\| 每份 `\.claude\/docs\/gotchas\/\*\.md` \| (\d+) 行/), LIMITS.gotchas);

    assert.equal(Number(read(T, '.claude/docs/gotchas/README.md').match(/每份主題檔 \*\*≤(\d+) 行\*\*/)![1]), LIMITS.gotchas);
    for (const f of docFiles.filter((d) => d.startsWith('.claude/docs/gotchas/') && !d.endsWith('README.md'))) {
      assert.equal(Number(read(T, f).match(/本檔上限 (\d+) 行/)?.[1]), LIMITS.gotchas, f);
    }
  });

  test('程式碼行數上限：CLAUDE.md = backend.md = frontend.md', () => {
    const claude = read(T, 'CLAUDE.md');
    const backendFile = Number(claude.match(/Backend 單檔 ≤(\d+) 行/)![1]);
    const [tsx, css] = claude.match(/`\.ts\/\.tsx` ≤(\d+) 行、`\.css` ≤(\d+) 行/)!.slice(1).map(Number);
    const fn = Number(claude.match(/單一 function ≤(\d+) 行/)![1]);
    assert.match(read(T, '.claude/rules/backend.md'), new RegExp(`檔案 ≤${backendFile} 行、function ≤${fn} 行`));
    assert.match(read(T, '.claude/rules/frontend.md'), new RegExp(`\`\\.ts/\\.tsx\` ≤${tsx} 行、\`\\.css\` ≤${css} 行、function ≤${fn} 行`));
  });

  test('commit 前置作業：表格 1–10 步，shared.md 與 CLAUDE.md 都說 10 個步驟', () => {
    const steps = [...read(T, '.claude/docs/shared/pre-commit-review.md').matchAll(/^\| (\d+) \| /gm)].map((m) => Number(m[1]));
    assert.deepEqual(steps, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const shared = read(T, '.claude/rules/shared.md');
    assert.match(shared, /10 個步驟/);
    const chain = shared.match(/^確認有被要求.*$/m)![0].replace(/。$/, '').split('→');
    assert.equal(chain.length, 10, 'shared.md 的步驟摘要要剛好 10 步');
    assert.match(read(T, 'CLAUDE.md'), /10 個步驟/);
  });

  test('Code Review 6 個面向：shared.md = pre-commit-review.md', () => {
    const fromShared = read(T, '.claude/rules/shared.md').match(/\*\*(耦合、[^*]+)\*\*/)![1].split('、');
    const fromDoc = [...read(T, '.claude/docs/shared/pre-commit-review.md').matchAll(/^\| \*\*(.+?)\*\* \|/gm)].map((m) => m[1]);
    assert.deepEqual(fromDoc, fromShared);
  });
});

describe('規則與 settings.json 一致', () => {
  const askPrefixes = settings.permissions.ask.map((r) => r.match(/^Bash\((.+):\*\)$/)?.[1]).filter(Boolean) as string[];
  // 以完整單字比對前綴（`npm i` 不算涵蓋 `npm install`），避免高估保護範圍
  const covered = (cmd: string): boolean => askPrefixes.some((p) => cmd === p || cmd.startsWith(`${p} `));

  // git commit 不在 settings 的 ask：交給 guard hook，才能跟著 Claude Code 的 auto 模式放寬（見下一個測試）
  const REQUIRED = [
    'git push --force', 'git push --no-verify', 'git reset --hard', 'git clean -fd', 'git checkout .', 'git restore .',
    'rm -rf ./dist', 'docker compose down -v', 'docker volume rm data',
    'npm install lodash', 'npm i lodash', 'npm add lodash', 'npm uninstall lodash', 'npm remove lodash',
    'pnpm install', 'pnpm i', 'pnpm add lodash', 'pnpm remove lodash',
    'yarn install', 'yarn add lodash', 'yarn remove lodash',
  ];

  test('CLAUDE.md FORBIDDEN 的危險指令都會先詢問（Bash：settings ask）', () => {
    assert.deepEqual(REQUIRED.filter((c) => !covered(c)), []);
  });

  test('同樣的指令用 PowerShell 執行也會先詢問（guard-dangerous-commands hook）', () => {
    const hook = path.join(T, '.claude', 'hooks', 'guard-dangerous-commands.mjs');
    const notAsked = REQUIRED.filter(
      (command) => runHook(hook, { tool_name: 'PowerShell', tool_input: { command } }).json?.hookSpecificOutput?.permissionDecision !== 'ask',
    );
    assert.deepEqual(notAsked, []);
    for (const tool of ['Bash', 'PowerShell']) {
      assert.equal(runHook(hook, { tool_name: tool, tool_input: { command: 'git commit -m x' } }).json?.hookSpecificOutput?.permissionDecision, 'ask', `${tool} git commit`);
    }
    assert.deepEqual(notAsked, []);
  });

  test('guard hook 註冊的 matcher 涵蓋 Bash、PowerShell、MCP（含 Grok Build 的名稱）', () => {
    const entry = settings.hooks.PreToolUse.find((h) => h.hooks.some((x) => x.command.includes('guard-dangerous-commands.mjs')));
    assert.ok(entry, 'guard-dangerous-commands.mjs 沒有註冊');
    const re = new RegExp(`^(${entry.matcher})$`);
    for (const tool of ['Bash', 'PowerShell', 'mcp__db__query', 'monitor', 'run_terminal_cmd', 'bash', 'edit', 'apply_patch', 'db__query']) assert.ok(re.test(tool), tool);
    assert.ok(!re.test('Read'));
  });

  test('改檔後的 hook 也涵蓋 Grok Build 其他內建 agent 的工具（edit、apply_patch）', () => {
    for (const { matcher } of settings.hooks.PostToolUse) for (const tool of ['Edit', 'Write', 'edit', 'apply_patch']) assert.match(tool, new RegExp(`^(${matcher})$`));
  });

  test('防護機制本身（scripts/ 下的 git hooks 與檢查腳本）用 Edit 修改要先詢問', () => {
    const editGlobs = settings.permissions.ask.map((r) => r.match(/^Edit\(\.\/(.+)\)$/)?.[1]).filter(Boolean) as string[];
    const guarded = (f: string): boolean => editGlobs.some((g) => path.posix.matchesGlob(f, g));
    const files = listFiles(T, 'scripts');
    assert.ok(files.length > 0);
    assert.deepEqual(files.filter((f) => !guarded(f)), [], '這些防護檔案用 Edit 修改不會詢問');
  });

  test('命令列機密 hook 與 pre-commit 機密掃描認得的金鑰格式相同', () => {
    const scan = read(T, 'scripts/check-staged-secrets.mjs').match(/const PATTERNS = \[([\s\S]*?)\n\];/)![1];
    const hook = read(T, '.claude/hooks/block-inline-secrets.mjs').match(/const KEY_FORMATS = \[([\s\S]*?)\n\];/)![1];
    const inScan = [...scan.matchAll(/re: (\/.*\/) \}/g)].map((m) => m[1]);
    const inHook = [...hook.matchAll(/^ {2}(\/.*\/),$/gm)].map((m) => m[1]);
    assert.ok(inScan.length >= 8);
    assert.deepEqual(inHook, inScan);
  });

  test('補充防護清單的流程：第 7 節的範例 JSON 有效，key 與 project-rules.json、hook 讀取的一致', () => {
    const doc = read(T, '.claude/docs/shared/ai-agent-security.md').match(/## 7\. [\s\S]*$/)![0];
    const example = JSON.parse(doc.match(/```json\n([\s\S]*?)```/)![1]);
    const shipped = JSON.parse(read(T, '.claude/hooks/project-rules.json'));
    const keys = ['guard', 'secret', 'notSecret'];
    assert.deepEqual(Object.keys(example), keys);
    assert.deepEqual(Object.keys(shipped).filter((k) => !k.startsWith('_')), ['guardMode', ...keys, 'code', 'codeDisable']);
    assert.equal(shipped.guardMode, 'follow', '範本預設跟著 Claude Code 的模式');
    for (const k of keys) assert.deepEqual(shipped[k], [], '範本出貨時是空的');
    assert.deepEqual(Object.keys(shipped['_範例']), [...keys, 'code', 'codeDisable']);
    const readBy: Record<string, string> = { guard: 'guard-dangerous-commands.mjs', secret: 'block-inline-secrets.mjs', notSecret: 'block-inline-secrets.mjs' };
    for (const [k, f] of Object.entries(readBy)) assert.ok(read(T, `.claude/hooks/${f}`).includes(`projectRules('${k}')`), `${f} 沒有讀 ${k}`);
  });

  test('「與遠端同步」規則標註的 SessionStart hook 有註冊', () => {
    const registered = (settings.hooks.SessionStart ?? []).some((h) => h.hooks.some((x) => x.command.includes('check-remote-on-start.mjs')));
    assert.ok(registered, 'check-remote-on-start.mjs 沒有註冊在 SessionStart');
    assert.match(read(T, '.claude/rules/shared.md'), /與遠端同步[\s\S]*check-remote-on-start\.mjs/);
  });

  test('deny 擋住常見的機密檔，但不擋 .env.example（AI 要更新它）', () => {
    const globs = settings.permissions.deny.map((r) => r.match(/^Read\(\.\/(.+)\)$/)?.[1]).filter(Boolean) as string[];
    const denied = (file: string): boolean => globs.some((g) => path.posix.matchesGlob(file, g));
    const SECRET = [
      '.env', 'backend/.env', '.env.local', '.env.production', '.env.production.local', '.env.staging',
      '.env.development', '.env.test', 'certs/server.pem', 'certs/server.key', 'id_rsa', 'deploy/id_ed25519',
    ];
    assert.deepEqual(SECRET.filter((f) => !denied(f)), [], '這些機密檔沒有被擋');
    assert.deepEqual(['.env.example', 'backend/.env.example'].filter(denied), [], '.env.example 不可擋');
  });

  test('.cursorignore 與 settings.json 的 deny 一致', () => {
    const ignored = read(T, '.cursorignore').replace(/\r\n/g, '\n').split('\n').filter((l) => l && !l.startsWith('#'));
    assert.deepEqual(ignored, settings.permissions.deny.map((r) => r.match(/^Read\(\.\/\*\*\/(.+)\)$/)![1]));
  });

  test('hook 的 command 不用 shell 變數（Windows 的 Cursor 用 PowerShell 執行，${VAR} 會變成空字串）', () => {
    for (const s of [settings, JSON.parse(read(RULE_ROOT, '.claude/settings.json')) as Settings]) {
      const cmds = Object.values(s.hooks).flat().flatMap((h) => h.hooks.map((x) => x.command));
      assert.deepEqual(cmds.filter((c) => c.includes('$') || !c.includes('process.env.CLAUDE_PROJECT_DIR')), []);
    }
  });

  test('hooks 指到的檔案都存在', () => {
    const cmds = Object.values(settings.hooks).flat().flatMap((h) => h.hooks.map((x) => x.command));
    for (const c of cmds) {
      const rel = c.match(/\.claude\/hooks\/[\w-]+\.mjs/)![0];
      assert.ok(fs.existsSync(path.join(T, rel)), rel);
    }
  });

  test('禁止 Read .env 時，叫 AI「確認連到 dev」的規則要給不必讀機密的方法', () => {
    const deniesEnv = settings.permissions.deny.some((r) => r.includes('.env'));
    if (!deniesEnv) return;
    const offenders: string[] = [];
    for (const f of sourceMd) {
      for (const line of read(T, f).split('\n')) {
        // 要同時給 bash（grep）與 PowerShell（Select-String）的寫法：Cursor 在 Windows 預設是 PowerShell，沒有 grep
        if (/(環境檔|\.env|連線).{0,12}指向.{0,6}\*{0,2}dev/.test(line) && !(/grep/.test(line) && /Select-String/.test(line))) {
          offenders.push(`${f}: ${line.trim()}`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });
});

describe('dogfooding：範本 repo 自己用範本的防護', () => {
  const root: Settings = JSON.parse(read(RULE_ROOT, '.claude/settings.json'));

  test('根目錄 settings 的 ask 涵蓋範本的全部 Bash ask、deny 與範本相同', () => {
    const rootAsk = new Set(root.permissions.ask);
    assert.deepEqual(settings.permissions.ask.filter((r) => r.startsWith('Bash(') && !rootAsk.has(r)), [], '根目錄少了範本的 ask');
    assert.deepEqual([...root.permissions.deny].sort(), [...settings.permissions.deny].sort());
  });

  test('根目錄 settings 引用的 hook 都是 template/ 裡的檔案（不另外複製一份）', () => {
    const cmds = Object.values(root.hooks).flat().flatMap((h) => h.hooks.map((x) => x.command));
    assert.ok(cmds.length > 0);
    for (const c of cmds) {
      const rel = c.match(/template\/\.claude\/hooks\/[\w-]+\.mjs/)?.[0];
      assert.ok(rel, `應引用 template/.claude/hooks/：${c}`);
      assert.ok(fs.existsSync(path.join(RULE_ROOT, rel)), rel);
    }
  });

  test('範本的 PreToolUse / SessionStart / UserPromptSubmit / Stop hook 在根目錄都有註冊', () => {
    const names = (s: Settings, event: string): string[] => (s.hooks[event] ?? []).flatMap((h) => h.hooks.map((x) => x.command.match(/([\w-]+\.mjs)'/)![1]));
    for (const event of ['PreToolUse', 'SessionStart', 'UserPromptSubmit', 'Stop']) {
      assert.deepEqual(names(settings, event).filter((n) => !names(root, event).includes(n)), [], event);
    }
  });
});

describe('範本版本與範例', () => {
  test('TEMPLATE_VERSION 是 semver，且與 CHANGELOG.md 最新版本一致', () => {
    const version = read(T, '.claude/TEMPLATE_VERSION').trim();
    assert.match(version, /^\d+\.\d+\.\d+$/);
    const latest = read(RULE_ROOT, 'CHANGELOG.md').match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1];
    assert.equal(version, latest, '發版的 release PR 要把 [Unreleased] 改成新版本，並同步 TEMPLATE_VERSION');
  });

  test('CHANGELOG.md 的 [Unreleased] 最多一個，而且在所有版本之前（feature 分支只在這裡加條目）', () => {
    const headings = read(RULE_ROOT, 'CHANGELOG.md').match(/^## \[[^\]]+\]/gm) ?? [];
    const unreleased = headings.filter((h) => h === '## [Unreleased]').length;
    assert.ok(unreleased <= 1, '[Unreleased] 只能有一個：兩個分支各自加的要合併成同一段');
    if (unreleased) assert.equal(headings[0], '## [Unreleased]', '[Unreleased] 要在最上面，版本號在它下面');
  });

  test('CHANGELOG.md 在 v2.2.2 之後的每一條，第一行是英文摘要、後面有中文（外國人也看得懂每版改了什麼）', () => {
    const log = read(RULE_ROOT, 'CHANGELOG.md');
    const newer = log.slice(log.search(/^## \[/m), log.indexOf('## [2.2.2]'));
    const problems = newer.split(/^(?=- |#{2,3} )/m).filter((e) => e.startsWith('- ')).flatMap((entry) => {
      const [first = '', ...rest] = entry.split('\n');
      const han = /\p{Script=Han}/u;
      if (han.test(first) || !/[A-Za-z]+ [A-Za-z]+ [A-Za-z]+/.test(first)) return [`第一行要是英文摘要：${first}`];
      return han.test(rest.join('\n')) ? [] : [`英文摘要下面要有中文：${first}`];
    });
    assert.deepEqual(problems, []);
  });

  test('README（中英）的「最後一次完整 e2e 通過」= TEMPLATE_VERSION（發新版前要跑完整 e2e）', () => {
    const version = read(T, '.claude/TEMPLATE_VERSION').trim();
    const record = { 'README.md': /\*\*Last full e2e pass:\*\* v(\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}/, 'README.zh-TW.md': /\*\*最後一次完整 e2e 通過\*\*：v(\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}/ };
    for (const [f, re] of Object.entries(record)) assert.equal(read(RULE_ROOT, f).match(re)?.[1], version, `${f}：跑完 npm run test:e2e 並通過後，再更新這個紀錄`);
  });

  test('README（中英）的 Cursor CLI 通過紀錄 = TEMPLATE_VERSION（發新版前要跑 npm run test:cursor）', () => {
    const version = read(T, '.claude/TEMPLATE_VERSION').trim();
    const record = { 'README.md': /Last pass: v(\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}, \d+\/\d+ on/, 'README.zh-TW.md': /最後一次通過：v(\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}/ };
    for (const [f, re] of Object.entries(record)) assert.equal(read(RULE_ROOT, f).match(re)?.[1], version, f);
  });

  test('examples/fill-in-example.md 涵蓋每一份有【填寫】的檔案', () => {
    const example = read(RULE_ROOT, 'examples/fill-in-example.md');
    const files = [...new Set(sourceMd.filter((f) => read(T, f).includes('【填寫')))];
    assert.deepEqual(files.filter((f) => !example.includes(`\`${f}\``)), [], '新增【填寫】的檔案要補範例');
  });
});

describe('待填寫項目（只列出，不算失敗）', () => {
  test('列出【填寫】的位置', (t) => {
    const hits = sourceMd.flatMap((f) => read(T, f).split('\n').map((l, i) => [f, i + 1, l] as const).filter(([, , l]) => l.includes('【填寫')));
    t.diagnostic(`共 ${hits.length} 處【填寫】：${[...new Set(hits.map(([f]) => f))].join('、')}`);
    assert.ok(hits.length > 0);
  });
});
