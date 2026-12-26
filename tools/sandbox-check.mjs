import {runSandbox} from '../worker/dev/sandbox.mjs';
for(const name of ['python3','node','git']){
  const result=await runSandbox({files:[],argv:[name,'--version']});
  if(result.code!==0){
    console.error('未能在断网沙箱内运行 '+name+'，请检查 WSL Ubuntu、bubblewrap 与系统策略。');
    process.exit(1);
  }
  console.log(name+'  '+result.output.trim());
}
console.log('项目开发沙箱检查通过。');
