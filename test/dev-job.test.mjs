// 仅在独立临时目录使用本机项目登记与写回逻辑。桥接、命令、模型状态全部为内存替身。
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const prohibit = () => { throw Error('测试禁止启动真实进程或连接网络'); };
const blocked = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']
  .map(name => mock.method(child, name, prohibit));
blocked.push(mock.method(globalThis, 'fetch', prohibit));
syncBuiltinESMExports();
after(() => {
  const count = blocked.reduce((sum, fn) => sum + fn.mock.callCount(), 0);
  mock.restoreAll();
  syncBuiltinESMExports();
  assert.equal(count, 0);
});
const { selectProject, prepare, runJob } = await import('../worker/dev/job.mjs');
const { registerProject, unregisterProject, openProject } = await import('../worker/dev/project.mjs');

const source = 'src/index.mjs', original = 'export const count = 1;\n';
const nodeTest = 'test/index.test.mjs';
const defaults = {
  [source]: original,
  [nodeTest]: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('示例', () => assert.ok(true));\n"
};
const summary = '已在隔离副本完成检查。';
const history = [{question: '上次的问题', answer: '上次的回复', files: []}];
const read = file => readFileSync(file, 'utf8');
const pass = (overrides = {}) => ({
  code: 0, output: '模拟内部输出\n# tests 2\n# pass 2\n# fail 0\n',
  timedOut: false, truncated: false, ...overrides
});
const fail = () => pass({code: 1, output: '# tests 2\n# pass 1\n# fail 1\n'});

function fixture(t, files = defaults) {
  const root = mkdtempSync(join(tmpdir(), '数茧 开发模拟-'));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 3}));
  const home = join(root, '工作台'), folder = join(root, '示例工程');
  mkdirSync(home);
  mkdirSync(folder);
  for (const [file, data] of Object.entries(files)) {
    const path = join(folder, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, data);
  }
  registerProject(home, 'demo', folder);
  const target = join(folder, source);
  const id = randomUUID();
  const controller = new AbortController();
  const calls = [], requests = [], pids = [], approvals = [];
  async function execute(script, options = {}) {
    const choice = selectProject('【' + (options.mode || '项目') + ' demo】按要求处理示例工程');
    // 新建项目也使用已准备好的空白临时项目，绝不触及真实的手机开发项目目录。
    const project = choice.mode === '新建项目' ? openProject(home, 'demo') : prepare(home, choice);
    const bridge = async ({request, started, invoke}) => {
      requests.push(JSON.parse(request));
      started(1234);
      await script(invoke);
      return {ok: true, code: 0, completed: true, summary, ...options.outcome};
    };
    const run = async ({argv, files, timeoutMs}) => {
      calls.push({argv, files: structuredClone(files), timeoutMs});
      return options.run ? options.run(argv, files, calls.length) : pass();
    };
    const authorize = async () => {
      approvals.push(id);
      return options.authorize ? options.authorize() : true;
    };
    return runJob({choice, project, id, task: {history}, signal: controller.signal, authorize,
      started: pid => pids.push(pid), bridge, run});
  }
  return {home, folder, target, id, controller, calls, requests, pids, approvals, execute};
}

async function checked(invoke, name, args = {}, ok = true) {
  const result = await invoke(name, args);
  assert.equal(result.ok, ok, name + ' 返回值');
  return result.text;
}
async function edit(invoke) {
  assert.ok(JSON.parse(await checked(invoke, 'project_list')).includes(source));
  const data = JSON.parse(await checked(invoke, 'project_read', {name: source, offset: 0}));
  assert.equal(data.content, original);
  await checked(invoke, 'project_replace', {name: source, before: '= 1;', after: '= 2;'});
}
function unchanged(f, result) {
  assert.equal(result.ok, false);
  assert.equal(result.answer, undefined);
  assert.equal(read(f.target), original);
  assert.equal(existsSync(join(f.home, 'project-backups', f.id)), false);
}

test('开发任务 • 仅显式项目标记进入开发模式，拒绝无效别名、空白任务及未登记项目', t => {
  assert.equal(selectProject('普通提问中出现【项目 demo】不应自动派到项目'), null);
  assert.deepEqual(selectProject('  【新建项目 demo】生成一个例子  '), {mode: '新建项目', alias: 'demo', task: '生成一个例子'});
  assert.deepEqual(selectProject('[检查 demo-2]运行检查'), {mode: '检查', alias: 'demo-2', task: '运行检查'});
  assert.deepEqual(selectProject('【项目 demo】\n改进\n测试'), {mode: '项目', alias: 'demo', task: '改进\n测试'});
  for (const text of ['【项目 ../demo】检查', '【项目 con】检查', '[项目 大写]检查', '【检查 demo】 ',
    '[新建项目 C:\\示例]创建', '【项目 demo】\u0000']) assert.throws(() => selectProject(text));
  const f = fixture(t);
  assert.throws(() => prepare(f.home, selectProject('【项目 unknown】继续任务')));
});

