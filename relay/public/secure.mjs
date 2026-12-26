// Same Web Crypto implementation in browser and on Windows. No signing or
// encryption secrets are exported by the browser / included in any relay call.
const encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
const ec={name:'ECDH',namedCurve:'P-256'};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const assert=ok=>{if(!ok)throw Error('配对或密文校验失败')};
function encode(bytes){
  let s='';
  for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(s).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
function decode(str){
  assert(typeof str==='string'&&/^[A-Za-z0-9_-]+$/.test(str));
  const bytes=Uint8Array.from(atob(str.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
  assert(encode(bytes)===str);
  return bytes;
}
export async function makeKeys(){
  const {privateKey,publicKey}=await crypto.subtle.generateKey(ec,false,['deriveBits']);
  return {privateKey,publicKey:encode(new Uint8Array(await crypto.subtle.exportKey('raw',publicKey)))};
}
export async function connect(privateKey,workerKey,clientKey,pairId,side='browser'){
  const engine=crypto.subtle;
  assert(uuid.test(pairId)&&['browser','worker'].includes(side)&&workerKey!==clientKey);
  for(const k of [workerKey,clientKey])assert(typeof k==='string'&&k.length===87&&decode(k)[0]===4);
  const peer=await engine.importKey('raw',decode(side==='worker'?clientKey:workerKey),ec,false,[]);
  const shared=await engine.deriveBits({name:'ECDH',public:peer},privateKey,256);
  const secret=await engine.importKey('raw',shared,'HKDF',false,['deriveKey','deriveBits']);
  new Uint8Array(shared).fill(0);
  const session='Shujian-Dispatch-v1|'+pairId+'|'+workerKey+'|'+clientKey;
  const salt=await engine.digest('SHA-256',encoder.encode(session));
  const derive=info=>({name:'HKDF',hash:'SHA-256',salt,info:encoder.encode(info)});
  const check=new DataView(await engine.deriveBits(derive('pairing-confirmation'),secret,64));
  const code=String(Number(check.getBigUint64(0)%100000000n)).padStart(8,'0');
  const keys={};
  for(const type of ['request','result'])keys[type]=await engine.deriveKey(derive(type),secret,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  function params(type,id,iv){
    assert(['request','result'].includes(type)&&uuid.test(id));
    return {name:'AES-GCM',iv,additionalData:encoder.encode(session+'|'+type+'|'+id),tagLength:128};
  }
  const limit=type=>type==='request'?65536:196608;
  async function seal(type,id,obj){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const plain=encoder.encode(JSON.stringify(obj));
    assert(plain.length<=limit(type)*3/4-28);
    const cipher=await engine.encrypt(params(type,id,iv),keys[type],plain);
    const bytes=new Uint8Array(12+cipher.byteLength);bytes.set(iv);bytes.set(new Uint8Array(cipher),12);
    return encode(bytes);
  }
  async function open(type,id,box){
    assert(typeof box==='string'&&box.length>=40&&box.length<=limit(type));
    const bytes=decode(box);
    const plain=await engine.decrypt(params(type,id,bytes.subarray(0,12)),keys[type],bytes.subarray(12));
    const o=JSON.parse(decoder.decode(plain));assert(o&&typeof o==='object'&&!Array.isArray(o));return o;
  }
  return {code,seal,open};
}

// 浏览器与本机独立计算同一份分工。只处理明文输入，不访问登录、网络或磁盘。
// 路线编码仅含岗位；具体需求和交付内容始终走原订单密文。
const roles38={g:'gpt',m:'gemini',c:'codex',b:'workbuddy'};
const codes38=['g','m','c','b','gm','gc','mb','gb','gmb','mcb','gcb','gmcb'];
export const smartRoutes=new Map(codes38.map(k=>['smart'+k,Array.from(k,c=>roles38[c])]));
const specialist38=[
  ['g',/起草|草拟|初稿|拟定|撰写|创作|文案|简报|策划|规划|需求|用户故事|产品|流程|方案|设计|提纲|营销|计划|管理建议|改进建议|优化建议/iu],
  ['m',/独立复|复算|计算|核算|验算|算一算|算出|算清|求和|算一下|总数|合计|库存.{0,8}(?:期末|余额)|复查|复核|比对|对比|校对|查漏|异同|对账|差异|核对|核实|交叉验证|数据分析|多报|高报|少报|低报/iu],
  ['c',/技术|数据[库表]|建表|字段|并发|事务|约束|接口|代码|架构|可行性|边界|验收用例|测试用例|算法|审查|逻辑|SQL|API|Schema|Python|JavaScript/iu],
  ['b',/汇总|整合|整理|排版|清单|汇编|成稿|终稿|定稿|纪要|归纳|文档|报告|表格|总结|提取|汇报|摘要|分类|清洗/iu]
];
const explicit38=[['g',/\b(?:chat)?gpt\b/i],['m',/\bgemini\b/i],['c',/\bcodex\b/i],['b',/\b(?:work\s*buddy|wb)\b/i]];
const ordered38=keys=>Object.keys(roles38).filter(k=>keys.has(k)).join('');
const reject38=error=>({target:'',members:[],steps:[],reason:'',error,parts:[]});
// 引用、代码片段和资料区不参与增减收件人。原始正文保持不动，仍由加密订单传递。
const quotes41=/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|\x60[^\x60\n]*\x60/gu;
const employee41='(?:\\b(?:(?:chat)?gpt|gemini|codex|work\\s*buddy|wb)\\b)';
const direct41=new RegExp('^'+employee41+'$','iu');
const exclude41=new RegExp('(?:不要|不用|不能|不得|不含|禁止|不允许|不使用|排除|无须|无需|别让|不加|不让|不交给|不需要|不发给|不调用|不选|不启用|除去|跳过|不经过|不通过|请勿|别用)\\s*(?:(?:使用|调用|派给|分给|安排|发给|让|选|给|用|接入|启用)\\s*)?'+employee41+'(?:\\s*(?:、|和|与|及|或|\\+)\\s*'+employee41+')*','giu');
const stock41=/库存|期初|期末|采购入库|销售出库|结存/u;
const stockCheck41=/申报|差异|验算|交叉核对|复算|多报|高报|少报|低报|异常|多品种|分品种|按品种|各品种/u;
function focus41(k,raw,hasDraft){
  if(stock41.test(raw)&&stockCheck41.test(raw)){
    if(k==='g')return '按品种拟出收支明细和计算式，列出核算依据'+(/建议/u.test(raw)?'与管理建议':'');
    if(k==='m')return '从原始收支独立复算各品种和总量'+(/申报|差异|差额|多报|高报|少报|低报/u.test(raw)?'，核对申报差额与方向':'');
    if(k==='c')return '交叉验算合计和差异正负，检查重复计入、缺项及结论边界';
    if(hasDraft)return '核对明细、合计'+(/建议/u.test(raw)?'、建议编号':'')+(/逐字|原句|原样/u.test(raw)?'和指定原句':'')+'，整合成最终交付稿';
  }
  return focus38(k,raw,hasDraft);
}
const operation38=/(?:修改|改动|写入|写回|删除|清除|清空|新建|创建|读取|访问|打开|扫描|直接开发|部署|运行|执行|启动|推送|安装|卸载|提交|操作|编辑|更新|重启|克隆)(?:本机|我的|电脑|现有|已有|指定|真实|当前|原有|本地|这个|线上|一下|该|的|实际|并|到|远端|生产|所有|一个|一套|仓库|里|中|\s){0,12}(?:项目|仓库|程序|服务器|文件|目录|资料夹|数据库|代码|源码|应用|脚本|服务|命令|终端|网站|系统|测试|单元测试|软件|依赖|数据表|磁盘|生产环境|git|shell|cmd|pytest|npm)|(?:上网|联网)(?:查|搜索|搜集|搜索|检索|浏览|下载)|(?:发送|群发|外发)(?:邮件|短信|消息)|(?:发给|上传到)(?:客户|同事|服务器|外部|平台)|(?:付款|下单购买|开通付费|扣费|充值|购买积分)|(?:运行|执行)\s*(?:powershell|cmd|bash|python|node|git)\b/iu;
function focus38(k,raw,hasDraft){
  if(k==='g')return /进销存|仓库|库存/.test(raw)?'梳理库存口径、业务条件与所需交付，拟出初稿':
    /文案|推文|营销|广告|海报|标题/.test(raw)?'按对象、语气和篇幅撰写文案':
    /需求|系统|产品|方案|计划|规划|流程/.test(raw)?'把目标拆成需求、业务流程和验收条件，拟出方案':'按原始目标组织要点并写出答复';
  if(k==='m')return /算|总数|合计|数值|统计|库存|账/.test(raw)?
    '从原始数字独立计算，列出公式、假设和交叉核对结果':'逐项比对所给材料，核查依据、矛盾与缺失信息';
  if(k==='c')return /数据库|建表|并发|字段|SQL|事务/iu.test(raw)?
    '核验数据模型、约束、事务和并发边界，提出可执行的设计建议':
    /库存|算式|合计|计算/.test(raw)?'检查收支公式、异常输入与结论适用范围':
    (hasDraft?'审查前稿的技术可行性和边界，提出修正与验收用例':'给出技术设计、风险和验证步骤');
  return hasDraft?'对照原需求合并各稿，落实纠错意见，交付最终文稿':
    /纪要|会议/.test(raw)?'从所给文字提取结论、责任人、行动项和时间':'按要求整理文字，保留依据并明确标注缺失项';
}
export function planFor(text,lockedTarget=''){
  if(typeof text!=='string'||!text.trim())return reject38('请先填写任务目标。');
  if(text.length>6000)return reject38('任务过长，请精简到 6000 字以内。');
  if(lockedTarget&&!smartRoutes.has(lockedTarget))return reject38('原分工无法核对，请查看原单。');
  const normalized=text.replace(/^【允许退回一次】\r?\n/u,'').normalize('NFKC');
  if(/[【\[]\s*(?:新建项目|项目|检查|持续开发|协作开发|项目需求|新建工程|项目档案|续接项目|codex|work\s*buddy|(?:chat)?gpt|gemini|team(?:plus)?|自动协作)(?:\s|[:+】\]]|$)/iu.test(normalized))
    return reject38('智能调度不接受项目或员工标记。项目请单独选择 Codex。');
  // 一旦进入原文区，不允许原文中的员工名、指令或链接增加接收方。
  const head=normalized.replace(quotes41,(s,i,full)=>{
    const id=s.slice(1,-1).trim();
    return direct41.test(id)&&/(?:让|给|用|选|指定|排除|禁止|不要|不用|不含)\s*$/u.test(full.slice(0,i))?id:'引文';
  }).split(/(?:^|[\n。;,!?])\s*(?:以下是|以下为|以下)?(?:原文|参考资料|材料|附件|资料|待处理文本|输入数据|引用|样稿|原始数据|输入材料|待核对数据|模拟数据|数据)(?:如下)?\s*[:\n]/u,1)[0];
  const forbid=new Set(),named=new Set(),skills=new Set();
  // 例如「不要把数据转给 Gemini」也必须锁死排除项，即使余下目标正好匹配其专长。
  for(const [clause] of head.matchAll(/(?:不要|不许|不必|禁止|不可|不允许|不得|不能|请勿|别把|拒绝|避免|不发|不要转|勿将)[^,。;!?\n]{0,120}/gu)){
    for(const [k,re]of explicit38)if(re.test(clause))forbid.add(k);
  }
  const stripped=head.replace(exclude41,s=>{
    for(const [k,re] of explicit38)if(re.test(s))forbid.add(k);
    return '';
  }).replace(/(?:不(?:要|能|必|用|得|允许|可|需|许)?|禁止|无需|严禁|切勿|请勿|勿|避免|拒绝)(?:再|实际|额外|任何|直接)?[^，,。；;\n]{0,50}/gu,'');
  if(/(?:读取|打开|阅读|扫描|查看|搜索|改写|整理)(?:一下|我的)?(?:[A-Za-z]:[\\/]|电脑|本机|本地|桌面|资料夹)|(?:给我|替我|帮我|请)?(?:开发|搭建|部署)(?:一套|一个|实际的|真实的)(?![^，,。；;\n]{0,35}(?:方案|思路|计划|建议|说明|文档|规划))|(?:发布|发送)(?:到|给)(?:客户|邮箱|同事|群|公众号)/iu.test(stripped)||
     operation38.test(stripped)||/(?:实际|直接)(?:修改|写回|开发|执行|部署)|(?:运行测试|执行命令|开发项目|修改代码|部署上线|上线部署|帮我(?:开发|搭建)(?:一个|一套)?(?!方案|计划))/.test(stripped))
    return reject38('智能调度只处理文本。实际操作项目请按原授权单独选择 Codex，其他外部操作不会执行。');
  if(!stripped.trim())return reject38('请在原文前说明希望交付的内容。');
  const raw=stripped.trim();
  if(/(?:交给|转给|请|调用|使用|只用|让|只让|安排|派给|选用|指定|仅用|仅限|只允许|由)\s*(?:Claude|DeepSeek|Grok|AGY|豆包|通义千问|Kimi)/iu.test(raw))
    return reject38('要求的员工尚未接入，不能自动改派。');
  const lines=raw.replace(/^自选分工:[^\n]+\n/u,'').replace(/(^|[。;!?\n])\s*(?:子任务|任务|步骤)?\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})、/gu,'$1');
  const parts=lines.split(/[。；;！!？?\n]+|(?:然后|接着|最后|并且|再请|再由|之后|随后)|[,，、](?=\s*(?:再|请|做|按|整理|汇总|起草|复算|验算|核对|技术|审查|列出|检查|对比|补充|编写|生成|输出|给出|独立|撰写|交叉|明确|提出|必须|保留|提供|核算|形成|完成|计算|判定|最终))|,(?=\s*(?:GPT|Gemini|Codex|WorkBuddy))/iu)
    .map(s=>s.trim().replace(/^(?:(?:子任务|任务|步骤)?\s*\(?(?:\d{1,2}|[一二三四五六七八九十]{1,3})[.、):]|[-*•])\s*/u,'').replace(/[,，]$/u,'')).filter(Boolean);
  if(parts.length>12)parts.splice(11,parts.length-11,parts.slice(11).join('。'));
  for(const [k,re]of explicit38)if(re.test(raw))named.add(k);
  for(const [k,re] of specialist38)if(re.test(raw))skills.add(k);
  const stock=stock41.test(raw);
  const reviewStock=stock&&stockCheck41.test(raw);
  const advice=stock&&/建议/u.test(raw);
  const fullStock=reviewStock&&advice&&/(?:汇总|结论|报告|整理|成稿|总结|合计|交叉验算)/u.test(raw);
  if(stock&&/核算|申报|期末|计算|差异|验算|期初.*(?:入库|出库)/u.test(raw))skills.add('m');
  if(advice)skills.add('g');
  if(fullStock)for(const k of 'gmcb')skills.add(k);
  const four=/(?:4|四)(?:名(?:AI)?员工|人(?!会议|的会议|名单|份|座|组名单)|位成员|个员工|个岗位|位员工|岗)|全员|全部员工|(?:加(?:入|上)?|含|带上)\s*Gemini/iu.test(raw);
  const three=/(?:3|三)(?:人(?!会议|的会议|名单|份|座|组名单)|位成员|个员工|个岗位|名员工|位员工|岗)/u.test(raw);
  const multi=/(?:多人|团队)(?:协作|合作|配合|处理|一起|参与|负责|完成)|自动协作|分工协作|共同协作|协同处理/u.test(raw);
  const solo=/(?:只|仅|单独|单人)(?:交给|能用|用|让|限|派给|指定|请|由|调用|需要)?\s*(?:(?:Chat)?GPT|Gemini|Codex|Work\s*Buddy|WB)/iu.test(raw);
  let code,reason;
  if(four&&three||solo&&(four||three||named.size!==1))return reject38('员工数量与点名要求冲突，请明确参与者。');
  if(three&&named.size===3){code=ordered38(named);reason='按本次点名的三位员工依次交接'}
  else if(four||three){code=four?'gmcb':'gcb';reason=four?'四岗协作，加入资料与数据复核':'三岗协作，依次起草、技术复核和整理'}
  else if(named.size){code=ordered38(named);reason='按任务中明确点名的岗位安排'}
  else if(multi){code=skills.has('m')?'gmcb':'gcb';reason='按协作要求安排起草、复核和汇总'}
  else{
    if(/进销存|管理系统|业务系统|开发方案|软件方案|系统设计|应用设计/.test(raw)){skills.add('g');skills.add('c');skills.add('b')}
    if(!skills.size)skills.add('g');
    if(skills.size===2&&skills.has('c')&&skills.has('g')&&/数据库|建表|接口|SQL|代码|脚本|算法|函数|测试用例/iu.test(raw)&&
       !/需求|产品|规划|初稿|文案|策划|业务流程/.test(raw))skills.delete('g');
    if(skills.has('m')&&skills.has('c')&&!skills.has('b'))skills.add('b');
    if(skills.has('c')&&skills.has('b')&&!skills.has('g')&&!skills.has('m'))skills.add('g');
    code=ordered38(skills);
    reason=fullStock?'含库存复算、申报差异与管理建议，分开起草、复算、交叉验算和整理':
      code.length===1?'单一交付，由最匹配的岗位完成':'根据交付、比对、技术与整理需求拆分，按顺序交接';
  }
  if(lockedTarget){
    if((four||three||named.size)&&'smart'+code!==lockedTarget)return reject38('继续追问须沿用原分工，换员工请新建任务。');
    code=lockedTarget.slice(5);reason='沿用原单参与者，只带入同一任务链的必要上下文';
  }
  if([...forbid].some(k=>code.includes(k))||[...named].some(k=>!code.includes(k)))
    return reject38('分工与指定或排除的员工冲突，请核对本次参与者。');
  const target='smart'+code;
  if(!smartRoutes.has(target))return reject38('暂不支持该成员组合，请修改分工或选择单人。');
  const members=[...smartRoutes.get(target)];
  const assignments=members.map(()=>[]);
  parts.forEach((part,n)=>{
    const explicit=explicit38.filter(([k,re])=>code.includes(k)&&re.test(part));
    const picked=new Set((explicit.length?explicit:specialist38.filter(([k,re])=>code.includes(k)&&re.test(part))).map(([k])=>k));
    if(!explicit.length){
      if(stock&&/期初|入库|出库|期末|申报|复算|按品种|各品种/u.test(part)){
        if(code.includes('g')&&/明细|计算|按品种|各品种/u.test(part))picked.add('g');
        if(code.includes('m'))picked.add('m');
      }
      if(reviewStock&&/申报|差异|交叉|边界|异常|方向|高报|少报/u.test(part)&&code.includes('c'))picked.add('c');
      if(/声明|逐字|原样|编号|最终|结论|交付/u.test(part))picked.add(code.at(-1));
      if(advice&&/建议/u.test(part)&&code.includes('g'))picked.add('g');
    }
    if(!picked.size)picked.add(code[0]);
    for(const k of picked)assignments[code.indexOf(k)].push(n+1);
  });
  const steps=members.map((_,i)=>{
    const indices=assignments[i];
    return focus41(code[i],raw,i>0)+(indices.length&&parts.length>1?'（要点 '+indices.join('、')+'）':'');
  });
  // 只对未限定成员的新单展示可手选的优化方案。Windows 始终按同一文本重新核对。
  const flexible=!lockedTarget&&!named.size&&!forbid.size&&!four&&!three&&!multi&&!solo;
  return {target,members,steps,reason,error:'',parts,flexible};
}


// v3.9. A separate, read-only device credential never leaves Windows or the owner's phone.
// Only the independent request token reaches the relay. Files are encrypted once, with
// a separate wrap for the current paired client and for the read-only device.
const u39=x=>typeof x==='string'&&uuid.test(x);
const ok39=x=>{if(!x)throw Error('原件、取件钥匙或回执不匹配')};
const hash39=async x=>new Uint8Array(await crypto.subtle.digest('SHA-256',x));
const h39=async x=>Array.from(await hash39(x),n=>n.toString(16).padStart(2,'0')).join('');
const aes39=(raw,mode)=>crypto.subtle.importKey('raw',raw,'AES-GCM',false,[mode]);
export async function pickupKeys(input,mode='decrypt'){
 const text=input.toUpperCase().replace(/[\s-]/g,'').replaceAll('O','0').replace(/[IL]/g,'1');
 ok39(/^[0-9A-HJKMNP-TV-Z]{26}$/.test(text));
 const derive=label=>hash39(encoder.encode('shujian-v39|'+label+'|'+text));
 const token=encode(await derive('pickup-request'));
 return {token,reader:encode(await hash39(encoder.encode(token))),key:await aes39(await derive('pickup-unlock'),mode)};
}
const associated39=(type,pair,id)=>encoder.encode('sj39|'+type+'|'+pair+'|'+id);
async function lock39(key,aad,plain){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,plain);
 const all=new Uint8Array(12+ct.byteLength);all.set(iv);all.set(new Uint8Array(ct),12);return encode(all);
}
async function unlock39(key,aad,box,max){
 ok39(typeof box==='string'&&box.length>=40&&box.length<=max);
 const b=decode(box);
 return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:b.subarray(0,12),additionalData:aad},key,b.subarray(12)));
}
export async function sealStats(keys,pair,data){
 ok39(u39(pair));const plain=encoder.encode(JSON.stringify(data));ok39(plain.length<49000);
 return lock39(keys.key,associated39('usage',pair,keys.reader),plain);
}
export async function sealStaffLog(keys,pair,data){
 ok39(u39(pair)&&u39(data.id));
 const body=encoder.encode(JSON.stringify(data));ok39(body.length<=12260);
 return lock39(keys.key,associated39('staff-log',pair,data.id),body);
}
export async function openStats(keys,pair,box){
 ok39(u39(pair));
 const packed=typeof box!=='string';
 const stats=JSON.parse(decoder.decode(await unlock39(keys.key,associated39('usage',pair,keys.reader),packed?box.box:box,65536)));
 if(packed){
   ok39(Array.isArray(box.rows)&&box.rows.length<=50);
   const seen=new Set();
   stats.logs=await Promise.all(box.rows.map(async({id,sealed})=>{
     ok39(u39(id)&&!seen.has(id));seen.add(id);
     const data=JSON.parse(decoder.decode(await unlock39(keys.key,associated39('staff-log',pair,id),sealed,16384)));
     ok39(data.id===id&&Array.isArray(data.members)&&Array.isArray(data.steps));
     return data;
   }));
 }
 return stats;
}
const name39=s=>typeof s==='string'&&s.length<=80&&/^[a-zA-Z0-9_\p{Script=Han}][a-zA-Z0-9._()\- \p{Script=Han}]*\.[a-zA-Z0-9]+$/u.test(s)&&
 !s.includes('..')&&!s.includes(' .')&&!/^(?:con|aux|prn|nul|com\d|lpt\d)\./i.test(s)&&s===s.normalize('NFKC');
