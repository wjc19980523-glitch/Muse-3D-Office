// No browsers, graphics drivers, model calls or local account needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeAgent,makeBuddy,makeDossier} from '../relay/public/crew.js';
import {exchange,observedPass} from '../relay/public/space.js';
import {Box3,Vector3} from '../relay/public/three.js';
const members=['gpt','gemini','codex','workbuddy'];
const stage=(i,rev)=>({members,completed:i,stage:members[i],revisionRound:rev});

test('交接信号只取连续且可确认的步骤，首次进入、轮询重复、跨单切换和断线不补演',()=>{
  assert.equal(observedPass(null,stage(1)),undefined);
  assert.equal(observedPass(stage(1),stage(1)),undefined);
  assert.equal(observedPass(stage(0),stage(2)),undefined);
  assert.equal(observedPass(stage(2),stage(0)),undefined);
  assert.equal(observedPass(stage(0),{...stage(1),stage:'codex'}),undefined);
  assert.equal(observedPass(stage(0),{...stage(1),members:members.slice(0,3)}),undefined);
  assert.equal(observedPass(stage(3),null),undefined);
  assert.equal(observedPass(stage(3),null,{issue:'workbuddy'}),undefined);
  assert.equal(observedPass(stage(3),null,{delivered:'alien'}),undefined);
  assert.deepEqual(observedPass(stage(0),stage(1)),[3,4]);
  assert.deepEqual(observedPass(stage(1),stage(2)),[4,1]);
  assert.deepEqual(observedPass(stage(2),stage(3)),[1,2]);
  assert.deepEqual(observedPass(stage(3),null,{delivered:'workbuddy'}),[2,0]);
  assert.deepEqual(observedPass(null,null,{delivered:'codex'}),[1,0]);
});

test('仅收到明确退回信号时展示退稿，重新起草后再去复审',()=>{
  assert.equal(observedPass(stage(1),stage(0)),undefined);
  assert.equal(observedPass(stage(2),stage(1,1)),undefined);
  assert.deepEqual(observedPass(stage(1),stage(0,1)),[4,3]);
  assert.deepEqual(observedPass(stage(0,1),stage(1,1)),[3,4]);
});

test('30 种换座组合沿过道行走并回到原座位，双方朝向与交接点对齐',()=>{
  const homes=Array.from({length:6},(_,n)=>exchange(n,(n+1)%6).sample(0).actors[0].pos);
  for(let a=0;a<6;a++)for(let b=0;b<6;b++){
    if(a===b)continue;
    const path=exchange(a,b);
    const end=path.sample(path.duration-1e-6);
    assert.ok(path.duration<10);
    assert.equal(path.sample(path.duration),null);
    assert.ok(end.actors[0].pos.distanceTo(homes[a])<.001);
    assert.ok(end.actors[1].pos.distanceTo(homes[b])<.001);
    const m=path.sample(path.duration*.5);
    for(const {pos,facing,grip} of m.actors){
      const center=new Vector3(Math.sin(facing)*.667,.991,Math.cos(facing)*.667).add(pos);
      assert.ok(center.distanceTo(m.position)<.002);
      assert.equal(grip,1);
    }
    assert.ok(m.position.distanceTo(path.sample(path.duration*.5-.001).position)<.001);
    for(let i=1;i<=100;i++){
      const {actors,position}=path.sample(i*path.duration/101);
      assert.ok(actors[0].pos.distanceTo(actors[1].pos)>1.27);
      assert.ok(position.toArray().every(Number.isFinite));
      for(const {pos} of actors){
        for(let j=0;j<6;j++){
          const home=homes[j];
          if(j!==a&&j!==b)assert.ok(pos.distanceTo(home)>.91);
          if(j<4)assert.ok(Math.abs(pos.x-home.x)>1.41||Math.abs(pos.z-home.z-.84)>.56);
        }
        assert.ok(Math.hypot(pos.x-4.41,pos.z-1.723)>1.31);
      }
    }
  }
});
test('全体骨骼、翻页和文件光点均可在无 WebGL 的环境中演算与复位',()=>{
  const folder=makeDossier();
  assert.equal(folder.glint.parent,folder.root);
  const {sample,duration}=exchange(1,4);
  for(const id of ['gpt','gemini','codex','muse','buddy']){
    const {root,update}=id==='buddy'?makeBuddy():makeAgent(id);
    const knee=root.getObjectByName('Knee');
    const stamp=root.getObjectByName(id==='buddy'?'Turning page':'Annotated page');
    let visible=false,walked=false;
    for(let n=0;n<90;n++){
      update(n/10,'work');
      visible||=!!stamp?.visible;
    }
    if(id!=='codex')assert.ok(visible,id);
    for(let t=0;t<duration;t+=.125){
      const {actors}=sample(t);
      update(t+9,'idle',actors[0]);
      walked||=Math.abs(knee.rotation.x)>1;
      const bounds=new Box3().setFromObject(root);
      assert.ok([...bounds.min,...bounds.max].every(Number.isFinite));
    }
    assert.ok(walked);
    update(0,'offline');
    assert.ok(Math.abs(knee.rotation.x)<.001);
  }
});

