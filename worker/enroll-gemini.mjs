import {createInterface} from 'node:readline/promises';
import {store} from './store.mjs';
import {home} from './process.mjs';
import {geminiClient} from './gemini.mjs';
let db,rl;
try{
  if(process.platform!=='win32'||!process.stdin.isTTY||!process.stdout.isTTY)throw Error();
  db=await store(home);
  const pair=db.get('grant');
  if(!pair||pair.until<=Date.now())throw Error();
  rl=createInterface({input:process.stdin,output:process.stdout});
  const choice=await rl.question('允许当前配对使用这台电脑的 Gemini 免费额度处理文字和团队分工，输入 YES 确认，输入 OFF 停用。');
  if(choice==='YES'){
    await geminiClient(db).enroll(pair.pairId,AbortSignal.timeout(95000));
    console.log('已核对账号、型号与额度。重新启动工作台即可。');
  }else if(choice==='OFF'){db.set('geminiGrant',null);console.log('已停用。');}
}catch{console.error('请先配对并退出工作台，再检查官方登录、模型和免费额度。');process.exitCode=1}
finally{rl?.close();db?.close()}
