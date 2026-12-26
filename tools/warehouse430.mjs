// 独立、可重复生成的假数据。目录必须不存在，绝不改造任何已登记的项目。
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {seedWarehouse} from './warehouse420.mjs';
export const delta='reconcile/gap.mjs',short='fulfilment/shortage.mjs',deltaTest='tests/gap.test.mjs',shortTest='tests/shortage.test.mjs';
export const base='reports/summary.mjs',later='tests/total.test.mjs';
export const plan={architecture:'两个独立纯函数',acceptance:'分别按输入复算并执行全量测试',steps:[
 {title:'核对申报差值',goal:'按申报减账面计算',targets:[delta],inputs:[deltaTest],after:[]},
 {title:'计算履约缺口',goal:'只计算正缺口',targets:[short],inputs:[shortTest],after:[]}]};
export const demand='登记 FIN-01 P1 | 修正 reconcile/gap.mjs 的 gap(closing,declared)，返回申报减账面的有符号差值 | 账面302，申报296、302、308分别返回-6、0、6。保留现有接口，测试 tests/gap.test.mjs\n登记 ORD-02 P1 | 修正 fulfilment/shortage.mjs 的 shortage(available, ordered)，返回订单超过可用量的部分，下限为0 | 可用180，订单170、180、190分别返回0、0、10。测试 tests/shortage.test.mjs';
export const objective='落实 FIN-01 ORD-02\nA430-HK 在独立模拟仓库中，恰好分为两个互不依赖的步骤。先列申报差值，再列履约缺口。每步只改需求指定的那一个现有实现，各自 inputs 只含对应的现有测试，after 都为空。不要新增或改动测试、文档及其他文件。按已有接口做最小修复，逐步验证，完成全量回归与独立代码审查。';
export const standalone='A430-HK 仅用本独立模拟仓库。修复两个互不依赖的函数。恰好分两步，均无前置，各步只改一个实现，输入为对应的现有测试。\n第一步只改 reconcile/gap.mjs 中 gap(closing, declared)，应返回 declared 减 closing 的有符号差值。账面302，申报296、302、308分别得-6、0、6，阶段测试 tests/gap.test.mjs。\n第二步只改 fulfilment/shortage.mjs 中 shortage(available, ordered)，应返回订单超过可用量的部分，下限为0。可用180，订单170、180、190分别得0、0、10，阶段测试 tests/shortage.test.mjs。\n保留接口，不新增或改动测试、文档和其他文件。运行各步测试、全量回归及独立代码审查。';
export const change=(name,before,after)=>({summary:'修正 '+name,changes:[{name,before,after}],readMore:[]});
export const patch1=change(delta,'closing - declared','declared - closing');
export const patch2=change(short,'Math.max(0, available - ordered)','Math.max(0, ordered - available)');
export const secondGoal='A430-P2 延续现有版本。仅用一个步骤在 reports/summary.mjs 追加导出函数 used(rows)，返回 summarize(rows).closing 减 summarize(rows).available。所有原函数保留不动。仅新增 tests/total.test.mjs，使用 node:test 和 node:assert/strict，使用 fixtures/rolls.mjs 的 cotton、linen 和 rows，3个独立断言测试 used([cotton]) 为17，used([linen])为5，used(rows)为22。不改任何旧测试和其他文件，跑阶段测试和全量回归。';
export const secondPlan={architecture:'库存合计',acceptance:'三组',steps:[{title:'计算占用',goal:secondGoal,targets:[base,later],inputs:['fixtures/rolls.mjs'],after:[]}]};
const head="import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
export const patchNext={summary:'追加占用与测试',readMore:[],changes:[{name:base,before:'{closing: 0, available: 0});\n}',after:'{closing: 0, available: 0});\n}\nexport function used(rows){const s=summarize(rows); return s.closing-s.available;}'},
 {name:later,before:'',after:head+"import {used} from '../reports/summary.mjs';\nimport {cotton,linen,rows} from '../fixtures/rolls.mjs';\ntest('棉',()=>assert.equal(used([cotton]),17));\ntest('麻',()=>assert.equal(used([linen]),5));\ntest('合计',()=>assert.equal(used(rows),22));\n"}]};
export function seed43(folder,small=false){
 seedWarehouse(folder,small?{count:5,width:90}:{allRules:true});
 const file=(key,source)=>{
  const path=join(folder,key);fs.mkdirSync(dirname(path),{recursive:true});fs.writeFileSync(path,source,{flag:'wx'});
 };
 // 仅在本函数新建的空目录内设定上一代两项功能已通过的基准。
 for(const [name,old,value] of [['sales/outbound.mjs','balance + outbound','balance - outbound'],['inventory/stock.mjs',' - row.reserved;',' - row.reserved - row.frozen;']]){
   const path=join(folder,name);
   fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace(old,value));
 }
 file(delta,'export function gap(closing, declared) { return closing - declared; }\n');
 file(short,'export function shortage(available, ordered) { return Math.max(0, available - ordered); }\n');
 file(deltaTest,head+"import { gap } from '../reconcile/gap.mjs';\ntest('低报',()=>assert.equal(gap(302,296),-6));\ntest('相等',()=>assert.equal(gap(302,302),0));\ntest('高报',()=>assert.equal(gap(302,308),6));\n");
 file(shortTest,head+"import { shortage } from '../fulfilment/shortage.mjs';\ntest('足够',()=>assert.equal(shortage(180,170),0));\ntest('刚好',()=>assert.equal(shortage(180,180),0));\ntest('缺货',()=>assert.equal(shortage(180,190),10));\n");
}
export const approved={verdict:'pass',issues:[],summary:'检查了修改内容并通过。'};
export function synthetic(d,kind){
 if(kind==='teamOutline'||kind==='outline')return d.objective.includes('A430-P2')?secondPlan:plan;
 if(kind==='review')return approved;
 if(d.objective.includes('A430-P2'))return patchNext;
 return d.stage===1?patch1:patch2;
}