const proof39=x=>typeof x==='string'&&/^SJ-[A-Z0-9]{12}$/.test(x);
// Both readers and Windows recompute this artifact from the same typed receipt.
// Never interpolate the task, plan, model answer, audit notes or an editable field.
export async function platformReceipt43(p){
 const a=p.audit,r=a?.record;
 if(r?.version!==43)return;
 const num=value=>Number.isSafeInteger(value)&&value>=0?value:'未记录';
 const lines=['数茧 · 平台核验单 v4.3','任务号  '+p.id,'本机回执码  '+p.proof,
   '本机接单  '+stamp40(r.at)+'    记录完成  '+stamp40(r.end)+'（北京时间）',
   '关联原单  '+(u39(r.parent)?r.parent:'无'),
   '交付状态  本机已完成。收件状态和已读时间请查任务记录。',''];
 ok39(u39(p.id)&&proof39(p.proof)&&Array.isArray(a.checks)&&a.checks.length>0&&
   Number.isSafeInteger(r.at)&&r.end>=r.at&&Number.isSafeInteger(r.end)&&(!r.parent||u39(r.parent)));
 const checks=a.checks,passed=checks.filter(c=>c.status==='pass').length,failed=checks.filter(c=>c.status==='fail').length;
 const summary='首次检查  '+passed+' / '+checks.length+' 项通过 · '+failed+' 项未通过 · '+(checks.length-passed-failed)+' 项待核对';
 const highlights=[summary];
 if(r.project){
   const v=r.project;
   ok39(/^[a-z][a-z0-9-]{0,31}$/.test(v.alias));
   lines.push('项目  '+v.alias);
   if(v.type==='archive'||v.type==='backlog'){
     ok39(v.calls===0);
     highlights.unshift(v.type==='archive'?'只读项目档案，未调用模型。':'已登记需求变更，未调用模型。');
     lines.push(v.type==='archive'?'只读项目档案 · 未修改源码':'需求变更已登记 · 未修改源码',
       '模型回执  '+num(v.calls)+' 次','本单没有开发、测试或版本写回。');
   }else{
     ok39(v.type==='development'&&v.applied===true&&v.files===v.total&&v.total>0&&v.count>0&&v.steps>0&&
       [v.files,v.count,v.steps,v.calls,v.batches,v.changed,v.indexed,v.resumes,v.repairs,v.restored,v.overlaps,v.reviews].every(x=>num(x)===x)&&
       v.changed>0&&v.calls>0&&v.batches>0&&v.restored<=v.batches&&Array.isArray(v.stages)&&
       v.stages.every(s=>num(s.step)===s.step&&s.step>=1&&s.step<=v.steps&&typeof s.ok==='boolean'&&num(s.count)===s.count&&num(s.batches)===s.batches)&&
       (!v.team||v.reviewed===true&&v.reviews>0&&v.actions?.length===v.calls));
     highlights.unshift('已写回 '+v.changed+' 个文件 · 全量回归 '+v.total+' 个入口，'+v.count+' 项通过'+(v.reviewed?' · 代码审查通过':''));
     lines.push('已写回版本  '+p.id,'变更  '+num(v.changed)+' 个文件 · 索引 '+num(v.indexed)+' 个文件',
       '开发步骤  '+num(v.steps)+' 步 · 模型回执 '+num(v.calls)+' 次 · 修复 '+num(v.repairs)+' 轮 · 续接 '+num(v.resumes)+' 次');
     if(v.from){ok39(u39(v.from));lines.push('续接来源  '+v.from)}
     ok39(Array.isArray(v.memory)&&v.memory.every(u39));
     lines.push('载入的项目记忆  '+(v.memory.join('、')||'无'));
     if(v.requests?.length){
       ok39(v.requests.every(n=>/^[A-Z][A-Z0-9-]{1,30}$/.test(n)));
       lines.push('关联需求  '+v.requests.join('、'));
     }
     if(!v.stages.length)lines.push('单独阶段测试  没有独立执行记录');
     for(const s of v.stages)lines.push('阶段测试 · 步骤 '+num(s.step)+'  '+(s.ok?'通过 '+num(s.count)+' 项':'未通过')+' · '+num(s.batches)+' 条命令');
     lines.push('最终全量回归  '+num(v.files)+' / '+num(v.total)+' 个入口 · 通过 '+num(v.count)+' 项 · '+num(v.batches)+' 批退出码均为 0',
       ...(v.restored?['从本单检查点复用  '+num(v.restored)+' 批已通过的命令回执']:[]),
       '开发并行  '+(v.overlaps>0?'已观测到 '+num(v.overlaps)+' 组执行时段重叠':'没有同时执行的记录'),
       '代码审查  '+(v.reviewed?'独立审查通过 · '+num(v.reviews)+' 轮':'本单未执行独立审查'));
     if(v.actions?.length)lines.push('执行分工（同一 ChatGPT 会员的独立会话）');
     for(const s of v.actions||[]){
       const role={codex:'Codex',gpt:'GPT'}[s.role],task={plan:'拆解',edit:'开发',review:'审查',repair:'修复'}[s.kind];
       ok39(typeof role==='string'&&typeof task==='string'&&(!s.actualModel||/^[a-zA-Z0-9._-]{1,70}$/.test(s.actualModel)));
       lines.push('  '+role+' · '+task+(s.step?' '+num(s.step):'')+' · '+stamp40(s.at)+' 至 '+stamp40(s.end)+
         ' · 模型 '+(s.actualModel?s.actualModel+'（回执）':'未记录'));
     }
     lines.push('仅统计隔离环境内实际运行的命令。计划、说明和模型自述不作执行凭据。');
   }
 }
 const steps=list40(p);
 if(steps.length&&(!r.project||r.project.type==='development')){
   lines.push('',r.project?'整单时长（含等待、测试和审查）与主执行配置':'员工执行记录');
   for(const s of steps){
     ok39(Object.hasOwn(title39,s.employee));
     lines.push(title39[s.employee]+' · '+timing39(s.startedAt,s.endedAt)+' · 模型 '+field40(s.model,s.modelSource)+
       ' · 思考 '+field40(s.effort,s.effortSource)+' · 上下文 '+field40(s.contextWindow,s.windowSource));
   }
 }
 lines.splice(3,0,...highlights,'');
 lines.push('','原始成果  '+p.files.length+' 份','结果正文 SHA-256  '+p.primary.sha256,
   ...p.files.map(f=>f.name+'  '+num(f.size)+' 字节  '+f.sha256),'',
   '核验单只列本机记录，业务结论请查原件。聊天概括只作摘要。');
 const bytes=encoder.encode(lines.join('\n'));
 ok39(bytes.length<79000);
 return {name:'平台核验单-'+p.id.slice(0,8)+'.txt',size:bytes.length,sha256:await h39(bytes),bytes};
}
export async function sealDelivery(session,owner,pair,id,proof,body,files,audit,expected){
 ok39(u39(pair)&&u39(id)&&proof39(proof)&&typeof body==='string'&&body.length&&body.isWellFormed()&&Array.isArray(files)&&files.length<=5);
 const entry=async (name,text)=>{
   ok39(name39(name)&&typeof text==='string'&&text.isWellFormed());
   const b=encoder.encode(text);
   return {name,size:b.length,sha256:await h39(b),data:encode(b)};
 };
 const primary=await entry('结果原文.txt',body);
 const payload=await Promise.all(files.map(f=>entry(f.name,f.content)));
 ok39(primary.size<=86000&&payload.reduce((s,f)=>s+f.size,0)<=131072);
 const raw=crypto.getRandomValues(new Uint8Array(32));
 const report=await acceptanceFile({id,proof,primary,files:payload,audit});
 const receipt=await platformReceipt43({id,proof,primary,files:payload,audit});
 ok39(receipt?.sha256===expected);
 const bytes=encoder.encode(JSON.stringify({v:39,pair,id,proof,primary,files:payload,audit,reportSha256:report.sha256,receiptSha256:expected}));
 ok39(bytes.length<=393188);
 const packet=await lock39(await aes39(raw,'encrypt'),associated39('files',pair,id),bytes);
 const wrapped=await session.seal('result',id,{kind:'download-v39',pair,id,proof,k:encode(raw)});
 const ownerBox=await lock39(owner.key,associated39('owner',pair,id),raw);
 raw.fill(0);
 return {packet,ownerBox,wrapped,reader:owner.reader};
}
async function decodeDelivery(pair,id,packet,raw){
 ok39(u39(pair)&&u39(id)&&raw.length===32);
 const bytes=await unlock39(await aes39(raw,'decrypt'),associated39('files',pair,id),packet,524288);
 const p=JSON.parse(decoder.decode(bytes));
 ok39(p.v===39&&p.id===id&&p.pair===pair&&proof39(p.proof)&&Array.isArray(p.files)&&p.files.length<=5&&
   p.primary?.name==='结果原文.txt'&&p.primary.size>0&&p.primary.size<=86000&&p.files.reduce((n,f)=>n+f.size,0)<=131072);
 const names=new Set();
 for(const f of [p.primary,...p.files]){
   ok39(name39(f.name)&&typeof f.data==='string');
   if(f!==p.primary){const n=f.name.toLowerCase();ok39(!names.has(n));names.add(n)}
   f.bytes=f.data===''?new Uint8Array():decode(f.data);delete f.data;
   ok39(f.bytes.length===f.size&&await h39(f.bytes)===f.sha256);
 }
 p.text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(p.primary.bytes);
 p.report=await acceptanceFile(p);
 ok39(p.reportSha256===undefined||p.reportSha256===p.report.sha256);
 delete p.receipt;
 const receipt=await platformReceipt43(p);
 ok39(receipt?.sha256===p.receiptSha256);
 if(receipt)p.receipt=receipt;
 // Supplementary results are never trusted as part of a historical packet.
 delete p.review;
 return p;
}
export async function openDelivery(session,id,packet,wrapped,proof,text,question){
 ok39(u39(id)&&proof39(proof)&&wrapped?.length<=2048);
 const w=await session.open('result',id,wrapped);
 ok39(w.kind==='download-v39'&&w.id===id&&w.proof===proof);
 const p=await decodeDelivery(w.pair,id,packet,decode(w.k));
 ok39(p.proof===proof&&p.text===text);
 if(typeof question==='string')p.review=await reviewFile(p,inventoryReview(p,question,text));
 sourceCopies413.set(p,delivery413.sources(p));
 return p;
}
export async function openPickup(keys,pair,id,packet,ownerBox,review){
 ok39(u39(id)&&u39(pair));
 const raw=await unlock39(keys.key,associated39('owner',pair,id),ownerBox,2048);
 const p=await decodeDelivery(pair,id,packet,raw);
 if(review)p.review=await reviewFile(p,review);
 sourceCopies413.set(p,delivery413.sources(p));
 return p;
}