test('开发任务 • 只在通过验证后写回并备份，报告含任务号、变更和命令，不含原始输出或项目绝对路径', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    await edit(invoke);
    await checked(invoke, 'project_test');
    assert.equal(read(f.target), original);
  }, {authorize: () => read(f.target) === original});
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.checks, {thread: true, verified: true, applied: true});
  assert.deepEqual(f.pids, [1234]);
  assert.deepEqual(f.approvals, [f.id]);
  assert.equal(f.requests[0].project, 'demo');
  assert.deepEqual(f.requests[0].history, history);
  assert.equal(f.calls.length, 1, '同一版本通过的自动测试不重复运行');
  assert.deepEqual(f.calls[0].argv, ['node', '--test']);
  assert.equal(result.tests, 2);
  assert.deepEqual(result.projectPaths, [f.target]);
  assert.equal(read(f.target), original.replace('1', '2'));
  assert.equal(read(join(result.backup, source)), original);
  assert.match(result.answer.proof, /^SJ-[A-Z0-9]{12}$/);
  assert.equal(result.answer.files.length, 1);
  const report = result.answer.files[0];
  assert.equal(report.name, '开发执行报告.md');
  for (const part of [f.id, source, 'node --test', '退出码 0', summary]) assert.ok(report.content.includes(part), part);
  assert.ok(!JSON.stringify(result.answer).includes('模拟内部输出'));
  assert.ok(!report.content.includes(f.folder));
  assert.ok(!existsSync(join(f.folder, report.name)));
});

test('开发任务 • 未读取不得覆盖，拒绝越界路径、额外字段、无效偏移、未知工具和非允许命令', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    const bad = [
      ['project_write', {name: source, content: '未经读取'}],
      ['project_replace', {name: source, before: '1', after: '2'}],
      ['project_read', {name: '../x.js', offset: 0}],
      ['project_read', {name: source, offset: -1}],
      ['project_list', {extra: true}],
      ['project_write', {name: 'C:\\bad.js', content: '无效路径'}],
      ['project_run', {argv: ['powershell']}],
      ['project_run', {argv: 'node --test'}],
      ['project_run', {argv: ['node', 'a\nb']}],
      ['shell', {}]
    ];
    for (const [name, args] of bad) await checked(invoke, name, args, false);
  });
  unchanged(f, result);
  assert.equal(f.calls.length, 0);
  assert.equal(f.approvals.length, 0);
});

for (const [name, reply] of [
  ['测试失败', fail()], ['测试为空', pass({output: '# tests 0\n# pass 0\n'})],
  ['通过数不符', pass({output: '# tests 3\n# pass 2\n'})], ['命令超时', pass({timedOut: true})],
  ['输出被截断', pass({truncated: true})], ['无测试汇总', pass({output: ''})]
]) {
  test('开发任务 • ' + name + '拒绝写回', async t => {
    const f = fixture(t);
    const result = await f.execute(edit, {run: () => reply});
    unchanged(f, result);
    assert.equal(f.calls.length, 1);
    assert.equal(f.approvals.length, 0);
  });
}

test('开发任务 • 副本修改后即使模型漏调测试也会补测，最终版本失败不沿用旧结果', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    await edit(invoke);
    await checked(invoke, 'project_test');
    await checked(invoke, 'project_replace', {name: source, before: '= 2;', after: '= 3;'});
  }, {run: (argv, files, n) => n === 1 ? pass() : fail()});
  unchanged(f, result);
  assert.deepEqual(f.calls.map(c => c.files.find(v => v.name === source).content),
    [original.replace('1', '2'), original.replace('1', '3')]);
  assert.equal(f.approvals.length, 0);
});

test('开发任务 • 测试失败后在同一轮修复并重测，按最终通过版本写回', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    await edit(invoke);
    await checked(invoke, 'project_test', {}, false);
    await checked(invoke, 'project_replace', {name: source, before: '= 2;', after: '= 3;'});
    await checked(invoke, 'project_test');
  }, {run: (argv, files, n) => n === 1 ? fail() : pass()});
  assert.equal(result.ok, true);
  assert.equal(read(f.target), original.replace('1', '3'));
  assert.equal(result.tests, 2);
  assert.deepEqual(result.commands.map(c => c.ok), [false, true]);
});

