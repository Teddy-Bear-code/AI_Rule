// 測試 scripts/check-staged-code.mjs（commit 時的程式碼檢查）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git, gitAvailable, makeSandbox, read, runNode, sync, TEMPLATE, write } from './helpers.ts';

const { BUILTIN, findProblems }: typeof import('../src/template/scripts/check-staged-code.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'check-staged-code.mjs')).href);
const rule = (id: string) => BUILTIN.filter((r) => r.id === id);
const lineHits = (id: string, file: string, line: string, content = ''): number => findProblems([{ path: file, added: [[1, line]], content }], rule(id)).length;
const fileHits = (id: string, file: string): number => findProblems([{ path: file, added: [], content: '' }], rule(id)).length;

describe('內建規則（判斷）', () => {
  test('build-artifacts：擋建置產物，不擋原始碼與正常檔名', () => {
    for (const f of ['dist/app.exe', 'build/x/App.pkg', 'src/__pycache__/a.cpython-314.pyc', 'node_modules/x/index.js', 'out/app.apk', 'b/PYZ-00.pyz', 'Setup.MSI']) assert.equal(fileHits('build-artifacts', f), 1, f);
    for (const f of ['src/build.ts', 'build.gradle', 'scripts/build/run.sh', 'docs/node_modules.md', 'gradle/wrapper/gradle-wrapper.jar', 'src/exec.ts', 'package.json']) assert.equal(fileHits('build-artifacts', f), 0, f);
  });

  test('cors-wildcard：擋全開，不擋指定來源', () => {
    for (const l of ["res.setHeader('Access-Control-Allow-Origin', '*')", 'Access-Control-Allow-Origin: "*"', 'app.add_middleware(CORSMiddleware, allow_origins=["*"])', "app.enableCors({ origin: '*' })", 'CORS_ALLOW_ALL_ORIGINS = True']) assert.equal(lineHits('cors-wildcard', 'src/a.ts', l), 1, l);
    for (const l of ["app.enableCors({ origin: ['https://example.com'] })", "if (origins.includes('*')) throw new Error('CORS * is not allowed')", 'allow_origins=settings.origins', "res.setHeader('Access-Control-Allow-Origin', origin)"]) assert.equal(lineHits('cors-wildcard', 'src/a.ts', l), 0, l);
  });

  test('tar-extractall：只在用了 tarfile 的 .py 檔、沒有 filter 時擋', () => {
    const tar = 'import tarfile\n';
    assert.equal(lineHits('tar-extractall', 'a.py', '    tf.extractall(out)', tar), 1);
    assert.equal(lineHits('tar-extractall', 'a.py', '    tf.extractall(out, filter="data")', tar), 0);
    assert.equal(lineHits('tar-extractall', 'a.py', '    zf.extractall(out)', 'import zipfile\n'), 0, 'zipfile 不適用');
    assert.equal(lineHits('tar-extractall', 'a.js', 'x.extractall(out)', tar), 0);
  });

  test('runtime-pip-install：擋程式裡的 pip install，不擋建置腳本與其他 pip 指令', () => {
    for (const l of ['    [sys.executable, "-m", "pip", "install", "pywin32", "-q"],', "subprocess.run(['pip3', 'install', name])", 'os.system("pip install requests")', 'subprocess.check_call(f"pip install {pkg}", shell=True)', 'pip.main(["install", "x"])']) assert.equal(lineHits('runtime-pip-install', 'converter/word2pdf.py', l), 1, l);
    for (const l of ['[sys.executable, "-m", "pip", "list"]', '# 缺少 pywin32，請執行 pip install pywin32', 'print("請先執行：pip install pywin32")', 'raise RuntimeError("missing package")']) assert.equal(lineHits('runtime-pip-install', 'converter/word2pdf.py', l), 0, l);
    const install = '[sys.executable, "-m", "pip", "install", "-r", "requirements-build.txt"]';
    for (const f of ['build_oneclick.py', 'scripts/build_oneclick.py', 'tools/setup_env.py', 'ci/prepare.py', 'setup.py', 'noxfile.py', 'tests/conftest.py']) assert.equal(lineHits('runtime-pip-install', f, install), 0, f);
    assert.equal(lineHits('runtime-pip-install', 'app/install.js', install), 0, '只看 .py');
  });

  test('yaml-unsafe-load：擋會執行程式碼的讀法，不擋 safe_load / SafeLoader / full_load', () => {
    // 該擋的都實測過會執行 YAML 裡的程式碼（PyYAML 6.0.3）
    for (const l of ['data = yaml.unsafe_load(text)', 'docs = yaml.unsafe_load_all(f)', 'cfg = yaml.load(f, Loader=yaml.Loader)', 'cfg = yaml.load(f, Loader=yaml.UnsafeLoader)', 'cfg = yaml.load(f, Loader=CLoader)', 'cfg = yaml.load(f, yaml.Loader)']) assert.equal(lineHits('yaml-unsafe-load', 'app/config.py', l), 1, l);
    // 第一個是實際專案裡的寫法（PDF 轉檔工具 converter/handlers/data.py）
    for (const l of ['        data = yaml.safe_load(p.read_text(encoding="utf-8"))', 'cfg = yaml.load(f, Loader=yaml.SafeLoader)', 'cfg = yaml.load(f, Loader=yaml.CSafeLoader)', 'cfg = yaml.full_load(f)', 'cfg = yaml.load(f, Loader=yaml.FullLoader)', 'cfg = yaml.safe_load_all(f)']) assert.equal(lineHits('yaml-unsafe-load', 'app/config.py', l), 0, l);
    assert.equal(lineHits('yaml-unsafe-load', 'docs/a.md', 'yaml.unsafe_load(x)'), 0, '文件範例不檢查');
  });

  test('hooks-deps-disabled：擋關掉 hooks / query 依賴檢查，不擋其他規則的 eslint-disable 與整檔停用', () => {
    // 前 4 個是實際專案（React 前端）git 歷史裡的寫法
    for (const l of [
      '    // eslint-disable-next-line react-hooks/exhaustive-deps',
      '  }, [vesselId, vessels]); // eslint-disable-line react-hooks/exhaustive-deps',
      '  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only on mount',
      '    // eslint-disable-next-line react-hooks/exhaustive-deps -- URL defaults once',
      '/* eslint-disable react-hooks/exhaustive-deps */',
      '  // eslint-disable-next-line no-console, react-hooks/rules-of-hooks',
      '  // eslint-disable-next-line @tanstack/query/exhaustive-deps',
      "      'react-hooks/exhaustive-deps': 'off',",
      '    "react-hooks/rules-of-hooks": 0,',
      "      '@tanstack/query/exhaustive-deps': ['off'],",
      '  // eslint-disable-next-line',
      '  }, [a]); // eslint-disable-line',
      '  // eslint-disable-next-line -- 先這樣',
      '        {/* eslint-disable-next-line */}',
    ]) assert.equal(lineHits('hooks-deps-disabled', 'frontend/src/pages/OrderPage.tsx', l), 1, l);
    for (const l of [
      '  // eslint-disable-next-line no-console',
      '/* eslint-disable */',
      "      'react-hooks/exhaustive-deps': 'error',",
      "      'react-hooks/exhaustive-deps': 'warn',",
      "      'react-hooks/exhaustive-deps': ['error', { additionalHooks: 'useMyEffect' }],",
      '  useEffect(() => { load(id) }, [id, load]);',
      '  // 不要用 eslint-disable-next-line 關掉 react-hooks 的檢查，要修好依賴',
    ]) assert.equal(lineHits('hooks-deps-disabled', 'frontend/src/pages/OrderPage.tsx', l), 0, l);
    assert.equal(lineHits('hooks-deps-disabled', 'frontend/.eslintrc.json', '    "react-hooks/exhaustive-deps": "off",'), 1, 'JSON 設定也擋');
    assert.equal(lineHits('hooks-deps-disabled', 'frontend/.eslintrc', '    "react-hooks/exhaustive-deps": "off",'), 1, '.eslintrc 也擋');
    assert.equal(lineHits('hooks-deps-disabled', 'frontend/package.json', '      "react-hooks/exhaustive-deps": "off"'), 1, 'package.json 的 eslintConfig 也擋');
    // 實際專案 commit 過的 lint 報告：整行 JSON 列出 eslint-disable 註解與規則名，不是程式碼
    const report = '[{"filePath":"src/a.tsx","suppressedMessages":[{"ruleId":"react-hooks/exhaustive-deps","suppressions":[{"kind":"directive","justification":""}]}],"source":"// eslint-disable-next-line react-hooks/exhaustive-deps"}]';
    assert.equal(lineHits('hooks-deps-disabled', 'frontend/lint-output.json', report), 0, 'lint 報告不擋');
    assert.equal(lineHits('hooks-deps-disabled', 'docs/frontend.md', '// eslint-disable-next-line react-hooks/exhaustive-deps'), 0, '文件範例不檢查');
    assert.equal(lineHits('hooks-deps-disabled', 'app/main.py', '# eslint-disable-next-line react-hooks/exhaustive-deps'), 0, '只看 JS / TS / JSON');
    assert.equal(lineHits('hooks-deps-disabled', 'frontend/src/a.tsx', '}, []); // eslint-disable-line react-hooks/exhaustive-deps -- code-check:allow 使用者同意：只在掛載時讀 URL'), 0, 'code-check:allow 放行');
  });

  // 2026-12-03 用 oxlint 的專案回報：註解寫 oxlint 的規則名（react/exhaustive-deps）、oxlint-disable、.oxlintrc.json 設成 off / allow
  test('hooks-deps-disabled：oxlint 的寫法也擋', () => {
    for (const l of [
      '  // eslint-disable-next-line react/exhaustive-deps',
      '  }, []); // oxlint-disable-line react-hooks/exhaustive-deps',
      '  // oxlint-disable-next-line react/rules-of-hooks',
      '  // oxlint-disable-next-line',
    ]) assert.equal(lineHits('hooks-deps-disabled', 'web/src/App.tsx', l), 1, l);
    assert.equal(lineHits('hooks-deps-disabled', 'web/.oxlintrc.json', '    "react/exhaustive-deps": "allow",'), 1);
    assert.equal(lineHits('hooks-deps-disabled', 'web/.oxlintrc.json', '    "react-hooks/exhaustive-deps": "off"'), 1);
    assert.equal(lineHits('hooks-deps-disabled', 'web/.oxlintrc.json', '    "react/exhaustive-deps": "deny",'), 0);
    assert.equal(lineHits('hooks-deps-disabled', 'web/src/App.tsx', '  // oxlint-disable-next-line no-console'), 0);
  });

  test('check-guardrails 認得的內建規則 id = 實際的內建規則', () => {
    const src = fs.readFileSync(path.join(TEMPLATE, 'scripts', 'check-guardrails.mjs'), 'utf8');
    const listed = JSON.parse(src.match(/const builtin = (\[[^\]]*\])/)![1].replace(/'/g, '"'));
    assert.deepEqual(listed, BUILTIN.map((r) => r.id));
  });

  test('文件裡的範例不檢查；code-check:allow 放行那一行', () => {
    assert.equal(lineHits('cors-wildcard', 'docs/a.md', 'Access-Control-Allow-Origin: "*"'), 0);
    assert.equal(lineHits('cors-wildcard', '.cursor/rules/a.mdc', "origin: '*'"), 0);
    assert.equal(lineHits('cors-wildcard', 'src/a.ts', "app.enableCors({ origin: '*' }) // code-check:allow 本機開發用"), 0);
  });
});

describe('pre-commit 整合', { skip: !gitAvailable() && '沒有 git' }, () => {
  const setup = (t: TestContext): string => {
    const dir = makeSandbox(t);
    sync(dir);
    git(dir, 'init', '-q');
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['core.autocrlf', 'false'], ['core.hooksPath', 'scripts/git-hooks']]) git(dir, 'config', k, v);
    git(dir, 'add', '-A');
    assert.equal(git(dir, 'commit', '-qm', 'chore: init').code, 0, '範本本身不可以被擋');
    return dir;
  };
  const commitFile = (dir: string, file: string, content: string) => {
    write(dir, file, content);
    git(dir, 'add', file);
    return git(dir, 'commit', '-qm', 'chore: x');
  };

  test('commit 建置產物 → 擋下，訊息指出檔案與做法', (t) => {
    const r = commitFile(setup(t), 'dist/app.exe', 'MZ');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /dist\/app\.exe/);
    assert.match(r.out, /codeDisable/);
  });

  // 只寫例外時，AI 被擋下 5 次有 4 次直接加例外繞過（2026-11-30 實測），所以訊息要先寫怎麼修
  test('擋下時的訊息：每條都寫「→ 正確做法」，而且先寫怎麼修、再寫例外（例外要先問使用者）', (t) => {
    for (const r of BUILTIN) assert.match(r.reason, /→/, `${r.id} 的 reason 要寫出正確做法`);
    const out = commitFile(setup(t), 'src/main.ts', "app.enableCors({ origin: '*' });\n").out;
    assert.match(out, /CORS 允許所有來源 → 改成明確的來源清單/);
    const fix = out.indexOf('照上面「→」後面的做法修正程式');
    const exception = out.indexOf('code-check:allow');
    assert.ok(fix >= 0 && exception > fix, '先寫怎麼修，再寫例外');
    assert.match(out, /先問使用者/);
  });

  test('CORS 全開 → 擋下；加 code-check:allow → 通過', (t) => {
    const dir = setup(t);
    assert.notEqual(commitFile(dir, 'src/main.ts', "app.enableCors({ origin: '*' });\n").code, 0);
    assert.equal(commitFile(dir, 'src/main.ts', "app.enableCors({ origin: '*' }); // code-check:allow 本機工具\n").code, 0);
  });

  test('codeDisable 關掉內建規則；code 加專案自己的規則', (t) => {
    const dir = setup(t);
    const f = '.claude/hooks/project-rules.json';
    const rules = JSON.parse(read(dir, f));
    write(dir, f, JSON.stringify({ ...rules, codeDisable: ['cors-wildcard'], code: [{ pattern: '\\bconsole\\.log\\(', files: '\\.ts$', reason: 'no console', bad: ['console.log(1)'], good: ['logger.log(1)'] }] }));
    git(dir, 'add', f);
    assert.equal(git(dir, 'commit', '-qm', 'docs(rules): x').code, 0);
    assert.equal(commitFile(dir, 'src/a.ts', "app.enableCors({ origin: '*' });\n").code, 0, '關掉的規則不擋');
    const r = commitFile(dir, 'src/b.ts', 'console.log(1);\n');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /no console/);
  });

  // 2026-12-03 用 oxlint 的專案回報：信任模式下，規則定義裡的 eslint-disable 字樣被 weakened-checks 當成放寬檢查
  test('信任模式：project-rules.json 的規則定義寫 eslint-disable 不會被 weakened-checks 擋；程式碼照擋', (t) => {
    const dir = setup(t);
    write(dir, '.claude/trust.json', JSON.stringify({ mode: 'ladder', level: 1 }));
    git(dir, 'add', '.claude/trust.json');
    assert.equal(git(dir, 'commit', '-qm', 'chore(trust): ladder').code, 0);
    const f = '.claude/hooks/project-rules.json';
    const rule = { pattern: '\\boxlint-disable[^\\n]*\\breact/exhaustive-deps\\b', files: '\\.tsx$', reason: '不要關掉 hooks 依賴檢查', bad: ['  // oxlint-disable-next-line react/exhaustive-deps'], good: ['  // eslint-disable-next-line no-console'] };
    write(dir, f, JSON.stringify({ ...JSON.parse(read(dir, f)), code: [rule] }, null, 2));
    git(dir, 'add', f);
    const ok = git(dir, 'commit', '-qm', 'docs(rules): oxlint 規則');
    assert.equal(ok.code, 0, ok.out);
    const blocked = commitFile(dir, 'src/c.ts', '// eslint-disable-next-line no-console\nconsole.info(1);\n');
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.out, /放寬檢查/);
  });

  // 2026-12-09 實地回報：weakened-checks 擋下時，訊息叫人加 code-check:allow，但這條規則不接受，AI 照做後白試一輪
  test('信任模式：只有 weakened-checks 擋下時，訊息不叫人加 code-check:allow；混了其他規則才兩種都講', (t) => {
    const dir = setup(t);
    write(dir, '.claude/trust.json', JSON.stringify({ mode: 'ladder', level: 1 }));
    git(dir, 'add', '.claude/trust.json');
    assert.equal(git(dir, 'commit', '-qm', 'chore(trust): ladder').code, 0);
    const only = commitFile(dir, 'src/c.ts', '// eslint-disable-next-line no-console\nconsole.info(1);\n');
    assert.notEqual(only.code, 0);
    assert.match(only.out, /weakened-checks 不接受 code-check:allow/);
    assert.doesNotMatch(only.out, /同意後才在該行加 code-check:allow/);
    git(dir, 'reset', '-q');
    const mixed = commitFile(dir, 'src/d.ts', "// eslint-disable-next-line no-console\nconsole.info(1);\napp.enableCors({ origin: '*' });\n");
    assert.notEqual(mixed.code, 0);
    assert.match(mixed.out, /weakened-checks 不接受 code-check:allow/);
    assert.match(mixed.out, /其他問題確定是誤判/);
  });
});