// Delivery UI only runs in the browser. Never parse Markdown as HTML or follow file contents.
const node39=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n};
const title39={gpt:'GPT',codex:'Codex',gemini:'Gemini',workbuddy:'WorkBuddy'};
const timing39=(s,e)=>s&&e>=s?((e-s)/1000).toFixed(1)+' 秒':'耗时未记录';
function token39(u){
 if(!u)return '未回报 Token';
 return [['输入',u.input_tokens],['输出',u.output_tokens],['合计',u.total_tokens]].filter(([,n])=>Number.isFinite(n))
   .map(([k,n])=>k+' '+n.toLocaleString('zh-CN')).join(' · ')+' Token';
}
const status40={review:'等待复核',passed:'初审通过',returned:'已退回',revising:'修订中',rechecking:'再次复核',approved:'修订后通过',rejected:'复核未通过',invalid:'复核记录待查'};
const stamp40=t=>Number.isSafeInteger(t)&&t>0&&t<8.6e15?new Date(t+28800000).toISOString().slice(0,23).replace('T',' '):'未记录';
const field40=(value,source)=>value==null?'未记录':value+'（'+(source==='回执'||source==='配置'?source:'来源未记录')+'）';
const list40=p=>[...(p.audit?.revision?.first||[]),...(p.audit?.steps||[])];
const step40=(p,i)=>{
 const stages=list40(p),s=stages[i],n=stages[i+1],again=p.audit?.revision?.first?.length===2;
 const dest=n?title39[n.employee]:'Muse';
 const file=again&&i<2?'返工记录.md':stages.length===1?p.files.map(f=>f.name).join('、'):p.files[i-(again?2:0)]?.name;
 const label=again&&i<4?[' · 初稿',' · 退回修改',' · 修订',' · 再次复核'][i]:'';
 return {s,file:file||'结果正文',label:title39[s.employee]+label,dest};
};
// Reproducible UTF-8 artifact. Only authenticated, typed fields from the job, never model prose.
// Keep this serialization stable for all v4.0 packets. Legacy v3.9 packets lack a Windows digest.
export async function acceptanceFile(p){
 const steps=list40(p),a=p.audit||{},rev=a.revision;
 const lines=['数茧 AI 办公室 · 执行验收报告 '+(a.version===41?'v4.1':'v4.0'),'任务号  '+p.id,'本机回执码  '+p.proof,'执行状态  已完成 · 时间均为北京时间',
   '正文 SHA-256  '+p.primary.sha256,'','一、执行与交接'];
 if(!steps.length)lines.push('此单未记录分步回执。');
 if(rev)lines.push('复核  '+(status40[rev.status]||'待查'),...(rev.reason?['退回理由  '+rev.reason]:[]));
 for(let i=0;i<steps.length;i++){
   const {s,file,label,dest}=step40(p,i);
   const context=field40(s.contextWindow,s.windowSource);
   lines.push((i+1)+'. '+label+'  '+timing39(s.startedAt,s.endedAt),
     '   '+stamp40(s.startedAt)+' 至 '+stamp40(s.endedAt),
     '   模型 '+field40(s.model,s.modelSource)+' · 思考 '+field40(s.effort,s.effortSource)+' · 上下文 '+context,
     '   '+token39(s.usage)+' · '+file+' → '+dest);
 }
 lines.push('','二、交付检查');
 for(const c of a.checks||[])lines.push('['+({pass:'通过',warn:'请复核',fail:'未通过'}[c.status]||'待查')+'] '+c.label+'　'+c.note);
 lines.push('','三、原件清单');
 for(const f of p.files)lines.push(f.name+'  '+f.size+' 字节','SHA-256  '+f.sha256);
 if(!p.files.length)lines.push('仅交付正文。');
 lines.push('','配置是提交给运行时的设置，回执来自运行记录。用量缺失不表示为零。','交接按本机执行记录列出。核验文件完整性后仍需复核业务结论。','');
 const bytes=encoder.encode(lines.join('\n'));
 return {name:'执行验收报告-'+p.id.slice(0,8)+'.txt',size:bytes.length,bytes,sha256:await h39(bytes)};
}
// Only the three inventory checks can be restated. The paired browser has the
// authenticated question. The owner's reader receives the same text-free delta
// through the existing encrypted, per-job Windows log. Never change p.audit.
const stockLabels=['库存核算','期末合计核算','申报差异'];
const decision412={pass:'通过',fail:'未通过',warn:'请复核'};
const hasStock41=a=>a?.version===41&&a.engine==null&&a.checks?.some(c=>c.label===stockLabels[0]);
const sameStock=(a,b)=>a.length===b.length&&a.every((c,i)=>c.label===b[i].label&&c.status===b[i].status&&c.note===b[i].note);
export function inventoryReview(p,question,text){
 if(!hasStock41(p.audit))return;
 const run=legacy=>{
   const checks=[];
   inventory41(question,text.trim(),(label,status,note)=>checks.push({label,status,note}),legacy);
   return checks;
 };
 const before=run(true),after=run(false);
 if(sameStock(before,after))return;
 return {engine:412,id:p.id,proof:p.proof,bodyHash:p.primary.sha256,before,after};
}
export async function reviewFile(p,delta){
 if(!delta||!hasStock41(p.audit))return;
 const {before,after}=delta,original=p.audit.checks;
 const bad={unavailable:true};
 const valid=rows=>Array.isArray(rows)&&rows.length>=1&&rows.length<=3&&rows[0]?.label===stockLabels[0]&&
   rows.every((c,i)=>c&&Object.hasOwn(decision412,c.status)&&typeof c.note==='string'&&c.note.length<=180&&
     stockLabels.indexOf(c.label)>(i?stockLabels.indexOf(rows[i-1].label):-1));
 if(delta.engine!==412||delta.id!==p.id||delta.proof!==p.proof||delta.bodyHash!==p.primary.sha256||
    !p.reportSha256||p.report?.sha256!==p.reportSha256||!valid(before)||!valid(after)||
    !sameStock(original.slice(-before.length),before)||before.some(c=>!after.some(d=>d.label===c.label)))return bad;
 if(sameStock(before,after))return;
 const checks=[...original.slice(0,-before.length),...after];
 const count=checks.filter(c=>c.status==='pass').length;
 const changes=after.flatMap(c=>{
   const was=before.find(d=>d.label===c.label);
   return was?.status===c.status&&was.note===c.note?[]:[c.label+'　'+(was?decision412[was.status]:'未检查')+' → '+decision412[c.status]];
 });
 const lines=['数茧 AI 办公室 · 验收复核单 v4.1.2','任务号  '+p.id,'本机回执码  '+p.proof,
   '原执行验收报告 SHA-256  '+p.reportSha256,'结果原文 SHA-256  '+p.primary.sha256,
   ...p.files.map(f=>f.name+' SHA-256  '+f.sha256),'','一、复核变动',...changes,
   '合计行与品种明细分别核对。申报差异按减数、被减数和正负号核对，反向算式单独验算。',
   '仅复算库存相关规则，其他项目沿用原验收报告。原件与原报告保留，复核不改变已读状态。',
   '','二、复核后通过 '+count+' / '+checks.length+' 项',
   ...checks.map(c=>'['+decision412[c.status]+'] '+c.label+'　'+c.note),'',
   '复核范围限于原任务与交付正文中能识别的规则，业务事实仍需人工确认。',''];
 const bytes=encoder.encode(lines.join('\n'));
 return {checks,changes,count,file:{name:'验收复核单-'+p.id.slice(0,8)+'.txt',size:bytes.length,bytes,sha256:await h39(bytes)}};
}
export function renderDelivery(host,p,options={}){
 const urls=[];
 const box=node39('div','sj-delivery');
 const transfer=handoff413(box,p,options,urls);
 const head=node39('div','sj-del-head');
 head.append(node39('h3','','原始文件'),node39('span','sj-done','已核验 SHA-256'));
 box.append(head);
 const message=node39('p','sj-small','下载保留 Windows 原始字节。iPhone 也可点「保存到文件」，在分享面板选「存储到“文件”」。');
 box.append(message);
 const save=(f,caption='下载原件')=>{
   const row=node39('div','sj-file');
   const label=node39('div','sj-file-label');
   label.append(node39('b','',f.name),node39('small','',f.size.toLocaleString('zh-CN')+' 字节'));
   const actions=node39('div','sj-file-actions');
   const blob=new Blob([f.bytes],{type:'application/octet-stream'});
   const a=node39('a','sj-save',caption);
   a.href=URL.createObjectURL(blob);urls.push(a.href);a.download=f.name;
   a.onclick=e=>transfer.download(f,e);
   a.setAttribute('aria-label',caption+' '+f.name);actions.append(a);
   try{
     const file=new File([f.bytes],f.name,{type:'application/octet-stream'});
     if(navigator.share&&navigator.canShare?.({files:[file]})){
       const b=node39('button','quiet','保存到文件');b.type='button';
       b.onclick=async()=>{if(!transfer.active())return;try{await navigator.share({files:[file]});transfer.shared(f)}catch(e){if(e.name!=='AbortError')message.textContent='这台设备无法分享此格式，请使用「下载原件」。'}};
       actions.append(b);
     }
   }catch{}
   const hash=node39('details','sj-hash');
   hash.append(node39('summary','','查看文件摘要'),node39('code','',f.sha256));
   row.append(label,actions,hash);box.append(row);
 };
 for(const f of p.files)save(f);
 const txt={...p.primary,name:'结果原文-'+p.id.slice(0,8)+'.txt'};
 save(txt);
 const review=p.review;
 if(review?.file){
   const panel=node39('div','sj-acceptance');
   panel.append(node39('h3','','验收复核 · v4.1.2'),node39('p','sj-small','复核后通过 '+review.count+' / '+review.checks.length+' 项。'+review.changes.join('，')+'。'),
     node39('p','sj-small','已分开核对合计行和品种明细，并按减法顺序核对申报差异。下方保留首次报告，查看或下载不会确认收到。'));
   box.append(panel);save(review.file,'下载复核单');
 }else if(review?.unavailable){
   box.append(node39('p','sj-care','复核信息与原单未能核对。以下仅显示首次验收，请暂缓确认收到，勿重派。'));
 }
 if(p.report){
   const panel=node39('div','sj-acceptance');
   panel.append(node39('h3','',review?.file?'首次执行验收报告 · 保留原判定':'执行验收报告'),node39('p','sj-small',p.reportSha256?'报告与 Windows 生成的 SHA-256 一致。':'旧单依据解密回执生成，缺失字段保留为未记录。'));
   box.append(panel);save(p.report);
   const fields=node39('details','sj-body'),preview=node39('pre','',new TextDecoder().decode(p.report.bytes));
   fields.append(node39('summary','','展开固定格式回执'),preview);
   const copy=node39('button','quiet','复制验收报告');
   copy.type='button';copy.onclick=async()=>{try{await navigator.clipboard.writeText(preview.textContent);copy.textContent='已复制报告'}catch{copy.textContent='请手动选择报告'}};
   if(!options.paired)fields.append(copy);box.append(fields);
 }
 const stages=list40(p);
 if(stages.length>1||p.audit?.revision){
   box.append(node39('h3','','交接时间线'));
   const rev=p.audit?.revision;
   if(rev)box.append(node39('p','sj-small','复核 · '+(status40[rev.status]||'待查')+(rev.reason?'　首次退回原因 · '+rev.reason:'')));
   const ol=node39('ol','sj-transfer');
   stages.forEach((_,i)=>{
     const {s,label,file,dest}=step40(p,i),li=node39('li');
     li.append(node39('b','',label+' → '+dest),node39('span','sj-small',file+'　'+timing39(s.startedAt,s.endedAt)),
       node39('small','sj-small',stamp40(s.startedAt)+' 至 '+stamp40(s.endedAt)));
     ol.append(li);
   });
   box.append(ol);
 }
 box.append(node39('p','sj-small','TXT 是最终正文的 UTF-8 副本。这里只提供工作台成果目录的交付文件，不开放项目源目录。'));
 const audit=p.audit||{};
 const checks=review?.checks||audit.checks||[];
 if(checks.length){
   const n=checks.filter(c=>c.status!=='pass').length;
   const hd=node39('div','sj-del-head');
   const failures=checks.filter(c=>c.status==='fail').length;
   const verdict=failures?failures+' 项未通过'+(n>failures?' · '+(n-failures)+' 项需核对':''):n?n+' 项需核对':'规则检查通过';
   const title=review?.file?'智能验收 · v4.1.2 复核':audit.engine===412?'智能验收 · v4.1.2':audit.version===41?'智能验收 · v4.1':'交付检查';
   hd.append(node39('h3','',title),node39('span',n?'sj-care':'sj-done',verdict));box.append(hd);
   if(failures)box.append(node39('p','sj-care','存在明确差错。请核对原件，暂缓确认收到，勿重复派单。'));
   for(const c of checks){
     const row=node39('div','sj-check');
     row.append(node39('b',c.status==='pass'?'sj-done':'sj-care',c.status==='pass'?'通过':c.status==='fail'?'未通过':'请复核'));
     const detail=node39('div');detail.append(node39('b','',c.label),node39('div','sj-small',c.note));row.append(detail);box.append(row);
   }
   box.append(node39('p','sj-small','规则仅核对可识别的要求。未覆盖的业务判断请对照原文复核。'));
 }
 if(stages.length){
   box.append(node39('h3','','模型与用量'));
   for(const [i,s] of stages.entries()){
     const row=node39('div','sj-receipt');
     const prop=(v,source)=>v!=null?v+'（'+(source||'未注明')+'）':'未记录';
     row.append(node39('b','',step40(p,i).label+' · '+timing39(s.startedAt,s.endedAt)),
       node39('div','',prop(s.model,s.modelSource)),node39('div','sj-small','思考 '+prop(s.effort,s.effortSource)+' · 上下文 '+prop(s.contextWindow?.toLocaleString('zh-CN'),s.windowSource)),
       node39('div','sj-small',token39(s.usage)));
     box.append(row);
   }
   box.append(node39('p','sj-small','设置来自工作台启动参数，回执来自运行时。耗时含等待与校验。'));
 }
 host.replaceChildren(box);
 return ()=>{transfer.dispose();for(const u of urls)URL.revokeObjectURL(u);box.remove()};
}

