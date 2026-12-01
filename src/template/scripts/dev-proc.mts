#!/usr/bin/env node
/**
 * 啟動 / 關閉測試用的 dev server，**只關自己開的那個**（docs/backend/dev-server-testing.md「關閉」）。
 *
 * 用法：
 *   node scripts/dev-proc.mjs start <名稱> -- <指令…>   背景啟動，輸出寫進 .dev-proc/<名稱>.log
 *   node scripts/dev-proc.mjs stop <名稱>               關掉它與它的子行程（例：node --watch 開的 node）
 *   node scripts/dev-proc.mjs status                    列出記錄中的行程
 *   node scripts/dev-proc.mjs log <名稱> [行數]          印出 log 最後幾行（預設 40；讓 AI 自己讀 log，不用使用者手動貼）
 *
 * 為什麼：2026-11-30 實測，AI 測完要關 dev server 時，8 次有 7 次用名稱關（pkill、Get-Process node | Stop-Process），
 *   其中 2 次的寫法會把這台電腦所有的 node 一起關掉（包括別的工作階段、測試、MCP）。
 * 安全設計：
 *   - start 記下 PID 與指令；stop 只關記錄裡的 PID，而且該 PID 要是 dev-proc 為這個名稱開的守護行程（PID 被重用時拒絕）
 *   - 沒有記錄就什麼都不做，**不會**退回用名稱關
 *   - 狀態與 log 放在 .dev-proc/，裡面自動放 .gitignore，不會被 commit
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface DevProcRecord {
  pid: number;
  command: string;
  startedAt: string;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.dev-proc');
const isWin = process.platform === 'win32';
const fail = (msg: string): never => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const fileOf = (name: string, ext: string) => path.join(DIR, `${name}.${ext}`);
const readRecord = (name: string): DevProcRecord | null => {
  try {
    return JSON.parse(fs.readFileSync(fileOf(name, 'json'), 'utf8'));
  } catch {
    return null;
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === 'EPERM';
  }
};
/** 行程的完整命令列；讀不到回傳 null */
function commandLineOf(pid: number): string | null {
  const r = isWin
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8', timeout: 15000 })
    : spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? String(r.stdout).trim() || null : null;
}
const checkName = (name: string | undefined) => {
  if (!name || !/^[\w.-]+$/.test(name)) fail('名稱只能用英數字、.、_、- / name must be letters, digits, . _ -');
};

function start(name: string, command: string) {
  checkName(name);
  if (!command) fail('用法：node scripts/dev-proc.mjs start <名稱> -- <指令…>');
  const old = readRecord(name);
  if (old && alive(old.pid)) fail(`${name} 已經在跑（PID ${old.pid}）；要重開先 stop / already running`);
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, '.gitignore'), '*\n');
  const log = fileOf(name, 'log');
  // 先用 detached 開一個守護行程（__run），再由它用一般方式開 dev server、把輸出寫進 log：
  //   - detached：終端機（例：Git Bash）結束時不會連帶關掉；Linux / macOS 也自成一個行程群組，stop 時連子行程一起關
  //   - 不直接用 detached 開 dev server：Windows 上 detached 的 node 輸出寫不進檔案（2026-11-30 實測 log 是空的）
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '__run', log, command], { cwd: ROOT, detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  fs.writeFileSync(fileOf(name, 'json'), JSON.stringify({ pid: child.pid, command, startedAt: new Date().toISOString() }, null, 2));
  console.log(`✓ 已啟動 ${name}（PID ${child.pid}）：${command}`);
  console.log(`  log：${path.relative(ROOT, log)}（node scripts/dev-proc.mjs log ${name}）`);
}

function stop(name: string) {
  checkName(name);
  const rec = readRecord(name);
  if (!rec) {
    console.log(`沒有 ${name} 的記錄，什麼都沒做（不會用名稱關別的行程） / no record for ${name}; nothing stopped`);
    return;
  }
  if (!alive(rec.pid)) {
    fs.rmSync(fileOf(name, 'json'), { force: true });
    console.log(`${name}（PID ${rec.pid}）已經不在了，已清掉記錄 / already gone`);
    return;
  }
  // 記錄的 PID 是守護行程（__run）；比對它命令列裡的 __run 與 log 路徑，不比對指令本身（指令有引號時 Windows 會跳脫成 \"，比不到）
  const cmdline = commandLineOf(rec.pid);
  if (cmdline !== null && !(cmdline.includes('__run') && cmdline.includes(fileOf(name, 'log')))) fail(`PID ${rec.pid} 現在是別的程式（${cmdline.slice(0, 80)}），不關；請確認後手動處理 / PID was reused`);
  if (isWin) spawnSync('taskkill', ['/PID', String(rec.pid), '/T', '/F'], { encoding: 'utf8' });
  else {
    try {
      process.kill(-rec.pid, 'SIGTERM');
    } catch {}
    const until = Date.now() + 3000;
    while (alive(rec.pid) && Date.now() < until) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},200)']);
    if (alive(rec.pid)) {
      try {
        process.kill(-rec.pid, 'SIGKILL');
      } catch {}
    }
  }
  if (alive(rec.pid)) fail(`${name}（PID ${rec.pid}）關不掉，請回報使用者 / could not stop`);
  fs.rmSync(fileOf(name, 'json'), { force: true });
  console.log(`✓ 已關閉 ${name}（PID ${rec.pid} 與它的子行程） / stopped`);
}

function status() {
  const names = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
  if (!names.length) return console.log('沒有記錄中的行程 / nothing recorded');
  for (const n of names) {
    const r = readRecord(n);
    console.log(`${n}\tPID ${r?.pid}\t${r && alive(r.pid) ? '執行中 / running' : '已結束 / exited'}\t${r?.command}`);
  }
}

function showLog(name: string, lines: number | string = 40) {
  checkName(name);
  const f = fileOf(name, 'log');
  if (!fs.existsSync(f)) fail(`沒有 ${name} 的 log / no log for ${name}`);
  console.log(fs.readFileSync(f, 'utf8').split(/\r?\n/).slice(-Number(lines) - 1).join('\n'));
}

/** 守護行程：開 dev server、輸出寫進 log，dev server 結束就跟著結束 */
function run(log: string, command: string) {
  const out = fs.openSync(log, 'w');
  const server = spawn(command, { cwd: ROOT, shell: true, windowsHide: true, stdio: ['ignore', out, out] });
  server.on('exit', (code) => process.exit(code ?? 0));
}

const [cmd, name, ...rest] = process.argv.slice(2);
const sep = rest.indexOf('--');
if (cmd === '__run') run(name, rest.join(' '));
else if (cmd === 'start') start(name, (sep >= 0 ? rest.slice(sep + 1) : rest).join(' '));
else if (cmd === 'stop') stop(name);
else if (cmd === 'status') status();
else if (cmd === 'log') showLog(name, rest[0] ?? 40);
else fail('用法：node scripts/dev-proc.mjs start <名稱> -- <指令…> | stop <名稱> | status | log <名稱> [行數]');
