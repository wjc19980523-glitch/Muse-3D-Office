// 直接调用正式 office.js 的 mount/update。仅模拟页面、导航及剪贴板，不加载 WebGL 或连接中转。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as office from '../relay/public/office.js';

const read = name => readFileSync(new URL('../relay/public/' + name, import.meta.url), 'utf8');
const html = read('index.html');
const app = read('app.js');
const version = html.match(/<html\b[^>]*\bdata-office-version="([^"]+)"/)?.[1];

test('员工管理 • 页面、可见版本、应用和办公室模块使用同一版本', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(office.UI_VERSION, version);
  assert.equal(app.match(/\bconst\s+UI_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1], version);
  const staff = html.match(/<section id="staff"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.match(staff, /<h2\b[^>]*>[^<]*已接入成员[\s\S]*?id="staffList"[\s\S]*?id="candidates"/);
  assert.equal(staff.replace(/<[^>]*>/g, '').match(/v(\d+\.\d+\.\d+)/)?.[1], version);
});

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  children = [];
  dataset = {};
  style = {};
  text = '';
  get textContent() { return this.text + this.children.map(n => n.textContent).join(''); }
  set textContent(text) { this.text = text; this.children = []; }
  get innerText() { return this.renderedText ?? this.textContent; }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) { this.textContent = ''; this.append(...nodes); }
  *descendants() {
    for (const node of this.children) { yield node; yield* node.descendants(); }
  }
  querySelector(tag) { return [...this.descendants()].find(n => n.tag === tag); }
  setAttribute(name, value) { this[name] = value; }
  toggleAttribute(name, yes) { this[name] = yes; }
  scrollIntoView() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose?.(); }
}

function mountStaff(t, oldPlan, {hash='#staff', clipboard, api={}} = {}) {
  const body = new Element('body');
  // 静态入口取自当前页面。卡片、候选和档案由正式模块创建，按实际父节点查询。
  for (const [,tag,attrs] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    if (!id && !/data-(member|page|go)=/.test(attrs)) continue;
    const node = new Element(tag);
    node.id = id;
    node.hidden = /\shidden\b/.test(attrs);
    if (tag === 'details') node.open = /\sopen\b/.test(attrs);
    for (const [,key,value] of attrs.matchAll(/data-(member|page|go)="([^"]+)"/g)) node.dataset[key] = value;
    if (id?.startsWith('tag-') || id === 'openComposer') node.append(new Element('span'));
    if (id === 'openComposer') node.append(new Element('svg'));
    body.append(node);
  }
  const byId = id => [...body.descendants()].find(n => n.id === id);
  const document = {
    body, documentElement:{dataset:{officeVersion:version}},
    addEventListener:body.addEventListener.bind(body),
    createElement:tag=>new Element(tag), getElementById:byId,
    querySelectorAll(selector) {
      const keys = [...selector.matchAll(/\[data-(member|page|go)\]/g)].map(m => m[1]);
      return [...body.descendants()].filter(n => keys.some(k => k in n.dataset));
    }
  };
  const plans = new Map(oldPlan === null ? [] : [['sj-office-plan-buddy',oldPlan]]);
  const localStorage = {getItem:key => plans.get(key) ?? null, setItem:(key,value) => plans.set(key,value)};
  const location = new URL(hash, 'https://office.example.test/');
  const history = {replaceState(_state, _title, url) { location.href = new URL(url,location).href; }};
  const listeners = new EventTarget();
  const window = {
    document, location, history, navigator:{clipboard}, scrollTo(){},
    addEventListener:listeners.addEventListener.bind(listeners)
  };
  // 独立取件页会建立跨标签监听。每个测试只使用本地替身，不能创建进程级通道。
  class BroadcastChannel extends EventTarget { postMessage() {} close() {} }
  for (const [key, value] of Object.entries({document, localStorage, location, history, window, BroadcastChannel})) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable:true});
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else delete globalThis[key];
    });
  }
  function navigate(hash) {
    location.hash = hash;
    listeners.dispatchEvent(new Event('hashchange'));
  }
  return {byId, body, navigate, ...office.mount(api)};
}

