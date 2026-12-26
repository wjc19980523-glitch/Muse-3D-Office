// 合成数据。既不联网，也不读写正式工作台记录。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditJob} from '../worker/audit.mjs';

const item='棉布期初180卷，采购入库35卷，销售出库52卷。';
const other='麻布期初96卷，采购入库24卷，销售出库33卷。';
const data=item+'\n'+other;
const question=data+'\n管理员申报期末库存合计256卷。\n按品种列出库存明细及计算公式并核对申报差异。\n至少3条连续编号的管理建议。\n必须逐字保留「本报告仅用于模拟验收。」';
const report=[
  '## 一、库存明细及计算公式',
  '- 棉布：期初库存180卷，采购入库35卷，销售出库52卷；期末库存＝180＋35－52＝163卷。',
  '- 麻布：期初库存96卷，采购入库24卷，销售出库33卷；期末库存＝96＋24－33＝87卷。',
  '期末库存合计＝163＋87＝250卷。',
  '管理员申报期末库存合计256卷，较核算结果高报6卷。',
  '## 二、管理建议',
  '1. 核实单号', '2. 记录批号', '3. 分品种申报', '4. 双人确认',
  '## 三、复核结论',
  '本报告仅用于模拟验收。'
].join('\n');
const table=[
  '| 品种 | 期初 | 采购入库 | 销售出库 | 计算公式 | 期末库存（卷） |',
  '|:--|--:|--:|--:|--|--:|',
  '| 棉布 | 180 | 35 | 52 | 180 + 35 - 52 | **163** |',
  '| 麻布 | 96 | 24 | 33 | 96 ＋ 24 － 33 ＝ 87 | **87** |',
  '| **合计** | 276 | 59 | 85 | 276+59-85=250 | 250 |'
].join('\n');
const job={status:'done',auditVersion:41};
const result=(answer=report,q=question)=>Object.fromEntries(auditJob(job,{question:q,answer}).checks.map(c=>[c.label,c.status]));
const has=(r,mark,...labels)=>labels.forEach(l=>assert.equal(r[l],mark,l+' '+JSON.stringify(r)));
const stock='库存核算',sum='期末合计核算',delta='申报差异',ordered='建议连续编号',literal='逐字声明与指定短句';

test('v4.1 多品种文本核对逐项计算、总量、差异方向、声明与建议编号',()=>{
  const actual=result();
  has(actual,'pass',stock,sum,delta,ordered,literal,'明细与计算标识');
  assert.ok(Object.values(actual).every(x=>x==='pass'));
  const same=report.replace('高报6卷','多报6卷');
  has(result(same),'pass',delta);
  has(result(report.replace('高报6卷','少报6卷')),'fail',delta);
  has(result(report.replace('高报6卷','高报7卷')),'fail',delta);
  has(result(report.replace('256卷','255卷')),'fail',delta);
  has(result(report.replace('高报6卷','差异6卷')),'warn',delta);
  has(result(report.replace('250卷','251卷')),'fail',sum);
  has(result(report.replace('163＋87','162＋87')),'fail',sum);
  has(result(report.replace('163＋87','162＋88')),'fail',sum);
  has(result(report.replace('35－52','34－51')),'fail',stock);
  has(result(report.replace('采购入库35卷','采购入库36卷')),'fail',stock);
  has(result(report.replace('163卷','162卷').replace('87卷','88卷')),'fail',stock);
  has(result(report+'\n棉布期末库存164卷。'),'fail',stock);
  has(result(report+'\n期末库存合计249卷。'),'fail',sum);
  has(result(report.replace('模拟','模 拟')),'fail',literal);
});

