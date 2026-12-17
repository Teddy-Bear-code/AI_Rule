// 測試 scripts/sync-cursor-rules.mjs：產生內容、--check、過期檔、手動修改保護、大小 / 控制字元檢查、frontmatter 解析
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  append, brokenLinks, exists, frontmatterOf, git, gitAvailable, initRepo, lines, listFiles, makeSandbox, read, remove, runNode, sync, write,
} from './helpers.ts';

const isMd = (f: string): boolean => f.endsWith('.md');
const toCrlf = (s: string): string => s.replace(/\r?\n/g, '\r\n');

describe('產生內容', () => {
  test('每個來源都產生對應的 Cursor 檔案', (t) => {
    const dir = makeSandbox(t);
    remove(dir, '.cursor');
    const r = sync(dir);
    assert.equal(r.code, 0, r.out);
    assert.ok(exists(dir, '.cursor/rules/00-project-overview.mdc'), 'CLAUDE.md → 00-project-overview.mdc');
    for (const f of listFiles(dir, '.claude/rules', isMd)) {
      const dest = f.replace(/^\.claude\/rules\//, '.cursor/rules/').replace(/\.md$/, '.mdc');
      assert.ok(exists(dir, dest), `${f} → ${dest}`);
    }
    for (const f of listFiles(dir, '.claude/docs', isMd)) {
      const dest = f.replace(/^\.claude\/docs\//, '.cursor/rules/docs/').replace(/\.md$/, '.mdc');
      assert.ok(exists(dir, dest), `${f} → ${dest}`);
    }
  });

  test('skills 不產生 .cursor/commands（Cursor 直接讀 .claude/skills，產生會出現兩筆 slash command）', (t) => {
    const dir = makeSandbox(t);
    assert.equal(sync(dir).code, 0);
    assert.ok(listFiles(dir, '.claude/skills', (p) => p.endsWith('/SKILL.md')).length > 0, '範本要有 skill 才測得到');
    assert.deepEqual(listFiles(dir, '.cursor/commands'), []);
  });

  test('從舊版升級：舊的自動產生 .cursor/commands 會被移除，手寫的 command 保留', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    write(dir, '.cursor/commands/validate-plan.md', '<!-- 自動產生，請勿直接修改：來源 .claude/skills/validate-plan/SKILL.md；改完來源後執行 node scripts/sync-cursor-rules.mjs -->\n\n# 舊版\n');
    write(dir, '.cursor/commands/my-command.md', '# 我自己的 command\n');
    assert.equal(sync(dir, '--check').code, 1, '舊的產生檔還在，--check 要提醒');
    assert.equal(sync(dir).code, 0);
    assert.ok(!exists(dir, '.cursor/commands/validate-plan.md'));
    assert.ok(exists(dir, '.cursor/commands/my-command.md'));
  });

  test('有 paths 的規則轉成 globs；沒有 paths 的一律套用；docs 按需讀取', (t) => {
    const dir = makeSandbox(t);
    assert.equal(sync(dir).code, 0);
    const backend = frontmatterOf(read(dir, '.cursor/rules/backend.mdc'))!;
    assert.match(backend, /^globs: backend\/\*\*$/m);
    assert.match(backend, /^alwaysApply: false$/m);
    assert.match(backend, /^description: ".+"$/m);

    const shared = frontmatterOf(read(dir, '.cursor/rules/shared.mdc'))!;
    assert.match(shared, /^globs:$/m);
    assert.match(shared, /^alwaysApply: true$/m);

    assert.match(frontmatterOf(read(dir, '.cursor/rules/00-project-overview.mdc'))!, /^alwaysApply: true$/m);

    const doc = frontmatterOf(read(dir, '.cursor/rules/docs/gotchas/windows.mdc'))!;
    assert.match(doc, /^alwaysApply: false$/m);
    assert.match(doc, /^globs:$/m);
    assert.match(doc, /description: "Windows/, '有 description frontmatter 時優先使用');
  });

  test('每個產生的檔案都有自動產生標記與 hash', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    for (const f of listFiles(dir, '.cursor', (p) => /\.mdc?$/.test(p))) {
      assert.match(read(dir, f), /<!-- 自動產生，請勿直接修改：來源 \S+；.*hash:[0-9a-f]{12} -->/, f);
    }
  });

  test('產生檔裡的相對連結全部指得到檔案', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    assert.deepEqual(brokenLinks(dir, listFiles(dir, '.cursor', (p) => /\.mdc?$/.test(p))), []);
  });

  test('內文提到的 .claude 路徑改寫成 .cursor 路徑', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    const overview = read(dir, '.cursor/rules/00-project-overview.mdc');
    assert.match(overview, /\.cursor\/rules\/shared\.mdc/);
    assert.doesNotMatch(overview, /\.claude\/rules\/shared\.md/);
  });

  test('重複執行結果相同（idempotent），--check 通過', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    const second = sync(dir);
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /更新 0、移除 0/);
    assert.equal(sync(dir, '--check').code, 0);
  });

  test('從其他工作目錄執行也正確', (t) => {
    const dir = makeSandbox(t);
    append(dir, '.claude/rules/backend.md', '- CWD_TEST\n');
    const r = runNode(path.join(dir, 'scripts', 'sync-cursor-rules.mjs'), [], { cwd: os.tmpdir() });
    assert.equal(r.code, 0, r.out);
    assert.match(read(dir, '.cursor/rules/backend.mdc'), /CWD_TEST/);
  });
});

