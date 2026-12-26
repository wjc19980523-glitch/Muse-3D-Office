// 只重放合成的 stdio 协议。即使遗漏依赖注入，也不能启动 Codex 或调用系统终端。
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import child from 'node:child_process';
import { setImmediate as tick } from 'node:timers/promises';

const prohibited = () => { throw Error('协议测试禁止启动进程或发出网络请求'); };
const blocked = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']
  .map(name => mock.method(child, name, prohibited));
blocked.push(mock.method(globalThis, 'fetch', prohibited));
syncBuiltinESMExports();
after(() => {
  const attempts = blocked.reduce((n, fn) => n + fn.mock.callCount(), 0);
  mock.restoreAll();
  syncBuiltinESMExports();
  assert.equal(attempts, 0);
});
const { runDeveloper } = await import('../worker/dev/bridge.mjs');
const request = '请列出已登记项目并说明结果。';
const summary = '已经列出项目。未改动任何文件。';
const pid = 7189;

async function replay(options = {}) {
  const threadId = randomUUID(), turnId = randomUUID(), callId = 'call_' + randomUUID();
  const controller = new AbortController();
  const seen = {spawned: [], argv: [], sent: [], invoked: [], responses: [], ended: false};
  async function invoke(name, args) {
    seen.invoked.push({name, args});
    await tick(); // 工具调用需要异步完成后才会写入 stdin。
    return {ok: true, text: 'result'};
  }
  async function fakeRun(argv, {input, onLine, onSpawn, signal}) {
    seen.argv.push(argv);
    seen.signal = signal;
    const queue = [];
    const send = value => {
      const message = structuredClone(value);
      seen.sent.push(message);
      queue.push(message);
    };
    const end = () => { seen.ended = true; };
    let issue = '';
    function emit(message) {
      if (seen.ended || signal?.aborted) return;
      try { onLine(structuredClone(message), send, end); }
      catch { issue = '输出格式损坏'; end(); }
    }
    const notify = (method, params) => emit({method, params});
    function item(phase, value) {
      notify('item/' + phase, {threadId, turnId, item: value,
        [phase === 'started' ? 'startedAtMs' : 'completedAtMs']: Date.now()});
    }
    function finish() {
      notify('thread/tokenUsage/updated', {threadId, turnId, tokenUsage: {
        last: {inputTokens: 7, outputTokens: 2, totalTokens: 9},
        total: {inputTokens: 42, outputTokens: 19, totalTokens: 61, privateField: '不应入库'}
      }});
      const agent = {type: 'agentMessage', id: 'assistant', phase: 'final_answer', text: summary};
      if (!options.noFinal) {
        item('started', {...agent, text: ''});
        notify('item/agentMessage/delta', {threadId, turnId, itemId: agent.id, delta: '中途片段'});
        item('completed', agent);
      }
      if (!options.noCompletion) {
        const status = options.status || 'completed';
        notify('turn/completed', {threadId, turn: {id: turnId, status, items: [],
          error: status === 'failed' ? {message: '模拟失败'} : null}});
      }
    }
    const tool = options.tool || 'project_list';
    const dynamic = {type: 'dynamicToolCall', id: callId, namespace: null,
      tool, arguments: {}, status: 'inProgress', success: null, contentItems: null};
    const toolRequest = id => emit({id, method: 'item/tool/call', params: {
      threadId: options.otherThread ? randomUUID() : threadId,
      turnId: options.otherTurn ? randomUUID() : turnId,
      callId, namespace: options.namespace || null, tool, arguments: {}
    }});
    function accept({id, method, params, result, error}) {
      switch (method) {
        case 'initialize':
          emit({id, result: {userAgent: 'mock-codex', platformFamily: 'windows', platformOs: 'windows'}});
          break;
        case 'initialized': break;
        case 'thread/start':
          emit({id, result: {
            thread: {id: threadId, ephemeral: true}, model: params.model, modelProvider: 'openai',
            sandbox: {type: 'readOnly', networkAccess: false}, runtimeWorkspaceRoots: [],
            instructionSources: [], approvalPolicy: 'never', cwd: params.cwd,
            reasoningEffort: 'ultra', serviceTier: null, ...options.thread
          }});
          break;
        case 'turn/start': {
          const turn = {id: turnId, status: 'inProgress', items: []};
          emit({id, result: {turn}});
          notify('turn/started', {threadId, turn});
          item('completed', {type: 'agentMessage', id: 'preamble', phase: 'commentary', text: '正在查看项目。'});
          if (options.noTool) finish();
          else if (options.forbiddenItem) {
            item('started', {type: options.forbiddenItem, id: 'not-allowed'});
            finish();
          } else {
            item('started', dynamic);
            toolRequest('server-call-1');
          }
          break;
        }
        case 'turn/interrupt': emit({id, result: {}}); break;
        case undefined:
          seen.responses.push({id, result, error});
          if (options.replay && seen.responses.length === 1) {
            // 更换 JSON-RPC 请求号，但重用同一工具 callId。
            toolRequest('server-call-2');
          } else {
            item('completed', {...dynamic, status: result?.success ? 'completed' : 'failed',
              success: result?.success ?? false, contentItems: result?.contentItems ?? []});
            finish();
          }
          break;
        default: throw Error('出现未预期的客户端方法 ' + method);
      }
    }
    onSpawn?.(pid);
    input(send);
    // 不等待真实子进程超时。同步握手完成后，保留若干事件循环给异步工具响应。
    for (let n = 0; n < 48 && !seen.ended && !signal?.aborted; n++) {
      if (queue.length) accept(queue.shift());
      else await tick();
    }
    return {code: options.code ?? 0, issue, out: '', err: ''};
  }
  const result = await runDeveloper({request, signal: controller.signal, handshakeOnly: !!options.handshakeOnly,
    started: value => seen.spawned.push(value), invoke, run: fakeRun});
  assert.equal(seen.argv.length, 1, '仅允许一次模拟启动');
  assert.deepEqual(seen.spawned, [pid]);
  return {result, seen};
}

