// 測試 scripts/dev-proc.mjs：只關自己開的 dev server（連子行程），沒有記錄或 PID 被重用時不關別的行程
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { TEMPLATE, makeEmptyDir, runNode } from './helpers.ts';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};
async function waitFor(check: () => boolean, ms = 15000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
/** 測試失敗時的清理：用 PID 關整個行程樹（不用名稱，避免關到別的工作階段） */
const killTree = (pid: number): void => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
  else
    for (const p of [-pid, pid])
      try {
        process.kill(p, 'SIGKILL');
      } catch {}
};

/** 空專案：只放 dev-proc，加上一個模擬 `node --watch` 的 server（外層 node 再開一個子 node） */
function makeProject(t: TestContext): string {
  const dir = makeEmptyDir(t);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(TEMPLATE, 'scripts', 'dev-proc.mjs'), path.join(dir, 'scripts', 'dev-proc.mjs'));
  fs.writeFileSync(path.join(dir, 'child.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('child.pid', String(process.pid));\nconsole.log('server ready');\nsetInterval(() => {}, 1000);\n");
  fs.writeFileSync(path.join(dir, 'watch.mjs'), "import { spawn } from 'node:child_process';\nspawn(process.execPath, ['child.mjs'], { stdio: 'inherit' });\nsetInterval(() => {}, 1000);\n");
  return dir;
}
const devProc = (dir: string, ...args: string[]) => runNode(path.join(dir, 'scripts', 'dev-proc.mjs'), args, { cwd: dir });
const recordOf = (dir: string, name: string): { pid: number } => JSON.parse(fs.readFileSync(path.join(dir, '.dev-proc', `${name}.json`), 'utf8'));
/** 跟 dev server 無關的行程（例：別的工作階段的 node）；不放在專案目錄裡，才不會擋住刪目錄 */
function bystander(t: TestContext): number {
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => killTree(p.pid!));
  return p.pid!;
}

describe('dev-proc：只關自己開的 dev server', () => {
  test('start → 輸出寫進 log；stop → 連子行程一起關、清掉記錄', async (t) => {
    const dir = makeProject(t);
    const r = devProc(dir, 'start', 'api', '--', `"${process.execPath}" watch.mjs`);
    assert.equal(r.code, 0, r.out);
    const { pid } = recordOf(dir, 'api');
    let childPid: number | undefined;
    try {
      assert.ok(await waitFor(() => fs.existsSync(path.join(dir, 'child.pid'))), '子行程沒有啟動');
      childPid = Number(fs.readFileSync(path.join(dir, 'child.pid'), 'utf8'));
      assert.ok(await waitFor(() => devProc(dir, 'log', 'api').out.includes('server ready')), '子行程的輸出沒有寫進 log');
      assert.match(devProc(dir, 'status').out, /api\tPID \d+\t執行中/);
      assert.equal(devProc(dir, 'start', 'api', '--', 'node x.mjs').code, 1, '已經在跑還能再開一次');

      const s = devProc(dir, 'stop', 'api');
      assert.equal(s.code, 0, s.out);
      assert.ok(await waitFor(() => !alive(pid) && !alive(childPid!), 5000), '關閉後還有行程活著');
      assert.equal(fs.existsSync(path.join(dir, '.dev-proc', 'api.json')), false);
      assert.equal(fs.readFileSync(path.join(dir, '.dev-proc', '.gitignore'), 'utf8'), '*\n');
    } finally {
      killTree(pid);
      if (childPid) killTree(childPid);
    }
  });

  test('沒有記錄 → 什麼都不關（不會退回用名稱關）', (t) => {
    const dir = makeProject(t);
    const other = bystander(t);
    const r = devProc(dir, 'stop', 'api');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /什麼都沒做/);
    assert.ok(alive(other), '無關的 node 被關掉了');
  });

  test('PID 被別的程式重用 → 拒絕，不關', (t) => {
    const dir = makeProject(t);
    const other = bystander(t);
    fs.mkdirSync(path.join(dir, '.dev-proc'));
    fs.writeFileSync(path.join(dir, '.dev-proc', 'api.json'), JSON.stringify({ pid: other, command: 'pnpm dev:backend' }));
    const r = devProc(dir, 'stop', 'api');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /現在是別的程式/);
    assert.ok(alive(other), '重用 PID 的行程被關掉了');
  });

  test('名稱不合法、缺指令 → 失敗', (t) => {
    const dir = makeProject(t);
    assert.equal(devProc(dir, 'stop', '../x').code, 1);
    assert.equal(devProc(dir, 'start', 'api').code, 1);
  });
});
