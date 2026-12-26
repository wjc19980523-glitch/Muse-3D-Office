// 全部输入均为合成数据。模拟 app-server 不发起工具请求，只有最终 JSON 可驱动内存副本。
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import child from 'node:child_process';
import net from 'node:net';
import { randomUUID } from 'node:crypto';

const forbid = () => { throw Error('结构化清单测试禁止外部进程和网络'); };
const guards = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']
  .map(name => mock.method(child, name, forbid));
guards.push(mock.method(globalThis, 'fetch', forbid), mock.method(net.Socket.prototype, 'connect', forbid));
syncBuiltinESMExports();
after(() => {
  const attempts = guards.reduce((count, guard) => count + guard.mock.callCount(), 0);
  mock.restoreAll();
  syncBuiltinESMExports();
  assert.equal(attempts, 0);
});
const { snapshotForModel, decodePlan, applyPlan, planSchema } = await import('../worker/dev/plan.mjs');
const { runDeveloper } = await import('../worker/dev/bridge.mjs');
const { workspace } = await import('../worker/dev/actions.mjs');

const name = 'src/示例.mjs';
const src = {name, content: 'export const count = 1;\n'};
const spec = {name: 'test/示例.test.mjs', content: "import test from 'node:test';\n"};
const large = {name: '未预读.txt', content: 'a'.repeat(101 * 1024)};
const change = {name, before: 'count = 1', after: 'count = 2'};
const summary = '已整理变更，待工作台核验。';
const plan = more => ({summary, changes: [], commands: [], test: false, ...more});
const encode = more => JSON.stringify(plan(more));
const command = (when, ...argv) => ({when, argv});
const good = () => ({code: 0, output: '# tests 1\n# pass 1\n# fail 0\n', timedOut: false, truncated: false});
const bad = () => ({...good(), code: 1, output: '# tests 1\n# pass 0\n# fail 1\n'});

test('清单 • 来源预算按 UTF-8 计算，任务点名文件优先，超预算源文件只列文件名', () => {
  const files = [{name: 'app.js', content: '中'.repeat(22000)},
    {name: '文档/说明.md', content: '文'.repeat(22000)}, large, spec];
  const {manifest, sources} = snapshotForModel(files, '修改说明.md');
  assert.deepEqual(manifest, files.map(f => f.name));
  assert.deepEqual(sources, [files[1], spec]);
  assert.ok(sources.reduce((n, f) => n + Buffer.byteLength(JSON.stringify(f)), 0) <= 100 * 1024);
  assert.equal(files[0].name, 'app.js');
});

test('清单 • 严格结构保留代码中的冒号、双引号、反斜杠及换行', () => {
  const expected = plan({
    changes: [{name, before: '', after: 'const s = {"msg":"x:y","slash":"\\\\"};\n'}],
    commands: [command('after', 'node', '--version')], test: true
  });
  assert.deepEqual(decodePlan(JSON.stringify(expected)), expected);
  for (const schema of [planSchema, planSchema.properties.changes.items, planSchema.properties.commands.items]) {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
  }
});

test('清单 • 拒绝重复键，包括嵌套、转义同名键和未知字段', () => {
  const raw = encode({changes: [change], commands: [command('after', 'ls')]});
  for (const input of [
    raw.replace('"summary":', '"summary":"旧值","summary":'),
    raw.replace('"name":', '"na\\u006de":"其他.js","name":'),
    raw.replace('"before":', '"before":"旧值","before":'),
    raw.replace('"argv":', '"argv":[],"argv":'),
    raw.replace('"when":', '"command":"other","when":'),
    raw.replace('"test":', '"extra":true,"test":'),
    raw + raw, '{', '[]', 'null', '{"summary":"x"}'
  ]) assert.throws(() => decodePlan(input));
});

test('清单 • 拦截无效路径、越权文件、超限条目、空替换及异常命令参数', () => {
  for (const badName of ['../越界.js', 'C:\\示例.js', 'src\\示例.js', '.env', 'Auth.txt', 'node_modules/lib.js']) {
    assert.throws(() => decodePlan(encode({changes: [{...change, name: badName}]})));
  }
  for (const invalid of [
    {test: 1}, {summary: ' '}, {summary: '字'.repeat(16001)}, {changes: {}},
    {changes: Array(37).fill(change)}, {changes: [{...change, after: change.before}]},
    {changes: [{...change, after: ' '}]}, {changes: [{...change, after: '界'.repeat(180000)}]},
    {commands: Array(9).fill(command('after', 'ls'))}, {commands: [command('later', 'ls')]},
    {commands: [command('after')]}, {commands: [command('after', 'node', '--version\nls')]},
    {commands: [command('before', 'ls', null)]}, {commands: [command('after', 'ls', 'x'.repeat(2001))]}
  ]) assert.throws(() => decodePlan(encode(invalid)));
});