test('开发桥接 • 使用受限临时线程，异步调用项目工具，采用最终中文答复', async () => {
  const {result, seen} = await replay();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.completed, true);
  assert.equal(result.code, 0);
  assert.equal(result.summary, summary);
  assert.equal(result.toolCount, 1);
  assert.equal(result.turnSent, true);
  assert.equal(result.uncertain, false);
  assert.deepEqual(result.usage, {input_tokens: 42, output_tokens: 19, total_tokens: 61});
  assert.ok(seen.ended);
  assert.deepEqual(seen.invoked, [{name: 'project_list', args: {}}]);
  assert.equal(seen.responses.length, 1);
  const reply = seen.responses[0];
  assert.equal(reply.id, 'server-call-1');
  assert.equal(reply.result.success, true);
  assert.equal(reply.result.contentItems[0].type, 'inputText');
  assert.match(reply.result.contentItems[0].text, /result/);
  assert.deepEqual(seen.sent.filter(m => m.method).map(m => m.method),
    ['initialize', 'initialized', 'thread/start', 'turn/start']);
  const [argv] = seen.argv;
  assert.ok(argv.includes('app-server') && (argv.includes('--stdio') || argv.includes('stdio://')));
  for (const flag of ['forced_login_method="chatgpt"', 'model_provider="openai"',
    'features.shell_tool=false', 'features.apps=false', 'features.plugins=false',
    'features.hooks=false', 'features.multi_agent=false', 'web_search="disabled"']) {
    assert.ok(argv.includes(flag), flag);
  }
  assert.ok(!argv.some(arg => /--dangerously|--oss|ws:\/\/|danger-full-access/.test(arg)));
  assert.ok(!argv.includes(request));
  const params = name => seen.sent.find(m => m.method === name).params;
  assert.equal(params('initialize').capabilities.experimentalApi, true);
  const thread = params('thread/start'), turn = params('turn/start');
  assert.equal(turn.effort,'ultra');assert.equal(thread.ephemeral, true);
  assert.equal(thread.allowProviderModelFallback, false);
  assert.equal(thread.sandbox, 'read-only');
  assert.equal(thread.approvalPolicy, 'never');
  assert.deepEqual(thread.environments, []);
  assert.ok(thread.dynamicTools.some(t => t.name === 'project_list' && t.type === 'function'));
  assert.ok(thread.dynamicTools.every(t => t.inputSchema && !['shell', 'exec_command', 'write_stdin'].includes(t.name)));
  assert.deepEqual(turn.environments, []);
  assert.deepEqual(turn.sandboxPolicy, {type: 'readOnly', networkAccess: false});
  assert.ok(turn.input.some(i => i.type === 'text' && i.text.includes(request)));
});

test('开发桥接 • 仅校验握手不发送任务内容或启动轮次', async () => {
  const {result, seen} = await replay({handshakeOnly: true});
  assert.equal(result.ok, true);
  assert.equal(result.turnSent, false);
  assert.equal(result.toolCount, 0);
  assert.equal(seen.invoked.length, 0);
  assert.deepEqual(seen.sent.map(m => m.method), ['initialize', 'initialized', 'thread/start']);
  assert.ok(!JSON.stringify(seen.sent).includes(request));
});

for (const [title, options] of [
  ['跨线程', {otherThread: true}], ['跨轮次', {otherTurn: true}],
  ['未登记工具', {tool: 'exec_command'}], ['错误命名空间', {namespace: 'other'}],
  ['重复调用号', {replay: true}], ['内置命令事件', {forbiddenItem: 'commandExecution'}]
]) {
  test('开发桥接 • 拒绝' + title, async () => {
    const {result, seen} = await replay(options);
    assert.equal(seen.invoked.length, options.replay ? 1 : 0);
    assert.equal(result.ok, false);
  });
}

for (const [title, options] of [
  ['缺少最终消息', {noFinal: true}], ['缺少完成事件', {noCompletion: true}],
  ['无实际工具操作', {noTool: true}],
  ['轮次失败', {status: 'failed'}], ['轮次中断', {status: 'interrupted'}],
  ['异常进程退出', {code: 1}]
]) {
  test('开发桥接 • ' + title + '不能报成功', async () => {
    const {result} = await replay(options);
    assert.equal(result.ok, false);
    assert.equal(result.summary, '');
    if (options.noCompletion) assert.equal(result.uncertain, true);
  });
}

for (const [title, thread] of [
  ['沙箱开放网络', {sandbox: {type: 'readOnly', networkAccess: true}}],
  ['切换提供商', {modelProvider: 'other'}],
  ['推理降级', {reasoningEffort:'high'}],['切换到快速档', {serviceTier:'priority'}],
  ['外部指令源', {instructionSources: ['C:\\example\\AGENTS.md']}]
]) {
  test('开发桥接 • ' + title + '在轮次开始前拦截', async () => {
    const {result, seen} = await replay({thread});
    assert.equal(result.ok, false);
    assert.ok(!seen.sent.some(m => m.method === 'turn/start'));
    assert.equal(seen.invoked.length, 0);
  });
}
