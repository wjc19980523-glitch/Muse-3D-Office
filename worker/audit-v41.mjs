// 仅核对可定位的定量约束，不从中间稿补答案。检查结果不附原始标签、原句或路径。
const digits='零一二三四五六七八九十';
const ordinal=s=>s==='两'?2:Number(s)||digits.indexOf(s);
const format=s=>s.normalize('NFKC').replaceAll('−','-').replace(/\*\*|__|\x60/g,'').replace(/\r/g,'');
export function checkSuggestions41(head,text,add){
  const query=format(head).replace(/[ \t]/g,'');
  const count='(至少|不少于|不低于)?(?<![0-9十百])([1-9][0-9]?|[一二两三四五六七八九十])(?:条|个|项)';
  const subject='(?:库存)?(?:管理)?(?:改进|优化)?建议';
  const numbering='(?:(?:连续|按顺序|逐条|带有|带)?编号)?的?';
  const req=query.match(new RegExp(count+numbering+subject))??query.match(new RegExp(subject+':?'+count));
  if(!req){
    if(/(?:编号.{0,10}建议|建议.{0,12}编号)/.test(query))add('建议连续编号','warn','未定位建议数量要求，请核对编号和内容。');
    return;
  }
  const minimum=!!req[1],need=ordinal(req[2]);
  const lines=format(text).split('\n').map(s=>s.trim());
  const title=lines.findIndex(s=>s.length<=70&&/^(?:#{1,6}\s*)?(?:(?:第?[一二三四五六七八九十\d]+[、.)章节]\s*)|(?:\([一二三四五六七八九十\d]+\)\s*))?[^。；;!?]{0,24}建议(?:$|[ :（(])/.test(s));
  const num=/^(?:#{1,6}\s*|[-*+]\s+)?\(?(\d{1,2}|[一二三四五六七八九十])[.)、]\s*\S/;
  const items=[];
  if(title>=0)for(const line of lines.slice(title+1)){
    if(!line)continue;
    if(/^(?:#{1,6}\s*)?(?:[一二三四五六七八九十\d]+[、.]\s*)?(?:最终|复核|审查|核算)?(?:复核结论|结论|总结|声明|附录|注意事项|假设)/.test(line))break;
    const m=line.match(num);
    if(m)items.push(ordinal(m[1]));
    else if(/^#|^第.+[章节]/.test(line))break;
  }
  if(!items.length){add('建议连续编号','warn','未识别到独立的编号建议清单，请核对。');return}
  const ordered=items.every((value,i)=>value===i+1);
  const ok=ordered&&(minimum?items.length>=need:items.length===need);
  add('建议连续编号',ok?'pass':'fail','识别到 '+items.length+' 项，要求'+(minimum?'至少':'')+' '+need+' 项。'+
      (ordered?'编号从 1 起连续。':'编号未从 1 起连续排列，请检查跳号或重复。'));
}

export {inventory41} from '../relay/public/secure.mjs';