function inMemory({readOnly = false, runner = good} = {}) {
  const files = structuredClone([src, spec, large]);
  const context = {...snapshotForModel(files, '调整示例'), readOnly, opened: new Set()};
  const calls = [], tools = [];
  const signal = new AbortController().signal;
  const edits = workspace({files}, {readOnly, signal, run: async ({argv, files: snapshot}) => {
    calls.push({argv, source: snapshot.find(f => f.name === name).content});
    return runner(calls.length, argv);
  }});
  async function invoke(tool, args) {
    tools.push(tool);
    const result = await edits.invoke(tool, args);
    if (result.ok && ['project_read', 'project_write'].includes(tool)) context.opened.add(args.name);
    return result;
  }
  return {context, calls, tools, signal, edits, invoke};
}

// 按实际进程接口回放握手、助手 item 与轮次结束。全程不调用 item/tool/call。
async function replay(raw, options = {}) {
  const h = inMemory(options);
  const sent = [], pids = [];
  const threadId = randomUUID(), turnId = randomUUID();
  const request = JSON.stringify({task: '调整示例', manifest: h.context.manifest, sources: h.context.sources});
  let ended = false, launches = 0;
  async function fakeRun(argv, {onLine, onSpawn, input}) {
    launches++;
    assert.ok(argv.includes('app-server') && argv.includes('--stdio'));
    assert.ok(argv.includes('features.shell_tool=false') && argv.includes('web_search="disabled"'));
    assert.ok(!argv.includes(request));
    const send = msg => sent.push(structuredClone(msg));
    const emit = msg => { if (!ended) onLine(msg, send, () => { ended = true; }); };
    onSpawn(381);
    input(send);
    emit({id: sent.at(-1).id, result: {userAgent: '模拟协议'}});
    const thread = sent.at(-1);
    assert.equal(thread.method, 'thread/start');
    emit({id: thread.id, result: {
      thread: {id: threadId, ephemeral: true}, model: thread.params.model, modelProvider: 'openai',
      sandbox: {type: 'readOnly', networkAccess: false}, runtimeWorkspaceRoots: [], instructionSources: [],
      approvalPolicy: 'never', cwd: thread.params.cwd, reasoningEffort: 'ultra', serviceTier: null
    }});
    const start = sent.at(-1);
    assert.equal(start.method, 'turn/start');
    assert.deepEqual(start.params.outputSchema, planSchema);
    assert.deepEqual(start.params.environments, []);
    assert.deepEqual(start.params.sandboxPolicy, {type: 'readOnly', networkAccess: false});
    assert.deepEqual(start.params.input, [{type: 'text', text: request}]);
    const turn = {id: turnId, status: 'inProgress', items: []};
    emit({id: start.id, result: {turn}});
    emit({method: 'turn/started', params: {threadId, turn}});
    const message = (id, phase, text) => emit({method: 'item/completed', params: {threadId, turnId,
      item: {type: 'agentMessage', id, phase, text}}});
    message('progress', 'commentary', encode({test: true}));
    message('final', 'final_answer', raw);
    if (options.duplicate) message('duplicate', 'final_answer', raw);
    if (!options.missingEnd) emit({method: 'turn/completed', params: {
      threadId, turn: {...turn, status: options.status || 'completed', error: null}
    }});
    assert.deepEqual(h.tools, [], '轮次结束和进程退出前不得执行最终清单');
    return {code: options.code ?? 0, out: '', err: '', issue: ''};
  }
  const result = await runDeveloper({
    request, context: h.context, started: pid => pids.push(pid), signal: h.signal, invoke: h.invoke, run: fakeRun
  });
  assert.equal(launches, 1);
  assert.deepEqual(pids, [381]);
  assert.equal(result.toolCount, 0, '未模拟动态工具调用');
  return {...h, result};
}