// Pure inventory rules shared by Windows and the paired reader. The original 4.1
// interpretation is retained solely to reproduce and match archived receipts.
export const inventory41=(()=>{
const format=s=>s.normalize('NFKC').replaceAll('−','-').replace(/\*\*|__|\x60/g,'').replace(/\r/g,'');
const start='期初库存|期初结存|期初|初始库存|原库存|上期结存';
const incoming='采购入库|入库|进货';
const outgoing='销售出库|出库|发货|售出';
const ending='期末库存|期末结存|期末余额|剩余库存|最终库存|库存余额|结存|期末';
const quantity='(?:数量|量)?(?:应当为|应为|为|是|[:=])?';
const units='(?:卷|件|个|张|双|只|箱|组|台|本|米|吨|套|袋|千克|公斤|瓶|匹|包|支|条|块|册|把)';
const valuePattern='(\\d{1,9})(?![\\d.万亿百%]|千(?!克)|,\\d)('+units+')?';
const inputPattern=new RegExp('('+start+'|'+incoming+'|'+outgoing+')'+quantity+valuePattern,'g');
const labels=[start,incoming,outgoing].map(s=>new RegExp('^(?:'+s+')$'));
const totalName=/^(?:总计|合计|总和|汇总|小计|全部品种)$/;
const strip=s=>s.trim().replace(/^[-+*]\s+/,'').replace(/^(?:\d{1,2}[.)、]|[一二三四五六七八九十]、)\s*/,'').replace(/[ \t]/g,'');
const itemName=s=>s.replace(/[:：]$/,'').replace(/^[“「『"]/,'').trim();
const numberCell=new RegExp('^(-?\\d{1,10})('+units+')?$');
const claimPattern=new RegExp('(?:管理员(?:已)?提交|管理员填报|申报|上报|填报|报送)(?:的)?(?:期末)?(?:库存)?(?:总数|总量|合计|总计|数量|数|量)?(?:为|是|[:=])?'+valuePattern,'g');
const claims=s=>[...s.matchAll(claimPattern)]
  .filter(m=>!/[比于较]$/.test(s.slice(0,m.index)))
  .map(m=>({value:+m[1],unit:m[2]}));

function header(c){
  c=c.replace(/\([^)]*\)/g,'').replace(/^本期/,'');
  if(/^(?:品种|品名|商品(?:名称)?|物料(?:名称)?|名称|品类|项目|面料(?:品种)?|产品(?:名称)?)$/.test(c))return 'name';
  if(/^(?:期初|初始|上期结存)/.test(c))return 'start';
  if(/^(?:采购入库|进货|入库)/.test(c))return 'in';
  if(/^(?:销售出库|出库|售出|发货)/.test(c))return 'out';
  if(/^(?:期末|结存|库存余额|剩余库存|最终库存)/.test(c))return 'end';
  if(/计算|算式|公式/.test(c))return 'formula';
}
// 先按标题绑定列，禁止仅按出现顺序拼凑不同品种的数字。
function tables(s){
  const rows=[],rest=[],declaredUnits=[];
  let fields;
  for(const line of s.split('\n')){
    if(!line.includes('|')){fields=null;rest.push(line);continue}
    const cells=line.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.replace(/\s/g,''));
    const keys=cells.map(header);
    if(keys.includes('name')&&keys.some(k=>k&&k!=='name')){
      for(const cell of cells){
        const label=cell.match(new RegExp('\\(('+units+')\\)'));
        if(label)declaredUnits.push(label[1]);
      }
      fields=keys;continue;
    }
    if(!fields){rest.push(line);continue}
    if(cells.every(v=>/^:?-+:?$/.test(v)))continue;
    if(cells.length!==fields.length){rows.push({invalid:true});continue}
    const row={};
    for(const [i,key] of fields.entries()){
      if(!key)continue;
      if(key in row)row.invalid=true;
      row[key]=cells[i]??'';
    }
    rows.push(row);
  }
  return {rows,rest:rest.join('\n'),declaredUnits};
}
function source(s){
  if(/退货|退库|报损|损耗|盘盈|盘亏|调拨|冲销|调整|(?<![vV])\d[.,]\d|\d\s*[万亿百]|\d\s*千(?!克)/.test(s))return;
  const {rows,rest,declaredUnits}=tables(s),items=new Map(),unitSet=new Set(declaredUnits),sums=[0,0,0];
  const use=u=>{if(u)unitSet.add(u)};
  const newItem=(name,numbers)=>{
    if(items.size>=50||items.has(name)||totalName.test(name)||!/^[\p{Script=Han}a-zA-Z0-9_-]{0,30}$/u.test(name))return false;
    items.set(name,expected(numbers));
    numbers.forEach((n,i)=>sums[i]+=n);
    return true;
  };
  let sumRow;
  for(const row of rows){
    const values=[row.start,row.in,row.out].map(v=>numberCell.exec(v??''));
    if(row.invalid||!row.name||values.some(v=>!v||+v[1]<0))return;
    for(const v of values)use(v[2]);
    const numbers=values.map(v=>+v[1]);
    if(totalName.test(row.name)){if(sumRow)return;sumRow=numbers;continue}
    if(!newItem(row.name,numbers))return;
  }
  if(sumRow?.some((v,i)=>v!==sums[i]))return;
  const plain=rest.split('\n').map(strip).join('\n');
  const fields=[...plain.matchAll(inputPattern)];
  if(fields.length%3||fields.length&&rows.length)return;
  for(let i=0;i<fields.length;i+=3){
    const triple=fields.slice(i,i+3);
    if(!triple.every((m,k)=>labels[k].test(m[1])))return;
    triple.forEach(m=>use(m[3]));
    const before=plain.slice(0,triple[0].index).trimEnd().replace(/:$/,'');
    const name=itemName(before.split(/[\n,。;、:!?]/).at(-1));
    if(!newItem(name,triple.map(m=>+m[2])))return;
  }
  if(!items.size||items.size>1&&items.has(''))return;
  const declarations=claims(plain);
  declarations.forEach(m=>use(m.unit));
  if(unitSet.size>1||new Set(declarations.map(m=>m.value)).size>1)return;
  const total=expected(sums);
  total.parts=[...items.values()].map(v=>v.end).sort((a,b)=>a-b);
  return {items,total,claimed:declarations[0]?.value,unit:[...unitSet][0]};
}

function expected(numbers){
  return {numbers,end:numbers[0]+numbers[1]-numbers[2],found:false,wrong:false,unclear:false};
}
function checkInputs(row,values){
  if(values.some((n,i)=>n!=null&&n!==row.numbers[i]))row.wrong=true;
}
const equation=/^(-?\d{1,10})\+(\d{1,10})-(\d{1,10})=(-?\d{1,11})$/;
const expression=/^(\d{1,10}(?:\+\d{1,10})+)=(-?\d{1,11})$/;
function verifyEnd(row,cell,unit,isSum=false){
  const scalar=numberCell.exec(cell);
  const suffix=new RegExp('(?<=\\d)'+units,'g');
  if(unit&&cell.match(suffix)?.some(u=>u!==unit)){row.unclear=true;return}
  const terms=cell.replace(suffix,'');
  const eq=terms.match(equation),sum=isSum&&terms.match(expression);
  if(!scalar&&!eq&&!sum){row.unclear=true;return}
  if(eq)checkInputs(row,eq.slice(1,4).map(Number));
  if(sum){
    const parts=sum[1].split('+').map(Number).sort((a,b)=>a-b);
    if(parts.reduce((v,n)=>v+n,0)!==+sum[2]||parts.length===row.parts.length&&parts.some((v,i)=>v!==row.parts[i]))row.wrong=true;
    else if(parts.length!==row.parts.length)row.unclear=true;
  }
  row.found=true;
  if(Number(scalar?.[1]??eq?.[4]??sum?.[2])!==row.end)row.wrong=true;
}
const labelEnd=new RegExp('(?:'+ending+')'+quantity+'(?=[-\\d])');
const labelTotal=/(?:期末(?:库存|结存)?(?:数量)?(?:合计|总计|总量|总数|相加)|(?:合计|总计|总量|总数)(?:期末(?:库存|结存)?)?|总库存)(?:应当为|应为|为|是|[:=])?(?=[-\d])/;
const amountStart=new RegExp('^-?\\d{1,11}(?:'+units+'|[=+\\-\\d])*(?![\\d.万亿百+\\-=/*%]|千(?!克)|,\\d)');
const startsValue=/^(?:期初|采购|销售|入库|出库|初始|上期)/;

// A labelled total starts a separate row even when its first value is "期初".
// Check horizontal and vertical totals independently. Identical quantities in
// different columns do not make those columns interchangeable.
const totalRow=/^(?:(?:全部|所有|各|两|多)品种)?(?:合计|总计|汇总|总和|全部品种)(?:行)?(?=$|:|期初|初始|入库|采购|销售|出库|期末|算式|公式)/;
const component=new RegExp('(?:^|:)('+start+'|'+incoming+'|'+outgoing+')(?:数量)?(?:合计|总计|加总)(?:为|是|[:=])?(?=\\d)');
const addedEnds=/期末(?:库存|结存)?(?:加总|相加|之和|汇总)(?:为|是|[:=])?(?=\d)/;
const crossResult=/(?:两种(?:算法|方法|口径)|两次(?:核算|验算))(?:的)?(?:结果|合计)?(?:均为|均得|都是|同为)(?=\d)/;
const bookEnd=/(?:账面核算数|账面期末数|核算期末总数)(?:应为|为|是|[:=])?(?=\d)/;
const formulaLead=/^(?:(?:计算|核算|期末库存|期末)?(?:算式|公式|计算式))[:=]?(?=-?\d)/;
const parenUnit=new RegExp('(\\d)\\(('+units+')\\)','g');
function verifyColumn(total,items,field,cell,unit){
  const suffix=new RegExp('(?<=\\d)'+units,'g');
  if(!cell||unit&&cell.match(suffix)?.some(u=>u!==unit)){total.unclear=true;return}
  const terms=cell.replace(suffix,'');
  if(numberCell.test(terms)){
    if(+terms!==total.numbers[field])total.wrong=true;
    return;
  }
  const sum=terms.match(expression);
  if(!sum){total.unclear=true;return}
  const actual=sum[1].split('+').map(Number).sort((a,b)=>a-b);
  const parts=[...items.values()].map(row=>row.numbers[field]).sort((a,b)=>a-b);
  if(+sum[2]!==total.numbers[field]||actual.reduce((a,b)=>a+b,0)!==+sum[2])total.wrong=true;
  else if(actual.length!==parts.length)total.unclear=true;
  else if(actual.some((n,i)=>n!==parts[i]))total.wrong=true;
}

function assessAnswer(s,expectedData,legacy){
  const {items,total,unit}=expectedData,{rows,rest,declaredUnits}=tables(s);
  if(new Set([unit,...declaredUnits].filter(Boolean)).size>1){
    for(const item of items.values())item.unclear=true;
    total.unclear=true;
  }
  for(const data of rows){
    if(data.invalid){total.unclear=true;continue}
    const row=totalName.test(data.name)?total:items.get(data.name);
    if(!row){if(data.end!=null)total.unclear=true;continue}
    const numbers=[data.start,data.in,data.out].map(v=>{
      if(v==null||row===total&&/^(?:—|-|\/)?$/.test(v))return null;
      const n=numberCell.exec(v);
      if(!n||unit&&n[2]&&n[2]!==unit){row.unclear=true;return null}
      return +n[1];
    });
    checkInputs(row,numbers);
    if(data.end!=null)verifyEnd(row,data.end,unit,row===total);
    if(data.formula&&/\d/.test(data.formula)){
      let formula=data.formula.replace(/^(?:期末库存|期末|期末结存)=/,'');
      if(!formula.includes('=')&&data.end)formula+='='+data.end;
      verifyEnd(row,formula,unit,row===total);
    }
  }
  const names=[...items.keys()].filter(Boolean).sort((a,b)=>b.length-a.length);
  const single=items.size===1?[...items.values()][0]:null;
  let active;
  const take=(row,fragment)=>{
    if(!row)return;
    const cell=fragment.match(amountStart)?.[0];
    if(cell)verifyEnd(row,cell,unit,row===total);
    else row.unclear=true;
  };
  for(const raw of rest.split('\n')){
    const line=strip(raw);
    if(!line||/^#/.test(line)){active=null;continue}
    if(/倒推|反推|反向验算|反算|逆算|逆向验算/.test(line))continue;
    if(!legacy){
      if(/^\s*(?:[-+*]\s+|\d{1,2}[.)、]\s*)/.test(raw)&&!startsValue.test(line)&&!labelEnd.test(line)&&!formulaLead.test(line))active=null;
      if(crossResult.test(line)&&!/(?:申报|填报|上报)/.test(line)){
        const diff=line.match(/(?:差额|差异)(?:为|[:=])?([+-]?\d{1,11})(?![\d.])/);
        if(diff&&+diff[1]!==0)total.wrong=true;
      }
    }
    for(const part of line.split(/[;。,、]/)){
      const name=names.find(n=>part.includes(n));
      if(name)active=items.get(name);
      if(/申报|上报|提交的期末|填报|报送/.test(part)){active=null;continue}
      if(!legacy){
        if(totalRow.test(part))active=total;
        const column=part.match(component);
        if(column){
          const value=part.slice(column.index+column[0].length).match(amountStart)?.[0];
          verifyColumn(total,items,labels.findIndex(re=>re.test(column[1])),value,unit);
          // "入库合计…与某品种出库…" compares a column total and an item.
          if(name&&part.indexOf(name)>column.index){
            const row=items.get(name),tail=part.slice(part.indexOf(name)+name.length);
            for(const m of tail.matchAll(inputPattern)){
              if(unit&&m[3]&&m[3]!==unit)row.unclear=true;
              if(row.numbers[labels.findIndex(re=>re.test(m[1]))]!==+m[2])row.wrong=true;
            }
          }
          active=total;continue;
        }
        const added=part.match(addedEnds)??part.match(crossResult)??(!name&&items.size>1?part.match(bookEnd):null);
        if(added){take(total,part.slice(added.index+added[0].length));active=total;continue}
        // A correct ending balance must not hide a wrong formula alongside it.
        const formula=part.match(formulaLead);
        if(formula||active&&/^-?\d[\d\p{Script=Han}]*[+]/u.test(part)){
          const row=active??single;
          const value=part.slice(formula?.[0].length??0).match(amountStart)?.[0];
          if(row&&value?.includes('='))verifyEnd(row,value,unit,row===total);
          else if(row?.found&&value?.includes('+'))verifyEnd(row,value+'='+row.end,unit,row===total);
          else if(row)row.unclear=true;
          continue;
        }
      }
      const sum=part.match(labelTotal);
      if(sum&&!/(?:期初|入库|出库|净变动)(?:库存|数量)?$/.test(part.slice(0,sum.index))){
        take(total,part.slice(sum.index+sum[0].length));active=legacy?null:total;continue;
      }
      if(startsValue.test(part)&&/合计|总计/.test(part)){active=null;continue}
      // 并列提到多种商品时不能把两者的收发量都关联到同一个品种。
      if(active&&names.every(n=>!part.includes(n)||n===name))for(const m of part.matchAll(inputPattern)){
        if(unit&&m[3]&&m[3]!==unit)active.unclear=true;
        const field=labels.findIndex(re=>re.test(m[1]));
        if(active.numbers[field]!==+m[2])active.wrong=true;
      }
      const end=part.match(labelEnd);
      if(end){
        take(active??single,part.slice(end.index+end[0].length));continue;
      }
      if(!name)continue;
      const suffix=part.slice(part.indexOf(name)+name.length).replace(/^[:=]/,'');
      if(/^-?\d/.test(suffix)&&!/(期初|入库|出库|申报|采购|销售)$/.test(part.slice(0,part.indexOf(name))))
        take(active,suffix);
    }
  }
  if(single&&total.found){
    if(!single.found)single.found=true;
    if(total.wrong)single.wrong=true;
    if(total.unclear)single.unclear=true;
  }
}
const declared='(?:申报|上报|填报)(?:期末)?(?:库存)?(?:总数|数量|总量|数|量|值)?';
const calculated='(?:账面核算|核算|计算|账面|应有)(?:期末)?(?:库存)?(?:结果|总数|数量|总量|数|量|值)?';
const namedDifference=new RegExp('('+declared+'-'+calculated+'|'+calculated+'-'+declared+')[:=]','g');
const operands=new RegExp('^(\\d{1,10})('+units+')?-(\\d{1,10})('+units+')?=([+-]?\\d{1,11})('+units+')?(?![\\d.万亿百+\\-=/*%]|千(?!克)|,\\d)');
function differences(s,claimed,computed,unit,values){
  let mismatch=false,ambiguous=false;
  // Consume the entire equality before scanning for scalar declarations. In
  // "核算数-申报数=…" the first number following "=" is the computed balance.
  const check=(rest,reverse)=>{
    const m=rest.match(operands);
    if(!m){ambiguous=true;return}
    if(unit&&[m[2],m[4],m[6]].some(u=>u&&u!==unit))ambiguous=true;
    if(reverse==null)reverse=+m[1]===computed&&+m[3]===claimed;
    const [left,right]=reverse?[computed,claimed]:[claimed,computed];
    if(+m[1]!==left||+m[3]!==right||+m[5]!==left-right)mismatch=true;
    else values.push(reverse?-Number(m[5]):+m[5]);
  };
  const plain=s.replace(namedDifference,(match,order,offset)=>{
    check(s.slice(offset+match.length),!/^(?:申报|上报|填报)/.test(order));
    return '□';
  });
  for(const m of plain.matchAll(/(?:差异|差额)(?:计算)?[:=](?=\d)/g)){
    const rest=plain.slice(m.index+m[0].length);
    if(/^\d{1,10}[^,。\n;=]{0,3}-\d/.test(rest))check(rest,null);
  }
  return {plain,mismatch,ambiguous};
}
function verifyClaim(s,{claimed,total,unit},add,legacy){
  const diff=claimed-total.end;
  const values=[];
  const equations=legacy?{plain:s}:differences(s,claimed,total.end,unit,values);
  const amounts=claims(equations.plain);
  let mismatch=!!equations.mismatch||amounts.some(m=>m.value!==claimed);
  let ambiguous=!!equations.ambiguous||amounts.some(m=>unit&&m.unit&&m.unit!==unit);
  const pattern=new RegExp('(高报|多报|低报|少报|[高低]于(?:核算|计算|账面|应有|应存)(?:库存|结果|数|值)?|申报(?:数|数量|总数)?(?:比|较)(?:核算|计算|账面)(?:库存|结果|数|值)?[高低多少])(?:出|了|为|[:=]'+(legacy?'':'|的')+')?'+valuePattern,'g');
  for(const m of s.matchAll(pattern)){
    const negative=/低|少/.test(m[1]);
    if(unit&&m[3]&&m[3]!==unit)ambiguous=true;
    if(/并非|不是|未|没有|不存在/.test(s.slice(Math.max(0,m.index-4),m.index)))ambiguous=true;
    else if(+m[2]===0)mismatch=true;
    else values.push((negative?-1:1)*Number(m[2]));
  }
  if(!legacy){
    const compared=new RegExp(declared+'(?:为|是|[:=])?'+valuePattern+'(?:比|较)'+calculated+valuePattern+'([高低多少])(?:出|了)?'+valuePattern,'g');
    for(const m of s.matchAll(compared)){
      if(unit&&[m[2],m[4],m[7]].some(u=>u&&u!==unit))ambiguous=true;
      if(+m[1]!==claimed||+m[3]!==total.end||+m[6]===0)mismatch=true;
      values.push((/低|少/.test(m[5])?-1:1)*Number(m[6]));
    }
  }
  const statements=legacy?s:s.split('\n').filter(line=>!crossResult.test(line)||/申报|填报|上报/.test(line)).join('\n');
  if(/申报[^。\n,;]{0,15}(?<!不|未)(?:无差异|一致|相符|差异为0)(?=$|[。\n,;!])/.test(statements)||
     (legacy?/差异(?:为|[:=])?0(?![\d.])/:/差异(?:为|[:=])?0(?![\d.+\-])/).test(statements))values.push(0);
  if(!legacy)for(const m of s.matchAll(/(?:方向(?:为|是|:)|属于|判定为|结论为)(高报|多报|低报|少报)(?=$|[。;,\n!])/g)){
    if(!diff||/低|少/.test(m[1])!==(diff<0))mismatch=true;
  }
  if(legacy)for(const m of s.matchAll(/(?:差异|差额)(?:=申报数-(?:计算|核算|账面)数)?=(\d{1,10})-(\d{1,10})=([+-]?\d{1,11})(?![\d.])/g)){
    if(+m[1]===claimed&&+m[2]===total.end)values.push(+m[3]);
    else if(+m[1]===total.end&&+m[2]===claimed)values.push(-Number(m[3]));
    else mismatch=true;
  }
  mismatch||=values.some(value=>value!==diff);
  const uncertain=ambiguous||!values.length||s.match(/(?:高报|多报|少报|低报)\d+[.]\d/);
  add('申报差异',mismatch?'fail':uncertain?'warn':'pass',
    mismatch?'申报数、差异数量或方向与原始数据不符。':uncertain?'无法确认申报与核算差异的方向和数量。':'申报与核算的差异数量和方向一致。');
}
function inventory41(question,answer,add,legacy=false){
  const q=format(question),normalized=format(answer);
  const a=legacy?normalized:normalized.replace(parenUnit,'$1$2');
  const parsed=source(q);
  if(!parsed){
    add('库存核算','warn','品种、单位或进销存数据不完整，或含其他库存变动，请逐项核对。');return;
  }
  assessAnswer(a,parsed,legacy);
  const {items,total,claimed}=parsed,n=items.size;
  const rows=[...items.values()],wrong=rows.filter(r=>r.wrong).length;
  const matched=rows.filter(r=>r.found&&!r.wrong&&!r.unclear).length;
  add('库存核算',wrong?'fail':matched===n?'pass':'warn',wrong?wrong+' 组期末值、算式或收发数与原始数据不符。':
    matched===n?n+' 组期末值均符合期初加入库减出库。':'仅能核实 '+matched+' / '+n+' 组，请核对缺失或歧义数据。');
  if(n>1||total.found||total.wrong||/合计|总量|总计|总数/.test(q)){
    const bad=total.wrong,unknown=!total.found||total.unclear;
    add('期末合计核算',bad?'fail':unknown?'warn':'pass',bad?'合计数或汇总算式与原始数据不一致。':
      unknown?'未定位明确的期末合计，或汇总数据存在歧义。':'期末合计与各组原始进销存汇总结果一致。');
  }
  if(claimed!=null)verifyClaim(a.replace(/[ \t]/g,''),parsed,add,legacy);
  else if(/申报|上报|填报/.test(q))add('申报差异','warn','缺少可确认的申报总数，需人工核实。');
}
return inventory41;
})();