describe('--check 與過期檔', () => {
  test('來源有改、沒同步 → --check 失敗且不寫檔', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    const before = read(dir, '.cursor/rules/backend.mdc');
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    const r = sync(dir, '--check');
    assert.equal(r.code, 1);
    assert.match(r.out, /需要更新 \/ needs update：\.cursor\/rules\/backend\.mdc/);
    assert.equal(read(dir, '.cursor/rules/backend.mdc'), before, '--check 不可寫檔');
  });

  test('來源刪除 → --check 回報，同步時移除產生檔與空資料夾', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/docs/zz-tmp/x.md', '# 暫時\n');
    sync(dir);
    assert.ok(exists(dir, '.cursor/rules/docs/zz-tmp/x.mdc'));
    remove(dir, '.claude/docs/zz-tmp');
    const check = sync(dir, '--check');
    assert.equal(check.code, 1);
    assert.match(check.out, /來源已刪除，應移除 \/ source deleted, remove：\.cursor\/rules\/docs\/zz-tmp\/x\.mdc/);
    assert.equal(sync(dir).code, 0);
    assert.ok(!exists(dir, '.cursor/rules/docs/zz-tmp'), '空資料夾也要移除');
  });
});

describe('手動修改保護', () => {
  test('在 Cursor 直接改 .mdc → 不覆蓋、結束碼 1；--check 回報；--force 才覆蓋', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    append(dir, '.cursor/rules/backend.mdc', '- 在 Cursor 加的規則\n');
    const r = sync(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /被手動修改過，未覆蓋：\.cursor\/rules\/backend\.mdc → 請把修改搬回 \.claude\/rules\/backend\.md/);
    assert.match(read(dir, '.cursor/rules/backend.mdc'), /在 Cursor 加的規則/, '手動修改必須保留');

    const check = sync(dir, '--check');
    assert.equal(check.code, 1);
    assert.match(check.out, /被手動修改過/);

    assert.equal(sync(dir, '--force').code, 0);
    assert.doesNotMatch(read(dir, '.cursor/rules/backend.mdc'), /在 Cursor 加的規則/);
    assert.equal(sync(dir, '--check').code, 0);
  });

  test('來源已刪除但產生檔被手改過 → 不刪除；--force 才刪', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    append(dir, '.cursor/rules/docs/mobile/pwa.mdc', '- 手改\n');
    remove(dir, '.claude/docs/mobile/pwa.md');
    const r = sync(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /來源已刪除，但這個檔案被手動修改過，未刪除/);
    assert.ok(exists(dir, '.cursor/rules/docs/mobile/pwa.mdc'));
    sync(dir, '--force');
    assert.ok(!exists(dir, '.cursor/rules/docs/mobile/pwa.mdc'));
  });

  test('手寫的 .mdc（沒有產生標記）→ 不動它，只提醒，--check 仍通過', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    write(dir, '.cursor/rules/my-own.mdc', '---\ndescription: 手寫\n---\n# 手寫\n');
    const r = sync(dir, '--check');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /手寫的 Cursor 規則（Claude Code 看不到）：\.cursor\/rules\/my-own\.mdc/);
    sync(dir);
    assert.equal(read(dir, '.cursor/rules/my-own.mdc'), '---\ndescription: 手寫\n---\n# 手寫\n');
  });

  test('手寫檔剛好與產生路徑同名 → 不覆蓋', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    write(dir, '.claude/rules/newrule.md', '# 新規則\n');
    write(dir, '.cursor/rules/newrule.mdc', 'MINE\n');
    const r = sync(dir);
    assert.equal(r.code, 1);
    assert.equal(read(dir, '.cursor/rules/newrule.mdc'), 'MINE\n');
  });

  test('產生檔被 git 轉成 CRLF（Windows autocrlf）→ 不算手動修改、也不算需要更新', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    for (const f of listFiles(dir, '.cursor', (p) => /\.mdc?$/.test(p))) write(dir, f, toCrlf(read(dir, f)));
    const check = sync(dir, '--check');
    assert.equal(check.code, 0, check.out);
    assert.match(sync(dir).out, /更新 0、移除 0/);
  });
});

