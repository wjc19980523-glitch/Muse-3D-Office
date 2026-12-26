import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {identity,environment,cliArgs,exchange,resultText} from '../worker/buddy-cli.mjs';
const generated={type:'personal',userId:'synthetic-personal-cn'};
const correct=identity(generated);
const ready={type:'system',subtype:'init',tools:[],mcp_servers:[],model:'glm-5.4',apiKeySource:'copilot.tencent.com',permissionMode:'dontAsk'};
const assistant={type:'assistant',message:{model:'glm-5.4',content:[{type:'text',text:'文档内容'}]}};
const result={type:'result',subtype:'success',is_error:false,num_turns:3,total_cost_usd:0,modelUsage:{'glm-5.4':{contextWindow:1000000}},permission_denials:[],result:'文档内容'};
function make(account=generated,messages=[ready,{type:'system',subtype:'status'},{type:'system',subtype:'usage_update'},assistant,result],init={}){
 const requests=[];
 const fake={spawn:(node,args,{shell,windowsHide})=>{
   assert.equal(shell,false);assert.equal(windowsHide,true);assert.ok(!args.some(s=>s.includes('模拟资料')));
   const c=Object.assign(new EventEmitter(),{exitCode:null,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
   const write=j=>c.stdout.write(JSON.stringify(j)+'\n');
   const close=()=>{if(c.exitCode!==null)return;c.stdout.end();c.stderr.end();c.exitCode=0;c.emit('close',0)};
   c.kill=()=>setImmediate(close);
   c.stdin.on('data',d=>{
     const m=JSON.parse(d);requests.push(m);
     setImmediate(()=>{
       if(m.type==='control_request'){
         write({type:'control_response',response:{request_id:m.request_id,subtype:'success',
          response:{models:[{id:'glm-5.4'}],currentModelId:'glm-5.4',account,...init}}});
       }else for(const item of messages)write(item);
       if(c.stdin.writableEnded)setImmediate(close);
     });
   });
   return c;
 },env:{},bin:'simulated',cwd:'nothing'};
 const run=(opts={})=>exchange({payload:'模拟资料',accountKey:correct,authorize:async()=>true,...opts},fake);
 return {fake,requests,run};
}
test('个人 CLI 只接受个人登录，不继承外部 API、代理、插件、工具或命令参数',()=>{
 for(const a of [null,{}, {email:' '},{userId:'unverified'},{...generated,type:'enterprise'},{...generated,organizationId:'x'}, {...generated,apiKeySource:'env'}, {...generated,isEnterprise:true}])
   assert.equal(identity(a),null);
 assert.notEqual(identity({...generated,userId:'other'}),correct);
 const env=environment('private',{SystemRoot:'C:\\Windows',OPENAI_API_KEY:'unused',CODEBUDDY_API_KEY:'unused',CODEBUDDY_BASE_URL:'unused',NODE_OPTIONS:'unused',HTTPS_PROXY:'unused',ANTHROPIC_AUTH_TOKEN:'unused'});
 assert.ok(!Object.values(env).includes('unused'));assert.equal(env.CODEBUDDY_CONFIG_DIR,'private');
 const args=cliArgs(),opt=k=>args[args.indexOf(k)+1];
 assert.ok(args.includes('--tools=')&&args.includes('--setting-sources='));
 const deny=JSON.parse(opt('--settings')).permissions.deny;
 assert.deepEqual(opt('--disallowedTools').split(','),deny);
 for(const id of ['Read','Bash','PowerShell','Write','WebSearch','ComputerUse'])assert.ok(deny.includes(id));assert.equal(opt('--max-turns'),'1');
 assert.equal(opt('--permission-mode'),'dontAsk');assert.equal(opt('--model'),'glm-5.4');
 assert.equal(opt('--effort'),'max');assert.equal(opt('--context-window'),'1m');
 assert.deepEqual(JSON.parse(opt('--mcp-config')),{mcpServers:{}});
 assert.ok(args.includes('--no-session-persistence')&&args.includes('--strict-mcp-config'));
 assert.ok(!args.includes('-y')&&!args.includes('--dangerously-skip-permissions'));
});
test('控制握手未登录、换人或撤销时，零条用户消息',async()=>{
 const probe=make(null);
 assert.equal(await exchange({},probe.fake),null);
 assert.equal(probe.requests.length,1);
 for(const account of [null,{},generated,{...generated,userId:'other'}]){
   const {run,requests}=make(account);
   await assert.rejects(run({authorize:async()=>false}));
   assert.equal(requests.length,1);assert.equal(requests[0].request.subtype,'initialize');
 }
});
test('WorkBuddy 在发送前拦截模型切换、缺少目录项及已知的思考降档',async()=>{
 for(const init of [{currentModelId:'hy4.1-flash'},{models:[]},{effort:'high'},{reasoning_effort:'xhigh'}]){
   const {run,requests}=make(generated,undefined,init);
   await assert.rejects(run());assert.equal(requests.length,1);assert.equal(requests[0].request.subtype,'initialize');
 }
});
test('WorkBuddy 回执只提取真实 token 统计和明确报告的思考档，不从窗口或费用推算',async()=>{
 let receipt;
 const read=async events=>make(generated,events).run({onReceipt:r=>{receipt=r}});
 await read([ready,assistant,result]);
 assert.equal(receipt.usage,null);
 assert.equal(receipt.reportedEffort,null);
 await read([ready,assistant,{...result,usage:{input_tokens:21,output_tokens:9,private:'不可见'}}]);
 assert.deepEqual(receipt.usage,{input_tokens:21,output_tokens:9,total_tokens:null});
 assert.ok(!JSON.stringify(receipt).includes('不可见'));
 await read([{...ready,reasoningEffort:'max'},assistant,{...result,modelUsage:{'glm-5.4':{
   contextWindow:1000000,inputTokens:37,outputTokens:9,totalTokens:46,private:'不可见'}}}]);
 assert.equal(receipt.reportedEffort,'max');
 assert.deepEqual(receipt.usage,{input_tokens:37,output_tokens:9,total_tokens:46});
 assert.ok(!JSON.stringify(receipt).includes('不可见'));
});
test('同一进程只提交一次，严格校验单轮终态',async()=>{
 const {run,requests}=make();
 let receipt;
 assert.equal(await run({onReceipt:m=>receipt=m}),'文档内容');
 assert.equal(receipt.model,'glm-5.4');assert.equal(receipt.effort,'max');assert.equal(receipt.contextWindow,'1m');
 assert.equal(receipt.reportedWindow,1000000);
 for(const contextWindow of [undefined,null,300000,'1000000'])assert.throws(()=>resultText({...result,modelUsage:{'glm-5.4':{contextWindow}}}));assert.equal(requests.length,2);
 assert.equal(requests[1].message.content,'模拟资料');
 for(const changes of [{num_turns:4},{total_cost_usd:0.01},{usage:{server_tool_use:{web:1}}},{is_error:true},{subtype:'failure'},{result:' '},{permission_denials:[{}]}]){
    assert.throws(()=>resultText({...result,...changes}));
 }
});
test('未授权工具、混入控制请求、重复答复、缺失终态一律停止',async()=>{
 await assert.rejects(make(generated,[{...ready,tools:['Read','Write','WebSearch','PowerShell']},assistant,result]).run());
 for(const event of [{...ready,tools:['UnreviewedTool']},{...ready,apiKeySource:'other'},{...ready,permissionMode:'auto'},{type:'system',subtype:'init',model:'hy4.1-flash-paid'},{type:'control_request'},
    {type:'assistant',message:{content:[{type:'tool_use'}]}},result]){
   await assert.rejects(make(generated,[event,result]).run());
 }
 for(const event of [{type:'assistant',message:{model:'hy4.1-flash-paid',content:[]}},{...result,modelUsage:{'hy4.1-flash-paid':{}}},{type:'assistant',message:{content:[{type:'tool_use'}]}}]){
   await assert.rejects(make(generated,[ready,event]).run());
 }
 await assert.rejects(make(generated,[ready,assistant,result,result]).run());
 for(const wrong of [{model:'hy4.1-flash-free'},{model:'glm-5.4-other'},{effort:'high'},{reasoning_effort:'low'}]){
   await assert.rejects(make(generated,[ready,{...assistant,message:{...assistant.message,...wrong}},result]).run());
 }
 await assert.rejects(make(generated,[ready,assistant,{...result,modelUsage:{'hy4.1-flash-paid':{}}}]).run());
 await assert.rejects(make(generated,[result]).run());await assert.rejects(make(generated,[]).run());
});
