// 独立仓库基准，不读取业务项目。文件只独占创建，不重置既有目录。
import fs from 'node:fs';
import {join,dirname} from 'node:path';
export function seedWarehouse(folder,{count=12000,width=1024,allRules=false}={}){
 fs.mkdirSync(folder);
 const file=(name,body)=>{
   const dest=join(folder,name);
   fs.mkdirSync(dirname(dest),{recursive:true});
   fs.writeFileSync(dest,body,{flag:'wx',encoding:'utf8'});
 };
 for(let i=0;i<count;i++){
   const n=String(i).padStart(5,'0');
   const s='// 模拟货品规则 '+n+'\nexport function reorder'+n+'(quantity){return quantity < '+(i%90+1)+';}\n// ';
   file('catalog/section-'+String(Math.floor(i/200)).padStart(3,'0')+'/rule-'+n+'.mjs',s+'x'.repeat(Math.max(0,width-Buffer.byteLength(s)-1))+'\n');
 }
 file('README.md','# 模拟仓库\ninventory/stock.mjs 调采购、销售进行结存，reports/summary.mjs 出报表，结存减预留和冻结等于可用。\n不得改写原始测试或货品规则。仅用 node:test。\n');
 file('purchasing/receive.mjs','export function receive(opening, inbound) { return opening + inbound; }\n');
 file('sales/outbound.mjs','export function ship(balance, outbound) { return balance + outbound; }\n');
 file('inventory/stock.mjs',"import { receive } from '../purchasing/receive.mjs';\nimport { ship } from '../sales/outbound.mjs';\nexport function closing(row) { return ship(receive(row.opening, row.inbound), row.outbound); }\nexport function available(row) { return closing(row) - row.reserved; }\n");
 file('reports/summary.mjs',"import { closing, available } from '../inventory/stock.mjs';\nexport function summarize(rows) {\n  return rows.reduce((s, row) => ({closing: s.closing + closing(row), available: s.available + available(row)}), {closing: 0, available: 0});\n}\n");
 file('fixtures/rolls.mjs','export const cotton = {opening: 216, inbound: 38, outbound: 57, reserved: 12, frozen: 5};\nexport const linen = {opening: 128, inbound: 19, outbound: 42, reserved: 4, frozen: 1};\nexport const rows = [cotton, linen];\n');
 const prefix="import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
 file('tests/sales.test.mjs',prefix+"import { ship } from '../sales/outbound.mjs';\ntest('出库扣减', () => assert.equal(ship(254, 57), 197));\ntest('零出库', () => assert.equal(ship(22, 0), 22));\n");
 file('tests/stock.test.mjs',prefix+"import { closing, available } from '../inventory/stock.mjs';\nimport { cotton, linen } from '../fixtures/rolls.mjs';\ntest('棉布期末',()=>assert.equal(closing(cotton),197));\ntest('麻布期末',()=>assert.equal(closing(linen),105));\ntest('棉布可用',()=>assert.equal(available(cotton),180));\ntest('麻布可用',()=>assert.equal(available(linen),100));\n");
 file('tests/summary.test.mjs',prefix+"import { summarize } from '../reports/summary.mjs';\nimport { rows } from '../fixtures/rolls.mjs';\ntest('合计账面和可用',()=>assert.deepEqual(summarize(rows),{closing:302,available:280}));\ntest('空报表',()=>assert.deepEqual(summarize([]),{closing:0,available:0}));\n");
 if(count>=12000)for(let i=0;i<60;i++){
   const n=i*200+199,k=String(n).padStart(5,'0'),section=String(i).padStart(3,'0');
   if(allRules){
     let source=prefix;
     const checks=[];
     for(let j=i*200;j<=n;j++){
       const id=String(j).padStart(5,'0'),limit=j%90+1;
       source+="import { reorder"+id+" } from '../catalog/section-"+section+"/rule-"+id+".mjs';\n";
       checks.push("  assert.equal(reorder"+id+"("+(limit-1)+"),true);assert.equal(reorder"+id+"("+limit+"),false);");
     }
     file('tests/rule-'+section+'.test.mjs',source+"test('货品分组 "+section+" 全部边界',()=>{\n"+checks.join('\n')+"\n});\n");
     continue;
   }
   file('tests/rule-'+section+'.test.mjs',prefix+"import { reorder"+k+" } from '../catalog/section-"+section+"/rule-"+k+".mjs';\ntest('货品 "+k+" 阈值',()=>assert.equal(reorder"+k+"("+(n%90)+"),true));\n");
 }
}
export const objective='修复模拟仓库的销售出库和库存可用量，自动分成两个有依赖的阶段，每步改一个对应实现。销售发货要扣减，库存可用量等于期末减预留再减冻结。棉布和麻布期末 197 和 105，合计 302，可用 180 和 100，合计 280。保持原有接口，原测试足够，不要改测试或商品规则，运行所有已识别测试。';
