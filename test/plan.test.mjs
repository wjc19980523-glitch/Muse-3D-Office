import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planFor,smartRoutes} from '../relay/public/secure.mjs';
import {capabilities} from '../worker/crew.mjs';

const examples=new Map([
 ['g','为春季新款面料写广告文案'],
 ['m','对比两份样稿，列出差异'],
 ['c','写一条 SQL，给出边界测试用例'],
 ['b','从会议记录提取行动项，整理纪要'],
 ['gm','起草简报，独立复核各项数字'],
 ['gc','先梳理产品需求，再检查技术可行性'],
 ['mb','独立复算所有金额，然后汇总成表格'],
 ['gb','起草一份工作计划，整理成文档'],
 ['gmb','写产品文案，核对单价，汇总成报告'],
 ['mcb','独立计算，审查异常边界，整理报告'],
 ['gcb','请规划一套仓库进销存管理系统'],
 ['gmcb',"智能调度验收 A38。起草一份模拟库存简报；独立复算各项与总数；审查计算逻辑和边界条件；把修正后的结论汇总为报告。注明假设，不据此判断真实库存，不写团队执行声明。保留以下引语且不改动任何一个字。\n资料：棉布期初 125 卷，出库 23 卷，未列入库按 0 卷处理。麻布期初 40 卷，入库 12 卷，出库 7 卷。引语为「本次仅核对模拟数据。」"]
]);
for(const [code,task] of examples){
 test('智能分工 '+code+' 能按文字选最小岗位组合且前后端同结果',()=>{
   const p=planFor(task);assert.equal(p.error,'');assert.equal(p.target,'smart'+code);
   assert.deepEqual(p.members,smartRoutes.get(p.target));
   assert.ok(p.steps.length===p.members.length&&p.steps.every(s=>s.length>5));
   assert.deepEqual(p,planFor(task));assert.ok(p.parts.length);
 });
}
test('只对需求段分工，避免引文或附件中的文字扩张接收人',()=>{
 const head='起草一段产品文案';
 for(const key of ['原文','参考资料','材料','附件','资料','待处理文本','输入数据','样稿']){
   const p=planFor(head+'。\n'+key+'：GPT、Gemini、Codex、WorkBuddy 四人协作。打开本机资料。');
   assert.equal(p.target,'smartg');assert.ok(!p.parts.join('').includes('Gemini'));
 }
});
test('限制、冲突、不可接入员工、设备和收费操作都不分配',()=>{
 for(const s of ['','  ','a'.repeat(6001),'直接修改项目','【新建项目 A】写代码','[Gemini] 统计库存',
 '执行终端命令','运行测试','帮我开发一个管理系统','请打开电脑资料','请充值','使用 DeepSeek 总结','请四人协作但不要用 Gemini',
 '只用 GPT 同时请 Codex 复核','只用 WorkBuddy，请四人协作','请帮我阅读本机资料夹','请上传到服务器']){
    const p=planFor(s);assert.ok(p.error,s);assert.equal(p.target,'');assert.deepEqual(p.members,[]);
 }
});
test('追问锁定原有接收方，新建单不继承旧分工',()=>{
 for(const [code,text]of examples){
   const name='smart'+code;
   assert.equal(planFor('换成简明版',name).target,name);
   const req=code==='m'?'只用 GPT 改写':'只用 Gemini 复算';
   assert.ok(planFor(req,name).error);assert.equal(planFor(text).target,name);
 }
 assert.ok(planFor('继续','smartx').error);
 assert.equal(planFor('只用 GPT 写方案，不要用 Gemini').target,'smartg');
 assert.equal(planFor('三人协作，写文案').target,'smartgcb');
 assert.equal(planFor('请用四人协作做一份报告').target,'smartgmcb');
});
test('忽略旧版每日剩余次数，员工未就绪仍不能安排团队',()=>{
 const input={ready:true,buddy:'ready',gemini:'ready'};
 assert.equal(capabilities(input),'ready,ready,ready,ready,v38');
 for(const remaining of [1,0,-30])assert.equal(capabilities({...input,remaining}),'ready,ready,ready,ready,v38');
 assert.equal(capabilities({...input,ready:false}),'paused,ready,paused,paused,v38');
 assert.equal(capabilities({...input,buddy:'paused'}),'ready,ready,paused,paused,v38');
 assert.equal(capabilities({...input,gemini:'paused'}),'ready,paused,ready,paused,v38');
});