for (const reason of ['授权拒绝', '撤销项目', '撤销后重新登记', '检查期间停止', '本机同时修改']) {
  test('开发任务 • ' + reason + '均不能覆盖本机内容', async t => {
    const f = fixture(t);
    const result = await f.execute(edit, {authorize: () => {
      if (reason.startsWith('撤销')) unregisterProject(f.home, 'demo');
      if (reason === '撤销后重新登记') registerProject(f.home, 'demo', f.folder);
      if (reason === '检查期间停止') f.controller.abort();
      if (reason === '本机同时修改') writeFileSync(f.target, '本机改动');
      return reason !== '授权拒绝';
    }});
    assert.equal(result.ok, false);
    assert.equal(result.answer, undefined);
    assert.equal(read(f.target), reason === '本机同时修改' ? '本机改动' : original);
    assert.equal(f.approvals.length, 1);
  });
}

test('开发任务 • 检查模式允许读取和测试，不可写入、替换或创建文件', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    await checked(invoke, 'project_read', {name: source, offset: 0});
    await checked(invoke, 'project_write', {name: 'extra.js', content: '禁止'}, false);
    await checked(invoke, 'project_replace', {name: source, before: '1', after: '2'}, false);
    await checked(invoke, 'project_test');
  }, {mode: '检查'});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.checks.applied, false);
  assert.deepEqual(result.projectPaths, []);
  assert.equal(read(f.target), original);
  assert.ok(!existsSync(join(f.folder, 'extra.js')));
});

test('开发任务 • 只读检查中失败的自动测试不能被随后成功的普通命令掩盖', async t => {
  const f = fixture(t);
  const result = await f.execute(async invoke => {
    await checked(invoke, 'project_test', {}, false);
    await checked(invoke, 'project_run', {argv: ['ls']});
  }, {mode: '检查', run: argv => argv[0] === 'ls' ? pass({output: 'src\n'}) : fail()});
  unchanged(f, result);
});

test('开发任务 • 未找到自动测试时，随后普通命令成功也不能将检查判为通过', async t => {
  const f = fixture(t, {[source]: original});
  const result = await f.execute(async invoke => {
    await checked(invoke, 'project_test', {}, false);
    await checked(invoke, 'project_run', {argv: ['ls']});
  }, {mode: '检查', run: () => pass({output: 'src\n'})});
  assert.deepEqual(f.calls.map(c => c.argv), [['ls']]);
  assert.equal(f.approvals.length, 0);
  unchanged(f, result);
});

test('开发任务 • 无工具、无摘要和未完成的桥接均不能写回', async t => {
  for (const outcome of [{}, {summary: '  '}, {completed: false}, {ok: false}, {code: 1}]) {
    const f = fixture(t);
    unchanged(f, await f.execute(Object.keys(outcome).length ? edit : async () => {}, {outcome}));
    assert.equal(f.approvals.length, 0);
  }
});

test('开发任务 • 无测试拒绝写回，空项目无改动不生成新文件', async t => {
  const f = fixture(t, {[source]: original});
  unchanged(f, await f.execute(edit));
  assert.equal(f.calls.length, 0);
  const empty = fixture(t, {});
  const result = await empty.execute(async invoke => {
    await checked(invoke, 'project_run', {argv: ['ls']});
  }, {mode: '新建项目'});
  assert.equal(result.ok, false);
  assert.equal(empty.approvals.length, 0);
});

test('开发任务 • 空临时项目可新建代码和测试，Node 和 Python 各自通过后才发布', async t => {
  const f = fixture(t, {});
  const result = await f.execute(async invoke => {
    for (const [name, content] of Object.entries({...defaults, 'tests/test_sample.py': 'import unittest\n'})) {
      await checked(invoke, 'project_write', {name, content});
    }
  }, {mode: '新建项目', run: argv => argv[0] === 'python3' ? pass({output: 'Ran 3 tests in 0.03s\nOK\n'}) : pass()});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.tests, 5);
  assert.deepEqual(f.calls.map(c => c.argv), [['node', '--test'], ['python3', '-m', 'unittest', 'discover', '-s', 'tests']]);
  assert.equal(read(f.target), original);
  assert.equal(result.projectPaths.length, 3);
});
test('开发任务 • 仅运行命令显示实际输出，不宣称已通过测试，不把输出放进命令元数据', async t=>{
  const f=fixture(t);
  const r=await f.execute(async invoke=>checked(invoke,'project_run',{argv:['node','src/index.mjs']}),
   {mode:'检查',run:()=>pass({output:'库存 21 卷\n'})});
  assert.equal(r.ok,true);
  assert.match(r.answer.text,/库存 21 卷/);
  assert.match(r.answer.text,/未运行自动测试/);
  assert.doesNotMatch(JSON.stringify(r.commands),/库存/);
  assert.equal(r.checks.applied,false);
});
