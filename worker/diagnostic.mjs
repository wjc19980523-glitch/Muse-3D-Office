// 0.179 在启动提示上新增 severity。仅允许旧格式或显式 warning，
// 两者仍须逐字匹配已核对的模板且位于 turn.started 之前。
import {createHash} from 'node:crypto';
const closed="Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.";
const unstable="Under-development features enabled: skip_host_skill_discovery. Under-development features are incomplete and may behave unpredictably. To suppress this warning, set `suppress_unstable_features_warning = true` in ";
const removed=new Set(['js_repl','plugin_hooks','remote_control'].map(k=>'The `'+k+'` feature has been removed.'));
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
const keys=(v,expected)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===expected;
const safeWords=new Set('warning unavailable disabled fail closed enabled experimental code mode host tools cannot unknown workspace read only model permission sandbox feature configuration deprecated removed network approval thread session fallback direct shell setup windows tool runtime support refused error account usage billing login provider policy'.split(' '));
function outline(m){
  // Positive vocabulary, never a substring of an unknown path, URL or identifier.
  const words=m.split(/\s+/).slice(0,64).map(w=>w.toLowerCase()).map(w=>safeWords.has(w)?w:'…');
  return words.filter((v,i)=>v!=='…'||words[i-1]!=='…').join(' ').slice(0,180)||'无可显示关键词';
}
export function classifyStartup(event,{locked,position,repeated}){
  const i=event.item,m=i?.message;
  const valid=keys(event,'item,type')&&event.type==='item.completed'&&(keys(i,'id,message,type')||
    keys(i,'id,message,severity,type')&&i.severity==='warning')&&i.type==='error'&&
    typeof i.id==='string'&&/^item_\d{1,8}$/.test(i.id)&&typeof m==='string'&&m.length<=8192&&m.trim().length>0;
  let deny='',kind='unrecognized',category='未知提示',summary='',normalized=typeof m==='string'&&m.length<=8192?m:'';
  if(!valid)deny='启动提示结构异常';
  else if(repeated)deny='启动提示编号重复';
  else if(m===closed){
    kind='code_mode_host_disabled_closed';category='Code Mode 按配置保持关闭';
    summary='运行主机已禁用，Code Mode 保持关闭，无直接工具回退。';
    if(!locked)deny='工具禁用设置与提示不符';
  }else if(m.startsWith(unstable)&&/^[a-z]:[\\/][^<>:"|?*\r\n]{1,1024}[\\/]config\.toml\.$/i.test(m.slice(unstable.length))){
    kind='skip_host_skill_discovery';category='实验功能提示';
    summary='已开启跳过宿主技能发现的实验选项，配置路径已隐藏。';
    normalized=unstable+'[LOCAL_CONFIG].';
  }else if(removed.has(m)){
    kind='removed_feature';category='弃用提示';summary='已移除的旧功能配置项。';
  }else if(/model\s+rerout|redirected to|switched (?:to|from)|fall(?:ing)?[ -]?back|alternative model|provider override|login method|API[ _-]?key|out of credits|usage limit|billing|rate limit|will be charged|sandbox (?:is )?(?:disabled|unavailable)|bypass[-_ ](?:sandbox|approvals)|(?:safety|security) (?:disabled|downgrade)|unauthorized|permission denied|authentication failed|invalid credentials|policy violation|insufficient quota|改道|额外付费|切换模型/i.test(m)){
    kind='sensitive_change';category='需核对的运行变化';deny='启动事件提示模型、权限、身份或计费变化';
  }else deny='未识别的启动提示';
  // Unknown messages can later be compared against an offline reproduction.
  // Only a one-way digest and an allow-listed outline leave this function.
  return {deny,category,entry:{position,kind,accepted:!deny,category,
    summary:summary||(valid?outline(m):'字段或类型不合规'),characters:typeof m==='string'?m.length:null,
    fingerprint:normalized?hash(normalized):null}};
}
