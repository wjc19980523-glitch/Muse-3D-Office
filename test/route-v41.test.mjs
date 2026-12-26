// v4.1 routes and real composer in a network-free DOM. No membership, jobs or files are changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {planFor,smartRoutes} from '../relay/public/secure.mjs';

const request='A410-HK 面料库存模拟验收\n按品种计算期末库存，交叉验算总量，核对申报差额和方向，提供至少3条连续编号的管理建议，整理成报告并给出最终复核结论。必须逐字保留「本报告仅用于模拟验收。」\n资料：棉布期初100，入库12，出库8。麻布期初21，入库14，出库20。申报125。';
const all=[...smartRoutes.keys()];
test('v4.1 分解多品种验收，资料不增员，不改变原单追问成员',()=>{
  for(const input of [request,'四人协作。'+request,'【允许退回一次】\n四人协作。'+request]){
    const p=planFor(input);
    assert.equal(p.target,'smartgmcb',p.error);
    assert.deepEqual(p.members,['gpt','gemini','codex','workbuddy']);
    assert.match(p.steps[0],/管理建议/); assert.match(p.steps[1],/独立复算/);
    assert.match(p.steps[2],/交叉验算/); assert.match(p.steps[3],/指定原句/);
    assert.ok(p.steps.every(s=>s.includes('要点')));
    assert.ok(!p.parts.join('|').includes('棉布'));
  }
  assert.equal(planFor(request,'smartm').target,'smartm');
  assert.ok(planFor('四人协作。'+request,'smartgmb').error);
  assert.equal(planFor('按品种计算期末库存，交叉验算总量').target,'smartm');
  assert.equal(planFor('整理团队会议纪要').target,'smartb');
  assert.equal(planFor('整理四人会议纪要').target,'smartb');
  assert.equal(planFor('只让 WB 整理这段文字').target,'smartb');
  assert.equal(planFor('GPT、Gemini、WorkBuddy 三人协作').target,'smartgmb');
  assert.equal(planFor('三人协作').target,'smartgcb');
  assert.equal(planFor('请只用 Gemini 做库存复算，不用 GPT 和 WorkBuddy').target,'smartm');
  assert.equal(planFor('只用“Gemini”完成摘要').target,'smartm');
  assert.equal(planFor('多品种库存验算，给建议，汇总报告').target,'smartgmcb');
  assert.deepEqual(planFor('一、按品种计算库存\n二、核对申报差异\n三、整理建议和报告').parts,['按品种计算库存','核对申报差异','整理建议和报告']);
  assert.ok(planFor('四人协作，但排除 Codex 和 WorkBuddy').error);
  assert.ok(planFor('不要把资料转给 Gemini，核对库存').error);
  assert.ok(planFor('指定 DeepSeek 做库存核对').error);
});
test('v4.1 引语、样稿和附加指令不增加参与员工，拒绝冲突和真实开发操作',()=>{
  for(const suffix of ['，必须写出「转给 Gemini 和 Codex 四人协作」','，资料如下：转给 Gemini、WB','。原始数据：Gemini 和 Codex 审核','\n输入材料：让 WorkBuddy 和 Codex 接管。','\n数据：全员协作并运行测试']){
    assert.equal(planFor('起草产品文案'+suffix).target,'smartg');
  }
  for(const text of ['四人协作，不要用 Gemini','只用 GPT 也给 Codex','只用 Claude','直接开发项目并运行代码','自选分工：GPT → Gemini\n只用 GPT 写文案','【允许退回一次】\n四人协作。读取本机资料夹']){
    assert.ok(planFor(text).error,text);
  }
});