for (const plan of [null,'0','1']) {
  test('员工管理 • WorkBuddy 旧计划值 ' + (plan ?? '缺失') + ' 不影响已接入卡片和档案', t => {
    const {byId,update} = mountStaff(t, plan);
    const data = {
      phase:'paired', authorized:true, online:true, ready:true, labels:{done:'已完成'},
      jobs:[{id:'12345678', target:'workbuddy', status:'done', ackAt:'2026-01-01T00:01:00Z'}]
    };
    const members = byId('staffList').children.filter(n => n.dataset.member === 'buddy');
    assert.equal(members.length, 1);
    const card = members[0];
    assert.match(card.textContent, /WorkBuddy/);
    assert.ok(byId('candidates').children.length > 0);
    assert.doesNotMatch(byId('candidates').textContent, /WorkBuddy/i);
    assert.ok(![...byId('candidates').descendants()].some(n => n.dataset.member === 'buddy'));
    for (const [workbuddy,expected] of [['test','测试中'], ['paused','已暂停'], ['ready','可接单'], ['setup','待授权']]) {
      update({...data,workbuddy});
      assert.equal(byId('staff').hidden, false);
      if (!byId('profile').open) card.onclick();
      assert.ok(byId('profile').open);
      assert.equal(byId('personTitle').textContent, 'WorkBuddy');
      for (const node of [card, byId('profileBody')]) {
        assert.doesNotMatch(node.textContent, /未接入|已列计划/);
        assert.ok(node.textContent.includes(expected), workbuddy + ' 状态应为 ' + expected);
        assert.equal(node.textContent.includes('已接入'), workbuddy !== 'setup', workbuddy + ' 接入提示');
      }
      for (const id of ['state-buddy','profileFlag','flag-buddy']) {
        assert.equal(byId(id).textContent.replace(/^已接入\s*·\s*/, ''), expected, id);
      }
      assert.match(byId('recentFlag').textContent, /WorkBuddy.*已完成.*已读/);
      assert.doesNotMatch(byId('profileAction').textContent, /加入接入计划|移出接入计划/);
    }
    // 修改其他成员的接入计划会重绘候选名单，不能把 WorkBuddy 的实时状态改回旧计划。
    byId('dismiss').onclick();
    const candidate = byId('candidates').children[0];
    candidate.onclick();
    byId('profileAction').onclick();
    assert.match(candidate.textContent, /已列计划/);
    byId('dismiss').onclick();
    assert.match(card.textContent, /待授权/);
    assert.doesNotMatch(card.textContent, /未接入|已列计划/);
    card.onclick();
    assert.match(byId('profileFlag').textContent, /待授权/);
  });
}

const guideURL = 'https://office.example.test/#rules';
const draft = '仅供测试的未发送草稿';
const jobId = '45a277fa-8cd8-47ba-9400-8bbde13a8508';
const paired = {
  phase:'paired', authorized:true, online:true, ready:true, hasDraft:true, labels:{done:'已完成'},
  jobs:[{id:jobId, target:'workbuddy', status:'done', ackAt:'2026-01-01T00:01:00Z'}]
};
const guest = {phase:'occupied', authorized:false, online:true, jobs:[]};

function guidePage(t, hash, clipboard) {
  const api = {create:t.mock.fn(), open:t.mock.fn()};
  const page = mountStaff(t, null, {hash, clipboard, api});
  const {byId} = page;
  assert.equal(byId('museGuide').tag, 'details');
  byId('text').value = draft;
  byId('jobId').textContent = jobId;
  byId('requestText').textContent = '不应外带的任务原文';
  byId('answerText').textContent = '不应外带的答复';
  const unchanged = () => {
    assert.equal(api.create.mock.callCount(), 0, '查看规则不发起新任务');
    assert.equal(api.open.mock.callCount(), 0, '查看规则不切换到其他任务');
    assert.equal(byId('text').value, draft);
  };
  return {...page, unchanged};
}

test('Muse 常驻规则 • 办公室按钮进入任务中心并展开，不切换任务或清除草稿', t => {
  const {byId, body, update, unchanged} = guidePage(t, '#staff');
  update(paired);
  assert.equal(byId('openGuide').hidden, false);
  assert.equal(byId('museGuide').open, false);
  byId('openGuide').onclick();
  assert.equal(body.dataset.page, 'tasks');
  assert.equal(byId('taskPanel').hidden, false);
  assert.equal(byId('museGuide').open, true);
  update(paired);
  assert.equal(byId('museGuide').open, true, '轮询不关闭正在阅读的规则');
  unchanged();
});