test('清单桥接 • 零动态调用也能完成预读编辑、新建、前后命令与测试，按清单顺序工作', async () => {
  const h = await replay(encode({
    changes: [change, {name, before: 'count = 2', after: 'count = 3'},
      {name: 'README.md', before: '', after: '说明。'}],
    commands: [command('after', 'ls'), command('before', 'node', '--version')], test: true
  }));
  assert.ok(h.result.ok, h.result.error);
  assert.equal(h.result.summary, summary);
  assert.deepEqual(h.tools, ['project_run', 'project_read', 'project_replace', 'project_replace',
    'project_write', 'project_run', 'project_test']);
  assert.deepEqual(h.calls.map(c => c.argv), [['node', '--version'], ['ls'], ['node', '--test']]);
  assert.equal(h.calls[0].source, src.content);
  assert.equal(h.calls[1].source, src.content.replace('1', '3'));
  const verified = await h.edits.verify();
  assert.deepEqual(verified.changed, [name, 'README.md']);
  assert.equal(verified.tests, 1);
  assert.equal(h.calls.length, 3);
});

test('清单桥接 • 未预读、冒充新文件、无唯一匹配或越界均不改副本，非允许命令不交给执行器', async () => {
  for (const badPlan of [
    {changes: [{name: large.name, before: 'a', after: 'b'}]},
    {changes: [{name, before: '', after: '覆盖现有文件'}]},
    {changes: [{...change, before: '未找到'}]},
    {changes: [{...change, before: 'o'}]},
    {changes: [{...change, name: '../other.js'}]},
    {commands: [command('before', 'powershell')]},
    {commands: [command('after', 'bash', '-c', 'ls')]}
  ]) {
    const h = await replay(encode(badPlan));
    assert.equal(h.result.ok, false);
    assert.equal(h.result.summary, '');
    assert.deepEqual(h.edits.changed(), []);
    assert.equal(h.calls.length, 0);
  }
});

test('清单桥接 • 只读可运行检查，不允许改动或由空清单伪造完成', async () => {
  const yes = await replay(encode({commands: [command('after', 'ls')]}), {readOnly: true});
  assert.equal(yes.result.ok, true);
  assert.deepEqual(yes.tools, ['project_run']);
  for (const badPlan of [{changes: [change], commands: [command('before', 'ls')]}, {}]) {
    const no = await replay(encode(badPlan), {readOnly: true});
    assert.equal(no.result.ok, false);
    assert.deepEqual(no.tools, []);
  }
});

test('清单桥接 • 非 JSON、重复键、重复最终消息、未成功完成轮次或进程时不得执行清单', async () => {
  const valid = encode({test: true});
  for (const [text, options] of [
    ['纯文本答复', {}], [valid.replace('"test":', '"test":false,"test":'), {}],
    [valid, {duplicate: true}], [valid, {status: 'failed'}], [valid, {missingEnd: true}], [valid, {code: 1}]
  ]) {
    const h = await replay(text, options);
    assert.equal(h.result.ok, false);
    assert.deepEqual(h.tools, []);
    assert.deepEqual(h.edits.changed(), []);
  }
});

test('清单桥接 • 修改前可复现用例失败，修改后必须通过，不能忽略超时或截断', async () => {
  const raw = encode({changes: [change], commands: [command('before', 'node', '--test')], test: true});
  const fixed = await replay(raw, {runner: i => i === 1 ? bad() : good()});
  assert.equal(fixed.result.ok, true);
  assert.equal((await fixed.edits.verify()).tests, 1);
  assert.deepEqual(fixed.calls.map(c => c.source), [src.content, src.content.replace('1', '2')]);
  const broken = await replay(raw, {runner: bad});
  assert.equal(broken.result.ok, false);
  for (const flag of ['truncated', 'timedOut']) {
    const h = await replay(raw, {runner: () => ({...bad(), [flag]: true})});
    assert.equal(h.result.ok, false);
    assert.deepEqual(h.edits.changed(), []);
  }
});

test('清单桥接 • 清单未要求测试，工作区仍对变更进行最终验证', async () => {
  const h = await replay(encode({changes: [change]}), {runner: bad});
  assert.equal(h.result.ok, true);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.edits.verify());
  assert.deepEqual(h.calls.map(c => c.argv), [['node', '--test']]);
});

test('清单 • 经交互补读的文件名不能被空 before 当作新文件覆盖', async () => {
  const h = inMemory();
  h.context.opened.add(large.name);
  const p = decodePlan(encode({changes: [{name: large.name, before: '', after: '覆盖'}]}));
  await assert.rejects(applyPlan(p, h.context, h.invoke, 1));
  assert.deepEqual(h.tools, []);
});