describe('自我檢查驗證專案的 code 規則', () => {
  const check = (dir: string) => runNode(path.join(dir, 'scripts', 'check-guardrails.mjs'), [], { cwd: dir });
  const withRules = (t: TestContext, extra: Record<string, unknown>) => {
    const dir = makeSandbox(t);
    const f = path.join(dir, '.claude', 'hooks', 'project-rules.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...extra }));
    return check(dir);
  };
  const GOOD = { pattern: '\\bconsole\\.log\\(', reason: 'r', bad: ['console.log(1)'], good: ['logger.log(1)'] };

  test('寫對 → 通過', (t) => assert.equal(withRules(t, { code: [GOOD] }).code, 0));
  for (const [name, extra, message] of [
    ['pattern 抓不到自己的 bad 例子', { code: [{ ...GOOD, pattern: 'zzz' }] }, /應該被擋/],
    ['太寬，連 good 例子都擋', { code: [{ ...GOOD, pattern: 'log' }] }, /不該被擋/],
    ['沒有例子', { code: [{ ...GOOD, good: [] }] }, /缺少 bad 或 good/],
    ['正規表示式寫錯', { code: [{ ...GOOD, pattern: '(' }] }, /寫錯了/],
    ['codeDisable 寫了不存在的 id', { codeDisable: ['nope'] }, /不存在的規則 id/],
  ] as [string, Record<string, unknown>, RegExp][]) {
    test(`抓得到：${name}`, (t) => {
      const r = withRules(t, extra);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, message);
    });
  }
});