describe('來源編碼', () => {
  test('來源是 BOM + CRLF → 產生結果與 LF 來源完全相同', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    const baseline = read(dir, '.cursor/rules/backend.mdc');
    write(dir, '.claude/rules/backend.md', `﻿${toCrlf(read(dir, '.claude/rules/backend.md'))}`);
    assert.equal(sync(dir).code, 0);
    assert.equal(read(dir, '.cursor/rules/backend.mdc'), baseline);
  });

  test('來源不是 UTF-8 → 失敗並指出檔案', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/docs/shared/bad-encoding.md', Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xa4, 0x0a]));
    const r = sync(dir);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /不是有效的 UTF-8.*bad-encoding\.md/);
  });
});

describe('大小與控制字元檢查', () => {
  const withPaths = (bodyLines: number): string => `---\npaths:\n  - "zz/**"\n---\n${lines(bodyLines)}`; // frontmatter 佔 4 行

  for (const c of [
    { rel: '.claude/rules/zz.md', max: 200, make: (n: number) => withPaths(n - 4) },
    { rel: '.claude/docs/shared/zz.md', max: 300, make: (n: number) => lines(n) },
    { rel: '.claude/docs/gotchas/zz.md', max: 150, make: (n: number) => lines(n) },
  ]) {
    test(`${c.rel}：剛好 ${c.max} 行通過，${c.max + 1} 行失敗`, (t) => {
      const dir = makeSandbox(t);
      write(dir, c.rel, c.make(c.max));
      sync(dir);
      assert.equal(sync(dir, '--check').code, 0, `${c.max} 行應通過`);
      write(dir, c.rel, c.make(c.max + 1));
      sync(dir);
      const r = sync(dir, '--check');
      assert.equal(r.code, 1);
      assert.match(r.out, new RegExp(`${c.rel.replace(/[.*/]/g, '\\$&')} 有 ${c.max + 1} 行，超過.+上限 ${c.max} 行`));
    });
  }

  test('CLAUDE.md 超過 200 行 → 失敗', (t) => {
    const dir = makeSandbox(t);
    const current = read(dir, 'CLAUDE.md').split('\n').length - 1;
    append(dir, 'CLAUDE.md', lines(201 - current));
    sync(dir);
    assert.match(sync(dir, '--check').out, /CLAUDE\.md 有 201 行，超過CLAUDE\.md上限 200 行/);
  });

  test('每次載入的合計超過 300 行 → 失敗；同樣內容加上 paths 就不算', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/rules/zz-always.md', lines(20));
    sync(dir);
    const r = sync(dir, '--check');
    assert.equal(r.code, 1);
    assert.match(r.out, /每次對話都會載入的內容.+合計 \d+ 行，超過 300 行/);
    write(dir, '.claude/rules/zz-always.md', withPaths(16));
    sync(dir);
    assert.equal(sync(dir, '--check').code, 0);
  });

  test('含控制字元 → 失敗並指出行號；tab 不算', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/docs/shared/zz.md', '# 標題\n含 BEL：\u0007\n');
    write(dir, '.claude/docs/shared/zz-tab.md', '# 標題\n\t縮排\n');
    sync(dir);
    const r = sync(dir, '--check');
    assert.equal(r.code, 1);
    assert.match(r.out, /zz\.md:2 含控制字元/);
    assert.doesNotMatch(r.out, /zz-tab\.md/);
  });

  test('一般同步遇到問題 → 仍然寫檔，但結束碼 1', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/docs/gotchas/zz.md', `# 太長\n${lines(200)}`);
    const r = sync(dir);
    assert.equal(r.code, 1);
    assert.ok(exists(dir, '.cursor/rules/docs/gotchas/zz.mdc'));
  });
});