test('真实场景时钟 · 收起交稿、退回、快速切换、断线、减少动态效果均可安全复位',async(t)=>{
  const {start}=await import('../relay/public/space.js');
  let scene,now=0,scheduled,reduce,callback;
  const nodes=new Map();
  const by=id=>{
    if(!nodes.has(id))nodes.set(id,{
      id,clientWidth:390,clientHeight:443,offsetWidth:82,offsetHeight:26,
      hidden:false,style:{},dataset:{},classList:{toggle(){},add(){},remove(){}},
      querySelector:()=>({}),addEventListener(){},getContext:()=>({drawImage(){}}),setAttribute(){}
    });
    return nodes.get(id);
  };
  class MockRenderer{
    shadowMap={};
    setPixelRatio(){}
    setSize(){}
    render(s){scene=s;s.updateMatrixWorld(true)}
  }
  class Observer{observe(){}}
  const query={matches:false,addEventListener(_,f){reduce=f}};
  const mock={window:{devicePixelRatio:2,addEventListener(){}},innerWidth:390,
    requestAnimationFrame(fn){scheduled=fn;return 10},performance:{now:()=>now},matchMedia:()=>query,
    document:{body:{classList:{contains:()=>false}},getElementById:by,addEventListener(){}},ResizeObserver:Observer,IntersectionObserver:Observer,
    setTimeout(f){callback=f},clearTimeout(){}
  };
  for(const [k,value] of Object.entries(mock)){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value,configurable:true});
    t.after(()=>descriptor?Object.defineProperty(globalThis,k,descriptor):delete globalThis[k]);
  }
  const {sync,leave}=start(()=>{},MockRenderer);
  const tick=ms=>{const fn=scheduled;scheduled=null;now+=ms;fn(now)};
  const modes={muse:'work',gpt:'idle',codex:'idle',gemini:'idle',buddy:'idle'};
  const doc=scene.getObjectByName('交接文件').parent;
  const chair=scene.getObjectByName('会客椅'),home=chair.position.clone();
  const gpt=scene.getObjectByName('GPT'),desk=gpt.position.clone();
  sync(modes,stage(0));tick(110);
  assert.equal(doc.visible,false);
  sync(modes,stage(1));tick(1100);
  assert.equal(doc.visible,true);
  assert.ok(home.distanceTo(chair.position)>.6);
  sync(modes,stage(0,1));tick(2600);
  assert.match(by('tips').textContent,/退回修改/);
  assert.ok(desk.distanceTo(gpt.position)>.2);
  sync({muse:'offline'},null);tick(120);
  assert.equal(doc.visible,false);
  assert.ok(desk.equals(gpt.position)&&home.equals(chair.position));
  sync(modes,stage(2));tick(100);
  sync(modes,stage(3));tick(600);
  assert.equal(doc.visible,true);
  query.matches=true;reduce();tick(130);
  assert.equal(doc.visible,false);
  assert.equal(scheduled,null);
  sync(modes,stage(0));tick(150);
  sync(modes,stage(1));tick(150);
  assert.equal(doc.visible,false);
  query.matches=false;reduce();tick(85);
  sync(modes,null,{issue:'gemini'});tick(115);
  assert.equal(doc.visible,false);
  assert.equal(typeof callback,'function');
  callback();tick(90);
  sync(modes,stage(3));tick(100);
  sync(modes,null,{delivered:'workbuddy'});tick(1200);
  assert.equal(doc.visible,true);
  assert.match(by('tips').textContent,/WorkBuddy 交接 → Muse/);
  tick(13300);
  assert.equal(doc.visible,false);
  leave();
});