test('Muse 常驻规则 • #rules 直达，撤销授权合上详情、隐藏入口并阻止复制', async t => {
  const clipboard = {writeText:t.mock.fn(async () => {})};
  const {byId, body, update, unchanged} = guidePage(t, '#rules', clipboard);
  update({phase:'loading',authorized:false,jobs:[]});
  assert.equal(byId('openGuide').hidden, true);
  assert.equal(byId('museGuide').hidden, true);
  update(paired);
  assert.equal(body.dataset.page, 'tasks');
  assert.equal(byId('taskPanel').hidden, false);
  assert.equal(byId('museGuide').hidden, false);
  assert.equal(byId('museGuide').open, true);
  update(guest);
  assert.equal(byId('openGuide').hidden, true);
  assert.equal(byId('museGuide').hidden, true);
  byId('openGuide').onclick();
  assert.equal(byId('museGuide').open, false);
  await byId('copyGuide').onclick();
  assert.equal(clipboard.writeText.mock.callCount(), 0);
  unchanged();
});

test('Muse 常驻规则 • 原浏览器内跳转规则、任务与成员时保留草稿', t => {
  const {byId, body, update, navigate, unchanged} = guidePage(t, '#staff');
  update(paired);
  navigate('#rules');
  assert.equal(body.dataset.page, 'tasks');
  assert.equal(byId('museGuide').open, true);
  navigate('#tasks');
  assert.equal(byId('museGuide').open, false);
  navigate('#rules');
  navigate('#staff');
  assert.equal(body.dataset.page, 'staff');
  assert.equal(byId('museGuide').open, false);
  unchanged();
});

test('Muse 常驻规则 • 已配对时仅复制规则正文与固定入口，不复制草稿、任务和答复', async t => {
  const copied = [];
  const {byId, update, unchanged} = guidePage(t, '#rules', {async writeText(text) { copied.push(text); }});
  update(paired);
  // 让渲染后的换行与节点 textContent 有区别，不依赖规则文案、标题或段落数量。
  const guide = byId('guideText');
  guide.textContent = '第一项第二项';
  guide.renderedText = '第一项\n第二项';
  await byId('copyGuide').onclick();
  assert.equal(copied.length, 1);
  const [text] = copied;
  assert.ok(text.includes(guide.innerText));
  assert.ok(text.includes(guideURL));
  for (const secret of [draft,jobId.slice(0,8),byId('requestText').textContent,byId('answerText').textContent])
    assert.ok(!text.includes(secret), '复制内容泄露任务信息');
  unchanged();
});

test('Muse 常驻规则 • 剪贴板拒绝访问时提示手动复制，保留可读正文', async t => {
  const clipboard = {writeText:t.mock.fn(async () => { throw new Error('模拟剪贴板拒绝访问'); })};
  const {byId, update, unchanged} = guidePage(t, '#rules', clipboard);
  update(paired);
  const guide = byId('guideText');
  guide.textContent = '可手动复制的规则';
  await byId('copyGuide').onclick();
  assert.equal(clipboard.writeText.mock.callCount(), 1);
  assert.match(byId('guideFeedback').textContent, /手动|选择|选中|长按/);
  assert.equal(byId('museGuide').open, true);
  assert.equal(guide.innerText, '可手动复制的规则');
  unchanged();
});

test('Muse 常驻规则 • 等待剪贴板期间授权失效，迟到反馈不会重新显示', async t => {
  const pending = Promise.withResolvers();
  const {byId, update} = guidePage(t, '#rules', {writeText:() => pending.promise});
  update(paired);
  byId('guideText').textContent = '静态规则';
  const action = byId('copyGuide').onclick();
  update(guest);
  pending.resolve();
  await action;
  assert.equal(byId('museGuide').open, false);
  assert.equal(byId('guideFeedback').textContent, '');
});

// 两个员工刻意使用不同状态，防止误用同一员工的队列或从空 jobs 推断空闲。
const snapshots = [
  {muse:'paired', codex:'idle', workbuddy:'offline'},
  {muse:'dispatching', codex:'queued', workbuddy:'running'},
  {muse:'dispatching', codex:'running', workbuddy:'queued'},
  {muse:'paired', codex:'paused', workbuddy:'idle'},
  {muse:'unpaired', codex:'offline', workbuddy:'paused'}
];
const publicLabels = {
  paired:'已配对', dispatching:'已派单', unpaired:'未配对',
  idle:'空闲', queued:'排队中', running:'执行中', paused:'已暂停', offline:'离线'
};