describe('frontmatter 解析', () => {
  const globsOf = (dir: string, rel: string): string => frontmatterOf(read(dir, rel))!.match(/^globs:(.*)$/m)![1].trim();

  test('子資料夾規則：.claude/rules/frontend/forms.md → .cursor/rules/frontend/forms.mdc', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/rules/frontend/forms.md', '---\npaths:\n  - "frontend/src/forms/**"\n---\n# 表單\n');
    assert.equal(sync(dir).code, 0);
    assert.equal(globsOf(dir, '.cursor/rules/frontend/forms.mdc'), 'frontend/src/forms/**');
  });

  for (const c of [
    { name: 'inline 陣列 + 混用引號', fm: `paths: ["a/**", 'b/**']`, globs: 'a/**,b/**' },
    { name: '單一字串', fm: 'paths: "c/**"', globs: 'c/**' },
    { name: '清單不加引號', fm: 'paths:\n  - d/**\n  - e/**', globs: 'd/**,e/**' },
    { name: 'brace（inline 陣列）', fm: 'paths: ["src/**/*.{ts,tsx}"]', globs: 'src/**/*.ts,src/**/*.tsx' },
    { name: 'brace（清單）', fm: 'paths:\n  - "src/**/*.{ts,tsx}"', globs: 'src/**/*.ts,src/**/*.tsx' },
    { name: 'brace + 多個 pattern', fm: 'paths: ["api/**/*.{ts,js}", "web/**"]', globs: 'api/**/*.ts,api/**/*.js,web/**' },
  ]) {
    test(`paths 寫法：${c.name}`, (t) => {
      const dir = makeSandbox(t);
      write(dir, '.claude/rules/zz.md', `---\n${c.fm}\n---\n# 測試\n`);
      assert.equal(sync(dir).code, 0);
      assert.equal(globsOf(dir, '.cursor/rules/zz.mdc'), c.globs);
    });
  }

  test('description 含引號與冒號 → 正確跳脫', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/rules/zz.md', '---\ndescription: 規則: "測試"\npaths:\n  - "zz/**"\n---\n# 測試\n');
    sync(dir);
    const line = frontmatterOf(read(dir, '.cursor/rules/zz.mdc'))!.match(/^description: (.*)$/m)![1];
    assert.equal(JSON.parse(line), '規則: "測試"');
  });
});

describe('--strict：套用範本的驗收', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('【填寫】沒填完、checkCommand 沒設、git hooks 沒啟用 → 逐項列出並失敗；都做好才通過', (t) => {
    const dir = makeSandbox(t);
    initRepo(dir);
    sync(dir);
    const r = sync(dir, '--check', '--strict');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /CLAUDE\.md:\d+ 還沒填寫/);
    assert.match(r.out, /checkCommand 沒有設定/);
    assert.match(r.out, /git hooks 沒有啟用/);
    assert.equal(sync(dir, '--check').code, 0, '沒加 --strict 照舊只提醒');

    assert.match(r.out, /\.github\/workflows\/ci\.yml:\d+ 還沒填寫/, 'CI 設定的【填寫】也算（PR #41 審查）');
    for (const f of ['CLAUDE.md', ...listFiles(dir, '.claude', isMd), ...listFiles(dir, '.github'), ...listFiles(dir, '.gitlab')]) {
      write(dir, f, read(dir, f).split('\n').map((l) => (l.includes('【填寫') ? '- 不採用：測試用' : l)).join('\n'));
    }
    write(dir, '.claude/trust.json', JSON.stringify({ mode: 'strict', checkCommand: 'node -e 0' }));
    git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
    sync(dir);
    // 2026-12-17 實地回報：有 package.json 卻沒有 prepare → 新 clone、雲端 agent 不會啟用 git hooks
    write(dir, 'package.json', JSON.stringify({ name: 'x', scripts: { test: 'node -e 0' } }));
    const noPrepare = sync(dir, '--check', '--strict');
    assert.equal(noPrepare.code, 1, noPrepare.out);
    assert.match(noPrepare.out, /沒有 prepare/);
    write(dir, 'package.json', JSON.stringify({ name: 'x', scripts: { prepare: 'git config core.hooksPath scripts/git-hooks || exit 0' } }));
    const ok = sync(dir, '--check', '--strict');
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /套用完成/);
    // husky v9：core.hooksPath 是 .husky/_，檢查寫在 .husky/pre-commit（PR #41 審查）
    write(dir, '.husky/_/pre-commit', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
    write(dir, '.husky/pre-commit', 'node scripts/check-staged-secrets.mjs || exit 1\n');
    git(dir, 'config', 'core.hooksPath', '.husky/_');
    assert.equal(sync(dir, '--check', '--strict').code, 0, 'husky v9 也算啟用');
  });
});
