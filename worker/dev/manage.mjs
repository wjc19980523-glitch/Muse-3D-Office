import fs from 'node:fs';
import {join,isAbsolute,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {spawn} from 'node:child_process';
import {listProjects,registerProject,unregisterProject} from './project.mjs';

const aliasOK=a=>/^[a-z][a-z0-9-]{0,31}$/.test(a);
const plain=s=>typeof s==='string'&&!/[\u0000-\u001F\u007F-\u009F\p{Bidi_Control}\u2028\u2029"]/u.test(s);
function checkedDirectory(path){
  if(!plain(path)||!isAbsolute(path)||/^[/\\]{2}/.test(path)||resolve(path)===resolve(path,'..'))throw Error();
  const st=fs.lstatSync(path);
  if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(path)!==path)throw Error();
  return path;
}
function openExplorer(path){
  return new Promise((resolve,reject)=>{
    const child=spawn(join(process.env.SystemRoot,'explorer.exe'),[path],
      {shell:false,windowsHide:true,stdio:'ignore',detached:true});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve()});
  });
}
const warning=[
  '只登记可信、非敏感的项目，请先自行备份。不要登记系统目录、工作台、账户数据或含有密钥的项目。',
  '授权持续有效，重启后仍保留，直至你在本机取消登记。配对手机可按别名派单，读取项目中符合条件的源码和文本。',
  '任务可将相关源码交给 Codex 处理，在隔离副本中运行命令和测试。通过检查后可覆盖原文件、新建文件，不会逐次询问。',
  '修改前的原文件保存在本机备份目录。项目管理窗口不接收远端命令，也不会执行项目代码。'
];
// 菜单与终端分离，便于仅使用临时目录和模拟输入验证登记与撤销。
export async function manageProjects(home,{ask,tell,show}){
  const list=()=>{
    const rows=listProjects(home);
    if(!rows.length)tell('尚未登记项目。');
    for(const [index,item] of rows.entries()){
      tell((index+1)+'  '+item.alias+'    '+(plain(item.folder)?item.folder:'目录名称异常，请取消登记'));
    }
    return rows;
  };
  const select=async()=>{
    const rows=list();
    if(!rows.length)return;
    const number=await ask('输入项目序号，直接回车返回  ');
    if(!number)return;
    if(!/^[1-9]\d*$/.test(number)||!rows[Number(number)-1]){tell('没有对应的项目。');return}
    return rows[Number(number)-1];
  };
  tell('数茧 · 本机开发项目管理');
  warning.forEach(line=>tell(line));
  for(;;){
    tell('\n1 查看登记项目    2 打开项目目录    3 打开备份目录\n4 登记已有项目    5 取消登记        6 查看版本与检查点\n7 回退最新版本    0 退出');
    const option=await ask('请选择  ');
    if(option==='0'||option==null)return;
    try{
      if(option==='1'){list();continue}
      if(option==='2'||option==='5'){
        const row=await select();
        if(!row)continue;
        if(option==='5'){
          tell('即将取消 '+row.alias+' 的长期授权。保留项目文件和既有备份。');
          if(await ask('手动输入“确认”取消登记，其他输入返回  ')!=='确认'){tell('未取消登记。');continue}
        }
        if(!listProjects(home).some(x=>x.alias===row.alias&&x.folder===row.folder)){
          tell('登记已变化，请重新选择。');continue;
        }
        if(option==='2')await show(checkedDirectory(row.folder));
        else tell(unregisterProject(home,row.alias)?'已取消登记。':'项目已被取消登记。');
        continue;
      }
      if(option==='6'||option==='7'){
        const row=await select();
        if(!row)continue;
        const {inspectLocal,localRollback}=await import('./journal.mjs');
        const {files,versions,pending}=await inspectLocal(home,row.alias);
        tell('已索引 '+files+' 个合格文件。以下为当前配对和登记下的版本。');
        for(const v of versions)tell(v.id+'    '+({active:'已交付',reverted:'已回退',restoring:'回退待核对'}[v.state]||'待核对')+'    '+v.changes.length+' 个文件    '+v.tests+' 项测试');
        for(const p of pending){
          tell('检查点 '+p.id+' · '+p.phase+' · '+p.done+'/'+(p.total||'待定')+' · '+p.issue);
          if(p.reason)tell('测试 '+p.reason+'    '+p.tests.join('、'));
        }
        if(option==='6')continue;
        const head=versions.find(v=>v.state!=='reverted');
        if(!head||head.state!=='active'){tell('没有可回退的有效版本。');continue}
        tell('回退前请等待完成所有任务，然后退出接单托盘。回退后需重新启动工作台。');
        try{
          const result=await localRollback(home,row.alias,head.id,async({id,changes,backup})=>{
            tell('即将恢复以下文件。该版本新增文件会从项目移到备份，任何文件已被另行修改都会停止。');
            tell(changes.join('\n'));tell('回退前备份 '+backup);
            return (await ask('核对后输入完整版本号 '+id+' 确认，直接回车取消  '))===id;
          });
          tell(result?'已回退。当前版本留存于 '+result.backup:'未确认，没有改动。');
        }catch{tell('未能完成回退。请先退出接单托盘，核对项目文件、备份和版本状态，不要强制覆盖。')}
        continue;
      }
      if(option==='3'){
        const backup=join(checkedDirectory(home),'project-backups');
        if(!fs.lstatSync(backup,{throwIfNoEntry:false}))fs.mkdirSync(backup,{mode:0o700});
        await show(checkedDirectory(backup));continue;
      }
      if(option==='4'){
        const alias=(await ask('输入别名，以小写字母开头，最多 32 位，仅限小写字母、数字和短横线  ')).trim();
        if(!aliasOK(alias)){tell('别名格式不符合要求，未登记。');continue}
        if(listProjects(home).some(row=>row.alias===alias)){tell('该别名已登记。需要更换目录时，请先取消原登记。');continue}
        const folder=(await ask('粘贴已有项目文件夹的本机绝对路径  ')).trim().replace(/^"([^"]+)"$/,'$1');
        if(!plain(folder)||!isAbsolute(folder)||/^[/\\]{2}/.test(folder)){tell('请提供本机绝对路径，未登记。');continue}
        tell('\n请核对本次长期读写授权');
        tell('项目别名    '+alias);
        tell('项目目录    '+folder);
        warning.forEach(line=>tell(line));
        const confirmation=await ask('手动输入“允许”或“确认”才会登记，其他输入返回  ');
        if(!['允许','确认'].includes(confirmation)){tell('未登记。');continue}
        registerProject(home,alias,folder);
        tell('已登记 '+alias+'。手机派单时使用这个别名。');
        continue;
      }
      tell('请输入菜单中的数字。');
    }catch(error){
      if(error.name==='AbortError')return;
      tell('操作未完成。请核对别名、已有目录、读写权限和保护范围，勿使用链接或系统目录。');
    }
  }
}
async function main(){
  if(process.platform!=='win32'||process.env.SHUJIAN_PROJECT_CONSOLE!=='local'||!process.stdin.isTTY||
     !process.stdout.isTTY||process.argv.length!==2)throw Error();
  delete process.env.SHUJIAN_PROJECT_CONSOLE;
  const home=checkedDirectory(join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost'));
  const rl=createInterface({input:process.stdin,output:process.stdout,terminal:true});
  const controller=new AbortController();
  rl.on('SIGINT',()=>rl.close());
  rl.once('close',()=>controller.abort());
  try{
    await manageProjects(home,{ask:q=>rl.question(q,{signal:controller.signal}),tell:line=>console.log(line),show:openExplorer});
  }finally{rl.close()}
}
if(import.meta.main)main().catch(error=>{
  if(error.name==='AbortError')return;
  console.error('请由普通用户双击“管理开发项目.cmd”，并确认本地工作台已初始化。');
  process.exitCode=1;
});