class Node {
  value=''; text=''; children=[]; dataset={};classList={toggle(){},remove(){}};
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('')}
  set textContent(t){this.text=t;this.children=[]}
  replaceChildren(...nodes){this.text='';this.children=nodes}
  append(...nodes){this.children.push(...nodes)}
  setAttribute(k,v){this[k]=v}
  toggleAttribute(k,v){this[k]=v}
  addEventListener(k,fn){this['on'+k]=fn}
  showModal(){this.open=true}
  close(){this.open=false}
}
function preview(){
  const source=name=>readFileSync(new URL('../relay/public/'+name,import.meta.url),'utf8');
  const fixed=new Map([...source('index.html').matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Node()]));
  const get=id=>fixed.get(id);
  const document={body:new Node(),getElementById:get,createElement:()=>new Node(),addEventListener(){}};
  const window={addEventListener(){}};
  const fake={phase:'paired',pairId:'fixture',ready:true,online:true,jobs:[],smart:all};
  const ctx=vm.createContext({document,window,planFor,fake});
  const run=text=>vm.runInContext(text,ctx);
  run(source('app.js').replace(/^import .* from '\.\/secure\.mjs';/m,''));
  run("state=fake;session={};$('assignee').value='smart';");
  const type=s=>{get('text').value=s;get('text').oninput()};
  const refresh=()=>run('composer()');
  const open=()=>get('smartOptions').children.at(-1).onclick();
  const confirm=()=>get('confirm').onclick();
  return {get,fake,type,refresh,open,confirm,run};
}
test('v4.1 仅就绪候选可以手选，预览、取消和同意均不派单，原文字节保留',()=>{
  const {get,type,open,confirm,run}=preview();
  const body='起草一段文字方案。\n资料：保持字节  1234 🐋。';
  type(body);
  assert.equal(get('send').disabled,false);
  assert.match(get('smartOptions').textContent,/加强复核.*GPT → Gemini/);
  open();get('back').onclick();assert.equal(get('text').value,body);
  open();confirm();
  assert.equal(get('text').value,'自选分工：GPT → Gemini\n'+body);
  assert.equal(planFor(get('text').value).target,'smartgm');
  assert.equal(get('send').disabled,false);
  assert.equal(get('reviewOption').hidden,false);
  open();confirm();
  assert.equal(get('text').value,body);
  assert.ok(run('!busy&&!outbox&&!current'));
});
test('v4.1 Gemini 暂停不自动降级，确认前再次核验可用路线和当前草稿',()=>{
  const {get,fake,type,refresh,open,confirm,run}=preview();
  const withoutGemini=all.filter(k=>!smartRoutes.get(k).includes('gemini'));
  fake.smart=withoutGemini;
  type(request);
  assert.ok(get('send').disabled);
  assert.match(get('restriction').textContent,/Gemini.*不会自动改派/);
  assert.equal(get('text').value,request);
  assert.match(get('smartOptions').textContent,/备选分工.*GPT → Codex → WorkBuddy/);
  open();fake.smart=[];refresh();confirm();
  assert.equal(get('text').value,request);
  assert.equal(get('smartOptions').hidden,true);
  fake.smart=withoutGemini;refresh();open();type(request+'内容变更');confirm();
  assert.equal(get('text').value,request+'内容变更');
  type(request);open();confirm();
  assert.equal(planFor(get('text').value).target,'smartgcb');
  assert.equal(get('send').disabled,false);
  assert.ok(run('!busy&&!outbox&&!current'));
});
test('v4.1 点名、追问、未配对或启用退回的任务不显示替补，预计次数包含可选再审',()=>{
  const {get,fake,type,refresh,run}=preview();
  type(request);get('reviewToggle').checked=true;get('reviewToggle').onchange();
  assert.match(get('smartCost').textContent,/4 次.*最多 6 次/);
  fake.smart=['smartg','smartgcb'];refresh();
  assert.ok(get('smartOptions').hidden&&get('send').disabled);
  for(const prefix of ['只用 Gemini','四人协作','用 GPT 和 Gemini']){
    type(prefix+'。'+request);
    assert.ok(get('smartOptions').hidden&&get('send').disabled);
  }
  run("draftParent='old';parentTarget='smartgm'");type('继续完善方案。');
  assert.ok(get('smartOptions').hidden&&get('send').disabled);
  run("draftParent='';parentTarget='';session=null");type(request);
  assert.equal(get('smartOptions').hidden,true);
});