function checkMember(byId, id, expected) {
  const displays = [
    byId('state-' + id), byId('flag-' + id),
    byId('tag-' + id).querySelector('span'), byId('profileFlag')
  ];
  for (const node of displays) {
    assert.doesNotMatch(node.textContent, /仅本人可见/);
    assert.equal(node.textContent.replace(/^已接入\s*·\s*/, ''), expected, id + ' ' + (node.id || '工位标签'));
  }
  if (!byId('visitorRoster').hidden) {
    const title = {muse:'Muse 队长', codex:'Codex', buddy:'WorkBuddy'}[id];
    assert.equal(byId('visitor-' + id).textContent, title + ' · ' + expected);
  }
}

for (const [id,field] of [['muse','muse'],['codex','codex'],['buddy','workbuddy']]) {
  test('公开状态 • ' + field + ' 的员工卡、名单、工位和打开的档案同步更新，断网后恢复', t => {
    const {byId,update} = mountStaff(t, null);
    const card = byId('staffList').children.find(n => n.dataset.member === id);
    update({...guest, presence:snapshots[0]});
    card.onclick();
    for (const presence of snapshots) {
      update({...guest, presence});
      assert.equal(byId('visitorRoster').hidden, false);
      assert.ok(byId('profile').open);
      checkMember(byId, id, publicLabels[presence[field]]);
      assert.doesNotMatch(byId('profileBody').textContent, /仅本人可见|手动记录会员用量|已用百分比/);
    }
    const presence = snapshots[1];
    update({...guest, presence, offline:true});
    assert.equal(byId('visitorRoster').hidden, false);
    checkMember(byId, id, '待同步');
    update({...guest, presence, offline:false});
    checkMember(byId, id, publicLabels[presence[field]]);
  });
}

test('公开状态 • 缺少状态或收到其他岗位的值时不展示陈旧状态或原始数据', t => {
  const {byId,update} = mountStaff(t, null);
  update({...guest, presence:snapshots[1]});
  update(guest);
  assert.equal(byId('visitorRoster').hidden, true);
  update({...guest, presence:{muse:'running', codex:'paired', workbuddy:jobId}});
  assert.equal(byId('visitorRoster').hidden, false);
  for (const id of ['muse','codex','buddy']) {
    byId('staffList').children.find(n => n.dataset.member === id).onclick();
    checkMember(byId, id, '待同步');
    byId('dismiss').onclick();
  }
});

test('公开状态 • 从原配对切为访客后不展示任务记录、手动额度或派单入口', t => {
  const {byId,update} = mountStaff(t, null);
  const presence = {muse:'paired', codex:'idle', workbuddy:'idle'};
  const card = id => byId('staffList').children.find(n => n.dataset.member === id);
  update({...paired, workbuddy:'ready', presence});
  assert.equal(byId('visitorRoster').hidden, true);
  for (const id of ['buddy','codex']) {
    card(id).onclick();
    checkMember(byId, id, '可接单');
    if (id === 'buddy') byId('dismiss').onclick();
  }
  assert.ok(byId('stream').textContent.includes(jobId.slice(0,8)));
  const profile = byId('profileBody');
  const input = profile.querySelector('input');
  input.valueAsNumber = 37.625;
  profile.querySelector('form').onsubmit({preventDefault(){}});
  assert.match(profile.textContent, /37\.625%/);

  update({...guest, presence});
  assert.equal(byId('visitorRoster').hidden, false);
  assert.equal(byId('profile').open, false);
  assert.equal(byId('openGuide').hidden, true);
  assert.equal(byId('activityDot').hidden, true);
  assert.ok(![...byId('stream').descendants()].some(n => n.className === 'event'));
  for (const id of ['codex','buddy','muse']) {
    card(id).onclick();
    checkMember(byId, id, id === 'muse' ? '已配对' : '空闲');
    assert.ok(![...profile.descendants()].some(n => n.className === 'quota'));
    for (const node of [profile, byId('stream'), byId('staffList'), byId('profileAction')]) {
      assert.ok(!node.textContent.includes(jobId.slice(0,8)));
      assert.doesNotMatch(node.textContent, /37\.625|手动记录会员用量|已用百分比|已完成 · 已读|仅本人可见/);
    }
    byId('dismiss').onclick();
  }
});