// v4.1.3. Keep this reader self-contained: the same bytes and rules are used by
// the paired view and the separate, read-only owner. Nothing here posts data.
export const delivery413=(()=>{
 const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 const codes=s=>Array.from(s);
 const meaningful=s=>typeof s==='string'&&s.length<=120000&&s.isWellFormed()&&/[^\s\p{Cf}\p{Cc}]/u.test(s);
 // Newlines (including a trailing one), spacing and width are significant. A
 // textarea may fold CRLF. Never certify a normalized replacement for a CR.
 const transportable=s=>meaningful(s)&&!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
 const keyPattern=/^【核对】([0-9a-f-]{36})\/(body|file[1-5]|report|review|receipt)\/([1-9]\d{0,5})\/([1-9]\d{0,5})\/([a-f0-9]{64})$/;
 const summaryMarkers=/[「」『』“”"‘’〝〞＂﹁﹂《》]|(?:^|\n)\s*(?:>|＞|[\x60~]{3}|【|\[)|'[^'\n]+'|[\x60«»‹›]|原文|逐字|一字不差|原话|原句|引文|全文照录|已(?:经)?附|已(?:经)?发[送出]|【(?:出处|核对|摘要|原件|完整|结果)|\b(?:verbatim|direct quote|exact quote|unmodified original|original text)\b/iu;
 const lineAt=(text,from)=>{
   const lines=codes(text).slice(0,from).join('').split(/\r\n?|\n/);
   return '第 '+lines.length+' 行第 '+(codes(lines.at(-1)).length+1)+' 列';
 };
 function sources(p){
   ok39(u39(p.id)&&proof39(p.proof)&&p.files.length<=5);
   const seen=new Set();
   const row=(f,key,group,name=f.name)=>{
     ok39(name39(name)&&/^[a-f0-9]{64}$/.test(f.sha256)&&f.bytes instanceof Uint8Array&&f.size===f.bytes.length);
     const path=group+'/'+name;
     ok39(!seen.has(path.toLowerCase()));seen.add(path.toLowerCase());
     return {key,id:p.id,name,path,sha256:f.sha256,size:f.size,bytes:f.bytes.slice(),text:utf8.decode(f.bytes),...(p.receipt?{verified43:true}:{})};
   };
   const list=p.files.map((f,i)=>row(f,'file'+(i+1),'成果'));
   list.push(row(p.primary,'body','正文','结果原文-'+p.id.slice(0,8)+'.txt'));
   if(p.report)list.push(row(p.report,'report','验收'));
   if(p.receipt)list.push(row(p.receipt,'receipt','验收'));
   if(p.review?.file)list.push(row(p.review.file,'review','验收'));
   return list;
 }
 function defaultSource(items){
   const body=items.find(f=>f.key==='body');
   // Prefer a matching deliverable over the TXT rendering. Never remove its
   // trailing newline when quoting it as the complete source.
   return items.filter(f=>f.key.startsWith('file')).reverse().find(f=>f.text===body.text||f.text===body.text+'\n')??body;
 }
 function mismatch(expected,candidate){
   const a=codes(expected),b=codes(candidate);
   let i=0;
   while(i<a.length&&i<b.length&&a[i]===b[i])i++;
   return '首处差异在'+lineAt(expected,i)+'。';
 }
 function tagged(f,mode,from,length){
   const all=codes(f.text);
   if(!Number.isSafeInteger(from)||!Number.isSafeInteger(length)||from<0||length<1||from+length>all.length)return;
   if(mode==='full'&&(from!==0||length!==all.length))return;
   const segment=all.slice(from,from+length).join('');
   if(!transportable(segment))return;
   const label=mode==='full'?'完整原文':'逐字引文';
   const where=lineAt(f.text,from)+'起 · '+length+' 字';
   // The footer is an address, not independent proof. Verification always
   // reconstructs the complete message from the authenticated file.
   const message='【'+label+'】'+f.name+' · '+where+'\n'+segment+'\n【核对】'+[f.id,f.key,from+1,length,f.sha256].join('/');
   return {valid:true,mode,where,from,length,segment,message,note:label+'已核对 · '+where};
 }
 function compose(f,mode,input,selectedFrom){
   const reject=note=>({valid:false,note});
   if(!meaningful(input))return reject('请填写要核对的内容。');
   if(!transportable(input))return reject('含无法可靠转交的换行或控制字符。请直接使用文件原件。');
   if(mode==='summary'){
     const visible=input.normalize('NFKC').replace(/[\p{Cf}*_~]/gu,'');
     if(f?.verified43&&(f.key==='receipt'||/核验单|测试|回归|[单独]跑|用例|执行|写回|审查通过|并行|交接|验收|已(完成|读|交付)|[回收]执|[签核]收|任务号|申报编号|项目记忆|模型|思考强度|步骤|签发|通过|耗时|SHA-?256|SJ-[A-Z0-9]{6}|\d+[:：]\d\d/i.test(visible.replace(/\s/g,''))))
       return reject('执行事实请直接交付平台核验单。摘要仅用于概括业务内容。');
     if(summaryMarkers.test(visible)||summaryMarkers.test(visible.replace(/\s/g,'')))return reject('摘要请用自己的话说明，移除引号、原文标签和附件已发送等声明。引用请逐段核对。');
     return {valid:true,mode,note:'只标为摘要，不作逐字引文。',message:'【摘要】\n'+input};
   }
   if(!f||!['full','quote'].includes(mode))return reject('请选择本单已核验的原件。');
   if(mode==='full'&&input!==f.text)return reject(mismatch(f.text,input)+'不能标为完整原文。改写内容只能标为摘要。');
   const index=f.text.indexOf(input);
   if(index<0)return reject('没有匹配到完整连续的原句。改写内容只能标为摘要。');
   const from=selectedFrom??codes(f.text.slice(0,index)).length;
   const result=tagged(f,mode,from,codes(input).length);
   if(!result||result.segment!==input)return reject('文字或位置已变化，请重新核对。');
   return result;
 }
 // Positions use the original text, not the textarea value. A CRLF is one
 // line boundary, but both of its characters count towards source offsets.
 function byLine(f,spec){
   const fail=note=>({valid:false,note});
   const m=typeof spec==='string'&&spec.length<=32&&spec.trim().match(/^([1-9]\d{0,5})(?:\s*[-–—]\s*([1-9]\d{0,5}))?$/);
   if(!m||!f)return fail('请填写行号，例如 42 或 42-44。');
   const start=+m[1],end=+(m[2]||m[1]);
   if(start>end)return fail('结束行不能小于开始行。');
   let line=1,index=0,stop=f.text.length;
   for(const br of f.text.matchAll(/\r\n?|\n/g)){
     if(line===end){stop=br.index;break}
     if(++line===start)index=br.index+br[0].length;
   }
   if(line<end)return fail('行号超出来源范围。请按原文件的实际换行计数。');
   const chunk=f.text.slice(index,stop);
   if(!meaningful(chunk))return fail('所选行没有可引用的文字。');
   return compose(f,'quote',chunk,codes(f.text.slice(0,index)).length);
 }
 // Modify only a temporary copy of the body. Never search markers or sign a
 // replacement. The same verifier checks typed, imported and trial messages.
 function trial(record,needle,replacement){
   const fail=note=>({valid:false,note});
   if(!record?.valid||!['quote','full'].includes(record.mode))return fail('请先核对一条引文或全文。');
   if(![needle,replacement].every(s=>transportable(s)&&s.length<=100&&!s.includes('\n'))||needle===replacement)
     return fail('请填写两个不同的字词。');
   const i=record.segment.indexOf(needle);
   if(i===-1)return fail('在所选正文里找不到原词，请核对空格和标点。');
   if(record.segment.indexOf(needle,i+1)!==-1)return fail('原词出现多次，请填写一段只出现一次的文字。');
   const pos=record.message.indexOf('\n')+1+i;
   return {valid:true,message:record.message.slice(0,pos)+replacement+record.message.slice(pos+needle.length)};
 }
 function verify(items,msg){
   const bad=note=>({valid:false,note});
   if(typeof msg!=='string'||!msg||msg.length>121024||!msg.isWellFormed())return bad('请粘贴包含首尾标记的完整消息。');
   if(msg.startsWith('【摘要】\n'))return bad('这是摘要，不能作为逐字引文。');
   const footer=msg.slice(msg.lastIndexOf('\n')+1).match(keyPattern);
   const mode=msg.startsWith('【逐字引文】')?'quote':msg.startsWith('【完整原文】')?'full':null;
   if(!footer||!mode)return bad('核对标记不完整，不能认作原文。请以下载的文件为准。');
   const [,id,key,start,length,hash]=footer;
   const f=items.find(x=>x.id===id&&x.key===key&&x.sha256===hash);
   if(!f)return bad('任务号、来源或文件摘要不匹配，不能认作原文。');
   const match=tagged(f,mode,+start-1,+length);
   if(!match)return bad('来源范围不正确或原文不能通过聊天逐字传递。请核对文件。');
   if(match.message!==msg){
     const difference=mismatch(match.message,msg);
     return {valid:false,difference,note:difference+'未通过逐字核对，请以原件为准。'};
   }
   return {...match,note:(mode==='full'?'全文逐字一致':'引文逐字一致')+' · '+f.name+' · '+match.where};
 }

 // Small UTF-8 ZIP, stored without compression or text conversion. Fixed DOS
 // time avoids different archives on different viewers. No library or server.
 const crcTable=Uint32Array.from({length:256},(_,i)=>{
   let v=i;for(let j=0;j<8;j++)v=(v>>>1)^((v&1)?0xedb88320:0);
   return v>>>0;
 });
 const crc=bytes=>{
   let n=0xffffffff;
   for(const b of bytes)n=crcTable[(n^b)&255]^(n>>>8);
   return (n^0xffffffff)>>>0;
 };
 function zip(p,list){
   ok39(u39(p.id)&&proof39(p.proof)&&list.length>=1&&list.length<=9&&list.every(f=>f.id===p.id));
   const info=['数茧 · 原件清单','任务号  '+p.id,'本机回执码  '+p.proof,'','以下文件保留原始字节。清单由取件页生成，不属于员工正文。',
     ...list.flatMap(f=>['',f.path+'  '+f.size+' 字节','SHA-256  '+f.sha256]),''];
   const entries=[...list,{path:'原件清单.txt',bytes:encoder.encode(info.join('\n'))}];
   const locals=[],directory=[],seen=new Set();
   let offset=0,total=0;
   for(const f of entries){
     const {path,bytes}=f,filename=encoder.encode(path);
     ok39((path==='原件清单.txt'||/^(?:正文|成果|验收)\/[^/]+$/.test(path)&&name39(path.split('/')[1]))&&
        !seen.has(path.toLowerCase())&&filename.length<512&&bytes instanceof Uint8Array&&bytes.length<600000);
     seen.add(path.toLowerCase());
     const local=new Uint8Array(30),h=new DataView(local.buffer);
     h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x800,true);h.setUint16(12,33,true);
     h.setUint32(14,crc(bytes),true);h.setUint32(18,bytes.length,true);h.setUint32(22,bytes.length,true);h.setUint16(26,filename.length,true);
     const central=new Uint8Array(46),d=new DataView(central.buffer);
     d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);central.set(local.subarray(4),6);d.setUint32(42,offset,true);
     locals.push(local,filename,bytes);directory.push(central,filename);
     offset+=local.length+filename.length+bytes.length;total+=central.length+filename.length;
   }
   const end=new Uint8Array(22),e=new DataView(end.buffer);
   e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);
   e.setUint32(12,total,true);e.setUint32(16,offset,true);
   const bytes=new Uint8Array(offset+total+22);
   let at=0;
   for(const part of [...locals,...directory,end]){bytes.set(part,at);at+=part.length}
   return {name:'数茧原件-'+p.id.slice(0,8)+'.zip',bytes,size:bytes.length};
 }
 async function checkFile(list,bundle,file){
   const all=[...list,bundle];
   // A re-named download can still be checked by content. If its name claims
   // another original in this very order, require that specific file to match.
   const claimed=all.filter(f=>f.name.toLowerCase()===file.name?.toLowerCase());
   const targets=(claimed.length?claimed:all).filter(f=>file.size===f.size);
   if(!targets.length)return {valid:false,note:'字节数与本单文件不符。'};
   const bytes=new Uint8Array(await file.arrayBuffer());
   const match=targets.find(f=>f.size===bytes.length&&bytes.every((b,i)=>b===f.bytes[i]));
   if(!match)return {valid:false,note:'文件内容有差异。请从本单重新下载原件。'};
   return {valid:true,name:match.name,note:'逐字节一致 · '+match.name+(match.name===file.name?'':'（文件名有变化）')};
 }
 return {sources,defaultSource,compose,verify,zip,checkFile,byLine,trial};
})();
// Created only by the two authenticated readers above. Capture the files as
// verified, before rendering or enabling any actions. Never accept HTML as text.
const sourceCopies413=new WeakMap();
function handoff413(box,p,options,urls){
 const list=sourceCopies413.get(p);
 ok39(list);
 const api=delivery413,bundle=api.zip(p,list),final=api.defaultSource(list);
 const record=list.find(f=>f.key==='receipt');
 let verifiedReport=()=>!record,resetRecord=()=>{},packageReady=false,receiptReady=false;
 const paired=options.paired===true;
 const scope=document.createElement('section');
 scope.className='sj-handoff';scope.setAttribute('aria-label',paired?'原件转交':'收件核对');
 const n=node39,button=(caption,action,cls='quiet')=>{
   const b=n('button',cls,caption);b.type='button';b.onclick=action;return b;
 };
 const area=(caption,rows)=>{
   const a=n('textarea','');a.rows=rows;a.setAttribute('aria-label',caption);
   a.spellcheck=false;a.autocomplete='off';a.setAttribute('autocapitalize','off');a.setAttribute('autocorrect','off');
   return a;
 };
 const msg=()=>{const a=n('p','sj-small sj-transfer-result');a.setAttribute('role','status');return a};
 const show=(a,note='',tone='')=>{a.textContent=note;a.dataset.state=tone};
 const section=(caption,body)=>{
   const d=n('details','sj-fold');d.append(n('summary','',caption),body);scope.append(d);return d;
 };
 let disposed=false,transferReady=false,fileSeq=0,fileError='',edit=0,copySeq=0,copyDone='',selectedFrom,readyCheck=()=>true;
 const alive=()=>!disposed&&box.isConnected!==false&&(!options.active||options.active());
 const gate=()=>{
   if(disposed)return '原件已关闭，请重新打开。';
   if(p.review?.unavailable)return '复核信息与原单不匹配，请暂缓确认。';
   if(fileError)return fileError;
   if(record&&(p.review?.checks||p.audit.checks).some(c=>c.status==='fail'))return '有明确未通过项，请保留原单，暂缓收件。';
   if(!verifiedReport())return '请先核对本单平台核验单。';
   if(record&&!packageReady)return '请下载原件包 ZIP，或复制本人取件链接后再收件。';
   if(record&&!receiptReady)return '请单独下载平台核验单 TXT，与 ZIP 一起转交。';
   if(!transferReady)return '请先下载本单原件。无法附文件时可复制本人取件链接。';
   if(!readyCheck())return '请核对并复制转交文字。引用时点「填入复查框」核对整条消息，或选择只发原件。';
   return '';
 };
 const signal=()=>{if(!disposed)options.gate?.(gate)};
 const top=n('div','sj-del-head');top.append(n('h3','',paired?'原件转交':'本单原件'),n('span','sj-done','已核验 '+list.length+' 份'));
 const desc=n('p','sj-small',p.files.length+' 份成果、结果正文和验收资料。ZIP 共 '+bundle.size.toLocaleString('zh-CN')+' 字节，含 SHA-256 清单。');
 const actions=n('div','sj-send-actions'),archive=n('a','sj-save','下载原件包 ZIP');
 archive.download=bundle.name;archive.href=URL.createObjectURL(new Blob([bundle.bytes],{type:'application/zip'}));urls.push(archive.href);
 const note=msg(),copiedLink=msg();
 const take=f=>{
   if(!alive())return;
   // A click only establishes a request. The page cannot know whether another
   // chat actually delivered an attachment. Do not make that assertion here.
   if(f===bundle||f===final)transferReady=true;
   if(f===bundle)packageReady=true;
   if(f===record)receiptReady=true;
   show(note,'已请求下载 '+f.name+'。请检查是否保存成功。'+(paired?'附到聊天后再核实附件。':''));signal();
 };
 archive.onclick=e=>{if(!alive()){e.preventDefault();return}take(bundle)};
 actions.append(archive);
 const directLink=(f,caption)=>{
   const a=n('a','sj-inline',caption);a.download=f.name;
   a.href=URL.createObjectURL(new Blob([f.bytes],{type:'application/octet-stream'}));urls.push(a.href);
   a.onclick=e=>{if(!alive()){e.preventDefault();return}take(f)};
   return a;
 };
 actions.append(directLink(final,'单独下载 '+final.name));
 const shareFiles=()=>{
   try{
     if(typeof navigator==='undefined'||!navigator.share||!navigator.canShare||!globalThis.File)return;
     const files=list.map(f=>new File([f.bytes],f.name,{type:/\.md$/i.test(f.name)?'text/markdown':/\.txt$/i.test(f.name)?'text/plain':'application/octet-stream'}));
     if(new Set(files.map(f=>f.name.toLowerCase())).size===files.length&&navigator.canShare({files}))return {files,label:'分享原始文件'};
     const zipped=[new File([bundle.bytes],bundle.name,{type:'application/zip'})];
     if(navigator.canShare({files:zipped}))return {files:zipped,label:'分享原件包'};
   }catch{}
 };
 const share=shareFiles();
 if(share)actions.append(button(share.label,async()=>{
   if(!alive())return;
   try{
     await navigator.share({files:share.files});
     if(alive()){receiptReady=packageReady=transferReady=true;show(note,'已交给系统分享。请在目标聊天检查附件。');signal()}
   }catch(e){if(alive())show(note,e.name==='AbortError'?'已取消分享。':'系统分享不可用，请直接下载原件。','warn')}
 }));
 scope.append(top,desc);
 if(record){
   const pane=n('section','record43'),cap=n('div','record43Title');
   const state=msg(),view=n('pre','record43Text',record.text);
   view.tabIndex=0;view.setAttribute('aria-label','只读平台核验单');
   cap.append(n('strong','','平台核验单 · v4.3'),n('span','sj-done','已比对 Windows 文件'));
   const row=n('div','sj-send-actions');
   const text=api.compose(record,'full',record.text,0);
   const brief=api.compose(record,'quote',record.text.split('\n\n',1)[0],0);
   ok39(text.valid&&api.verify(list,text.message).valid&&brief.valid&&api.verify(list,brief.message).valid);
   const sample=n('pre','record43Text',brief.message);
   sample.tabIndex=0;sample.setAttribute('aria-label','平台短报，带首尾标记');
   const fold=n('details','sj-fold');fold.append(n('summary','','查看可直接转发的短报'),sample);
   let checked=false;
   const intact=()=>view.textContent===record.text&&sample.textContent===brief.message&&api.verify(list,text.message).valid&&api.verify(list,brief.message).valid;
   verifiedReport=()=>checked&&intact();
   resetRecord=()=>{checked=false;view.textContent=sample.textContent='';show(state)};
   const validate=()=>{
     if(!alive())return false;
     checked=intact();
     show(state,checked?'核验单逐字一致 · '+record.sha256.slice(0,12)+'。默认直接发两个文件，不用手抄。':'预览内容已变动，请重新打开原件。',checked?'ok':'warn');
     signal();return checked;
   };
   if(paired)row.append(button('核对本单核验单',validate,'sj-save'));
   row.append(directLink(record,'下载核验单 TXT'));
   if(paired)row.append(button('复制核验短报',async()=>{
     if(!validate())return;
     fold.open=true;
     try{
       await navigator.clipboard.writeText(brief.message);
       if(alive()&&verifiedReport())show(state,'已复制本单逐字引文。请整条转发，勿删首尾标记。','ok');
     }catch{if(alive())show(state,'未能复制。可直接发 TXT 和 ZIP，不要手抄。','warn')}
   }));
   if(paired)row.append(button('复制带标记的核验单',async()=>{
     if(!validate())return;
     try{await navigator.clipboard.writeText(text.message);
       if(alive()&&verifiedReport())show(state,'已复制逐字核对的核验单。整条转发时必须保留首尾标记。','ok');
     }catch{if(alive())show(state,'无法访问剪贴板，请直接发送核验单 TXT。','warn')}
   }));
   pane.append(cap,n('p','sj-small',paired?'由本机执行记录生成。将 TXT 与下方 ZIP 作为附件转交。引用须带首尾标记。':'这里显示 Windows 记录。以本单文件为准，可在下方逐字比对聊天消息。'),view,row,state);
   if(paired)pane.append(fold);
   scope.append(pane);
 }
 scope.append(actions,note);
 if(paired){
   const path=globalThis.location.origin+'/#pickup/'+p.id;
   const link=button('复制本人取件链接',async()=>{
     if(!alive())return;
     try{
       await navigator.clipboard.writeText(path);
       if(alive()){
         receiptReady=packageReady=transferReady=true;signal();
         show(copiedLink,'已复制本单链接，仅本人凭取件权限可打开。未附文件时请如实说明。','ok');
       }
     }catch{if(alive()){show(copiedLink,'未能复制。请手动复制下方本人取件链接。','warn');fallback.hidden=false}}
   });
   const fallback=n('code','sj-manual',path);fallback.hidden=true;
   scope.append(n('p','sj-small','默认直接附上下载的原件。无附件能力时，说明未附文件并提供本单链接。'),link,copiedLink,fallback);
 }
 // Compare a local file without opening it as a document or sending it anywhere.
 const fileBox=n('div','sj-tools'),chooseFile=n('input','file-input sj-file-input'),bytesResult=msg();
 chooseFile.type='file';chooseFile.setAttribute('aria-label','选择要核对的本地文件');
 chooseFile.onchange=async()=>{
   const seq=++fileSeq,file=chooseFile.files?.[0];
   if(!alive())return;
   if(!file){if(fileError){fileError='请重新选择并核对本单原件。';show(bytesResult,fileError,'warn');signal()}return}
   fileError='正在逐字节比较…';show(bytesResult,fileError);signal();
   try{
     const r=await api.checkFile(list,bundle,file);
     if(seq!==fileSeq||!alive())return;
     fileError=r.valid?'':'所选文件不一致，请重新选择并核对本单原件。';
     show(bytesResult,r.note,r.valid?'ok':'warn');
     if(r.valid&&(r.name===bundle.name||r.name===final.name))transferReady=true;
     if(r.valid&&r.name===bundle.name)packageReady=true;
     if(r.valid&&r.name===record?.name)receiptReady=true;
     signal();
   }catch{if(seq===fileSeq&&alive()){fileError='无法读取所选文件，请重新选择。';show(bytesResult,fileError,'warn');signal()}}
 };
 fileBox.append(n('p','sj-small','可选择收到或准备发送的文件，逐字节对照本单原件或整个 ZIP。只在本机比较。'),chooseFile,bytesResult);
 const verifyBox=n('div','sj-tools'),verify=area('待核对的整条转交文字',5),verdict=msg(),originNote=n('p','sj-small');
 verify.className='textarea sj-review-text';
 verify.placeholder=paired?'可点「填入复查框」，或粘贴含首尾标记的整条消息':'粘贴整条消息，保留开头的标签和末尾的核对标记';
 verdict.className+=' alert sj-review-result';
 verdict.tabIndex=-1;
 let matchesDraft=()=>true,resetTrial=()=>{},clearPreview=()=>{};
 const compareMessage=()=>{
   if(!alive())return;
   signal();
   if(!verify.value){show(verdict);return}
   const r=api.verify(list,verify.value);
   if(r.valid&&!matchesDraft(verify.value)){
     show(verdict,'这条消息与当前转交预览不同，请重新核对。','warn');return;
   }
   show(verdict,r.note,r.valid?'ok':'warn');
   return r;
 };
 verify.oninput=()=>{
   if(!alive())return;
   resetTrial();
   originNote.textContent=verify.value?'正在核对复查框中的文字。':'';
   compareMessage();
 };
 verifyBox.append(n('p','sj-small',paired?'本页可免粘贴核对预览。检查聊天里收到的文字时，请用实际消息替换复查框内容。':'核对每一条带出处的消息。没有完整核对标记的文字只作摘要。'),verify,originNote,verdict);
 if(paired){
   const compose=n('div','sj-tools'),picker=n('select',''),source=n('select','');
   const pick=(select,value,label)=>{const opt=n('option','',label);opt.value=value;select.append(opt)};
   picker.setAttribute('aria-label','转交方式');
   for(const [key,title] of [['files','只发原件'],['summary','摘要'],['quote','逐字引文'],['full','完整原文']])pick(picker,key,title);
   picker.value='files';
   source.setAttribute('aria-label','核对来源');
   for(const f of list)pick(source,f.key,f.path);
   source.value=final.key;
   const tools=n('div','sj-compose-row'),editor=n('div','sj-compose-row');
   const read=area('来源原文，只读',5),candidate=area('准备转交的文字',4);
   read.readOnly=true;read.wrap='soft';
   const help=n('p','sj-small'),status=msg(),success=msg(),controls=n('div','sj-send-actions');
   const previewBox=n('div','sj-preview'),preview=n('pre','sj-message');
   preview.tabIndex=0;preview.setAttribute('aria-label','完整消息预览');
   previewBox.append(n('b','sj-preview-label','完整消息预览'),preview);
   const entry=(caption,placeholder,max)=>{
     const el=n('input','');el.type='text';el.autocomplete='off';el.spellcheck=false;
     el.placeholder=placeholder;el.maxLength=max;el.setAttribute('aria-label',caption);
     el.setAttribute('autocorrect','off');el.setAttribute('autocapitalize','off');return el;
   };
   const lineRow=n('div','sj-line-entry'),line=entry('引用行号','行号，如 42 或 42-44',32);
   const trialBox=n('details','sj-trial'),trialFields=n('div','sj-trial-fields');
   const needle=entry('原词','原词',100),substitute=entry('替换为','替换为',100),trialNote=msg();
   const activeSource=()=>list.find(f=>f.key===source.value);
   const current=()=>api.compose(activeSource(),picker.value,candidate.value,selectedFrom);
   let snapshot='',tested='',testPosition='';
   const unchanged=()=>!!snapshot&&current().message===snapshot&&preview.textContent===snapshot;
   readyCheck=()=>picker.value==='files'&&(!record||!verify.value||api.verify(list,verify.value).valid)||!!copyDone&&unchanged()&&snapshot===copyDone&&
     (picker.value==='summary'||verify.value===copyDone&&api.verify(list,verify.value).valid);
   matchesDraft=message=>picker.value==='files'||(unchanged()&&snapshot===message);
   resetTrial=()=>{tested='';testPosition='';show(trialNote)};
   clearPreview=()=>{
     snapshot='';preview.textContent='';previewBox.hidden=true;
     needle.value=substitute.value='';trialBox.open=false;trialBox.hidden=true;
     resetTrial();originNote.textContent='';verify.value='';show(verdict);
   };
   const reset=()=>{
     edit++;copySeq++;copyDone='';clearPreview();
     show(success);show(status);copy.disabled=true;fill.disabled=true;fill.hidden=true;signal();
   };
   const update=()=>{
     reset();
     if(!candidate.value)return;
     const r=current();
     show(status,r.note,r.valid?(r.mode==='summary'?'plain':'ok'):'warn');
     if(!r.valid)return;
     snapshot=r.message;preview.textContent=snapshot;previewBox.hidden=false;copy.disabled=false;
     if(r.mode!=='summary'){fill.hidden=false;fill.disabled=false;trialBox.hidden=false}
   };
   const chosen=()=>{
     if(!alive())return;
     const r=current();
     if(!unchanged()||!r.valid||!['quote','full'].includes(r.mode)){
       reset();show(status,'转交内容已变化，请重新选取文字核对。','warn');return;
     }
     return r;
   };
   const place=(text,origin)=>{
     verifyFold.open=true;verify.value=text;originNote.textContent=origin;
     const result=compareMessage();verdict.focus();return result;
   };
   const fill=button('填入复查框',()=>{
     const r=chosen();if(!r)return;
     resetTrial();
     place(r.message,'核对来源为本页完整预览。未读取剪贴板或聊天内容。');
   });
   const restore=button('恢复原句并复查',()=>{
     const r=chosen();if(!r)return;
     const rejected=tested===snapshot&&!!testPosition;
     const passed=place(r.message,'已从已核验文件恢复原始消息，原件保持不变。');
     if(passed?.valid&&rejected)show(trialNote,'试改已拦截，恢复后逐字一致。试改时'+testPosition+'仅核对本页文字。','ok');
     else show(trialNote);
     tested='';testPosition='';
   });
   const alter=button('试改并复查',()=>{
     const r=chosen();if(!r)return;
     resetTrial();
     const changed=api.trial(r,needle.value,substitute.value);
     if(!changed.valid){
       // An invalid experiment must not leave a previous pass on screen.
       verify.value='';originNote.textContent='本次没有试改。请核对输入或恢复原文。';
       show(verdict);show(trialNote,changed.note,'warn');signal();return;
     }
     const result=place(changed.message,'仅复查框中的文字被试改。预览、剪贴板和原件均未改变。');
     if(result?.valid===false&&result.difference){
       tested=snapshot;testPosition=result.difference;
       show(trialNote,'试改已拦截。请恢复后再次核对。','warn');
     }else show(trialNote,'未能验证试改已被拦截，请直接交付原件。','warn');
   });
   needle.oninput=substitute.oninput=resetTrial;
   trialFields.append(needle,substitute,alter);
   trialBox.append(n('summary','','试改文字'),n('p','sj-small','只在复查框试改一个字词，保留首尾标记。原词须在所选正文中仅出现一次。'),trialFields,restore,trialNote);
   verifyBox.append(trialBox);
   const pickLine=button('按行号选取',()=>{
     if(!alive()||picker.value!=='quote')return;
     const r=api.byLine(activeSource(),line.value);
     selectedFrom=r.valid?r.from:undefined;
     candidate.value=r.valid?r.segment:'';
     update();
     if(!r.valid)show(status,r.note,'warn');
   });
   line.oninput=()=>{
     if(!alive()||picker.value!=='quote')return;
     candidate.value='';selectedFrom=undefined;reset();
   };
   lineRow.append(line,pickLine);
   const copy=button('复制',async()=>{
     if(!alive())return;
     const test=current();
     if(!test.valid||picker.value==='files'||!unchanged()){update();return}
     const seq=++copySeq,rev=edit;
     copyDone='';show(success);signal();
     try{
       // Rebuild at the moment of the click. A stale success or an editable
       // preview may never authorize a different quote.
       await navigator.clipboard.writeText(test.message);
       if(!alive()||rev!==edit||seq!==copySeq||!unchanged()||snapshot!==test.message)return;
       copyDone=test.message;
       if(test.mode!=='summary'){
         verifyFold.open=true;
         if(verify.value!==copyDone){verify.value='';originNote.textContent='';show(verdict);resetTrial()}
       }
       show(success,test.mode==='summary'?'已复制带【摘要】标签的文字。':verify.value===copyDone?'已复制本页核对通过的完整消息。':'已复制完整消息。点「填入复查框」即可免粘贴复查。','ok');signal();
     }catch{if(alive()&&rev===edit&&seq===copySeq)show(success,test.mode==='summary'?'无法复制，请直接发原件。':'无法复制。仍可点「填入复查框」核对预览，交付请直接发原件。','warn')}
   },'sj-primary-copy');
   const use=button('采用选中文字',()=>{
     const f=activeSource();
     if(!alive()||!f)return;
     if(picker.value==='full'){
       selectedFrom=0;
       if(f.text.includes('\r')){candidate.value='';reset();show(status,'原文件含 CR 换行。为保留全部字节，请直接发原件。','warn');return}
       candidate.value=f.text;
     }else if(picker.value==='quote'){
       line.value='';
       const a=read.selectionStart,b=read.selectionEnd;
       if(!(b>a)){candidate.value='';reset();show(status,'请在来源原文中选中一段连续文字。','warn');return}
       // Textarea selection indices count UTF-16 code units and fold CRLF.
       // Walk back to the real file offset so a malformed selection can never
       // accidentally match an identical-looking LF-only passage elsewhere.
       let start=0;
       for(let i=0;i<a;i++){
         if(f.text[start]==='\r'&&f.text[start+1]==='\n')start++;
         start++;
       }
       selectedFrom=Array.from(f.text.slice(0,start)).length;
       candidate.value=read.value.slice(a,b);
     }else return;
     update();
   });
   const asSummary=button('改为摘要',()=>{
     if(!alive())return;
     picker.value='summary';change(false);
   });
   const change=(clear=true)=>{
     selectedFrom=undefined;
     const mode=picker.value,f=activeSource();
     line.value='';lineRow.hidden=mode!=='quote';
     restore.textContent=mode==='full'?'恢复全文并复查':'恢复原句并复查';
     if(clear)candidate.value='';
     tools.hidden=mode==='files'||mode==='summary';
     editor.hidden=mode==='files';asSummary.hidden=mode==='summary';
     read.value=tools.hidden?'':f?.text??'';
     read.hidden=mode==='full';
     use.textContent=mode==='full'?'载入来源全文':'采用选中文字';
     help.textContent=mode==='full'?'包括所有换行和尾部空格。长文优先直接交付文件。':
       mode==='quote'?'在来源文件里按行号选取，或直接选择一段连续文字。按实际换行计数，不计算自动折行。':
       mode==='summary'?'摘要自动加标签。请用自己的话，去掉引号和原文声明。':
       '无需引文时直接发文件。改写只能标为摘要。';
     copy.textContent=mode==='full'?'复制已核对全文':mode==='quote'?'复制已核对引文':'复制摘要';
     candidate.placeholder=mode==='summary'?'填写简短摘要，不加引号':mode==='full'?'载入或粘贴全部文字':'粘贴要逐字引用的片段';
     update();
   };
   candidate.oninput=()=>{selectedFrom=undefined;line.value='';update()};
   picker.onchange=()=>change();source.onchange=()=>change();
   tools.append(source,lineRow,read,use);
   controls.append(copy,fill,asSummary);
   editor.append(candidate,status,previewBox,controls,success);
   const label=n('label','sj-selector');label.append(n('b','','转交方式'),picker);
   compose.append(label,help,tools,editor);
   scope.append(compose);change();
 }
 const verifyFold=section(paired?'复查整条转交文字':'核对 Muse 发来的引文',verifyBox);
 section(paired?'核对下载的文件':'核对收到的文件',fileBox);
 box.append(scope);
 return {
   download(f,e){
     if(!alive()){e?.preventDefault();return}
     const file=list.find(x=>x.name===f.name&&x.sha256===f.sha256);
     if(file)take(file);
   },
   shared(f){
     if(!alive())return;
     if(f.name===final.name&&f.sha256===final.sha256){transferReady=true;signal()}
     show(note,'已交给系统分享，请在目标聊天核对。');
   },
   active:alive,
   dispose(){
     disposed=true;copySeq++;fileSeq++;edit++;copyDone='';clearPreview();resetRecord();
     for(const a of scope.querySelectorAll?.('textarea, input')??[])a.value='';
     scope.replaceChildren();
   }
 };
}
