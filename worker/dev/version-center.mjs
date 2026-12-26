// 仅由本机 Windows 版本中心调用。无 URL、远程命令、任意路径或后台监听。
import {join} from 'node:path';
import {listProjects} from './project.mjs';
import {inspectLocal,restoreTo} from './journal.mjs';
import {timeCN} from '../store.mjs';
import {compact} from './scope.mjs';
export async function center(home,[action,alias,head,target,...tail]){
 if(tail.length)throw Error('参数不合规');
 const projects=listProjects(home);
 if(action==='list'&&!alias)return {aliases:projects.map(p=>p.alias)};
 if(!projects.some(p=>p.alias===alias))throw Error('未找到登记项目');
 if(action==='read'&&!head){
   const {versions,files,publishing}=await inspectLocal(home,alias);
   const keep=versions.filter(v=>v.state==='active');
   const uncertain=versions.some(v=>v.state==='restoring')||publishing;
   return {alias,files,uncertain,versions:keep.map(v=>({id:v.id,title:timeCN(v.at)+'    '+v.id.slice(0,8)+'    '+v.tests+' 项测试',
      objective:compact(v.objective,175),changes:v.changes.map(e=>e.name)}))};
 }
 if(action==='apply'&&head&&target){
   const result=await restoreTo(home,alias,head,target,()=>true);
   return {changed:result.changed.length,backup:result.backup,count:result.count};
 }
 throw Error('版本操作无效');
}
if(import.meta.main){
 try{
   if(process.platform!=='win32'||process.env.SHUJIAN_VERSION_UI!=='owner')throw Error('请在本机打开版本中心');
   delete process.env.SHUJIAN_VERSION_UI;
   console.log(JSON.stringify(await center(join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost'),process.argv.slice(2))));
 }catch(e){
   console.log(JSON.stringify({error:/^[\p{Script=Han}，、。]{2,88}$/u.test(e.message)?e.message:'未能完成，请核对任务、版本和本机目录'}));process.exitCode=1;
 }
}