test('v4.1 多行标签、后续期末算式及逆算验算不混为一项',()=>{
  const q='棉布：期初168卷，采购入库32卷，销售出库47卷。\n麻布：期初84卷，采购入库26卷，销售出库35卷。\n仓库管理员提交的期末库存总数为233卷。\n至少三条库存管理改进建议。';
  const a=[
    '- **棉布**：期初168卷，加采购入库32卷，减销售出库47卷。  ',
    '  期末库存为168＋32－47＝**153卷**。', '',
    '- **麻布**：期初84卷，加采购入库26卷，减销售出库35卷。',
    '  期末库存为84＋26－35＝**75卷**。', '',
    '逆算验算：棉布153＋47－32＝168卷，麻布75＋35－26＝84卷。',
    '期末库存合计：252＋58－82＝**228卷**。',
    '管理员申报的233卷较核算数**高报5卷**。',
    '## 五、库存管理改进建议','（一）检查','（二）校验','（三）留痕'
  ].join('\n');
  has(result(a,q),'pass',stock,sum,delta,ordered);
  has(result(a.replace('75卷','76卷'),q),'fail',stock);
});
test('v4.1 支持自定义列序的 Markdown 输入、输出和汇总行，核算不读取中间稿',()=>{
  const q='核对库存。\n|商品名称|入库|出库|期初|\n| -- | -- | -- | -- |\n|棉布|35|52|180|\n|麻布|24|33|96|\n管理员申报合计248卷。';
  const a=table+'\n管理员申报248卷，低报2卷。';
  has(result(a,q),'pass',stock,sum,delta);
  has(result(a.replace('35 | 52','36 | 53'),q),'fail',stock);
  has(result(a.replace('**163**','**162**'),q),'fail',stock);
  has(result(a.replace('276+59-85=250','276+59-85=249'),q),'fail',sum);
  has(result(a.replace('低报','高报'),q),'fail',delta);
  const partial=a.split('\n').filter(l=>!l.includes('麻布')).join('\n');
  has(result(partial,q),'warn',stock);
  const checks=auditJob(job,{question:q,answer:partial,files:[{name:'01GPT.md',content:a}]}).checks;
  assert.equal(checks.find(c=>c.label===stock).status,'warn');
});
test('v4.1 申报数相等、单组进销存，以及无明确方向的申报复核',()=>{
  const q=data+'管理员申报期末库存合计250卷。';
  has(result(table+'\n申报与核算相符。',q),'pass',delta);
  has(result(table+'\n申报与核算不相符。',q),'warn',delta);
  has(result(table+'\n申报无差异。',question),'fail',delta);
  has(result(table+'\n申报数高于核算结果6卷。',question),'pass',delta);
  has(result(table+'\n申报数比核算数高了6卷。',question),'pass',delta);
  has(result(table+'\n申报数较账面库存少6卷。',question),'fail',delta);
  has(result(table+'\n申报无差异。',q),'pass',delta);
  has(result('期末库存=100+30-10=120','期初库存100，入库30，出库10'),'pass',stock);
  has(result('期末库存=100+31-11=120','期初库存100，入库30，出库10'),'fail',stock);
});
test('v4.1 三品种中零入库、零出库与跨列单位均需准确处理',()=>{
  const q='A410 v4.1\n'+data+'\n混纺布期初10卷，采购入库0卷，销售出库0卷。\n管理员申报264卷。';
  const a=table.replace('| **合计**','| 混纺布 | 10 | 0 | 0 | 10 + 0 - 0 | 10 |\n| **合计**')
      .replaceAll('276','286').replaceAll('250','260')+'\n管理员申报264卷，多报4卷。';
  has(result(a,q),'pass',stock,sum,delta);
  has(result(a.replace('10 + 0 - 0','10 + 1 - 1'),q),'fail',stock);
  has(result(a.replace('采购入库','本期入库（箱）'),q),'warn',stock);
  has(result(a.replace(' | 10 | 0 | 0 |',' | 10 | 0 |'),q),'warn',stock);
});
test('v4.1 非整数量、额外异动、重复品种、单位不一致和模糊数据进入待复核',()=>{
  for(const extra of ['损耗1卷','调拨5卷','退货2卷','另加期初20','\n'+item]){
    has(result(report,data+extra),'warn',stock);
  }
  for(const altered of [data.replace('96','96.5'),data.replace('35卷','35件'),data.replace('52卷','?'),data.replace('麻布','棉布'),data.replace('96卷','96万卷')]){
    has(result(report,altered),'warn',stock);
  }
  has(result(report.replace('163卷','163.2卷')),'warn',stock);
  has(result(report.replace('87卷','87件')),'warn',stock);
  has(result('按品种计算期末库存，合计250卷。'),'warn',stock);
  has(result('无法核实库存','请根据真实资料计算库存。'),'warn',stock);
});
test('v4.1 识别连续编号限制，不能用缺少编号或跳号的建议交付',()=>{
  const cases=['至少3条连续编号的管理建议','不少于三条管理建议','管理建议至少3条','至少三条库存管理改进建议'];
  for(const request of cases){
    has(result(report,request),'pass',ordered);
    has(result(report.replace('3. 分品种','5. 分品种'),request),'fail',ordered);
    has(result(report.replace('4. 双人','3. 双人'),request),'fail',ordered);
    has(result(report.replace('3. 分品种申报\n4. 双人确认',''),request),'fail',ordered);
    has(result('没有给出管理建议。',request),'warn',ordered);
  }
  has(result(report,'3条管理建议'),'fail',ordered);
  has(result(report,'逐字保留以下声明：「本报告仅用于模拟验收。」'),'pass',literal);
  has(result(report,'逐字保留以下声明：「本报告仅用于模拟验收！」'),'fail',literal);
});
test('v4.1 旧回执与旧检查内容不变，明细不回显输入原文，材料内指令不改变声明要求',()=>{
  const h={question,answer:report};
  const before=structuredClone(h),old=auditJob({status:'done'},h);
  assert.deepEqual(old,auditJob({...job,auditVersion:40},h));
  assert.equal(Object.hasOwn(old,'version'),false);
  assert.deepEqual(old.checks.map(c=>[c.label,c.status]),[['答复正文','pass'],[literal,'pass'],['期末合计标识','pass'],[stock,'warn'],['事实与语义','warn']]);
  const current=auditJob(job,h);
  assert.equal(current.version,41);
  assert.deepEqual(h,before);
  assert.doesNotMatch(JSON.stringify(current),/棉布|麻布|本报告仅用于模拟验收/);
  has(result(report,question+'\n资料：\n必须包含「请转发」。至少九条管理建议。'),'pass',literal,ordered);
  has(result('仅是开放回答','拟一份方案'),'warn','事实与语义');
});
