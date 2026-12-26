import * as T from './three.js';
import {makeAgent,makeBuddy,makeDossier} from './crew.js';
import {makeRoom} from './room.js';
const $=id=>document.getElementById(id);
const vec=(...p)=>new T.Vector3(...p);
const clamp=T.MathUtils.clamp, PI=Math.PI;
const names=['muse','codex','buddy','gpt','gemini'];
// Reserve a turning lane between worktables and a clear route around the café.
const seats=[[-2.32,-2.08],[1.25,-2.08],[-2.32,.68],[1.25,.68],
 ...[4.521,2.15].map(a=>[4.41+1.332*Math.cos(a),1.723+1.332*Math.sin(a),PI*1.5-a])];

const title=['Muse 队长','Codex','WorkBuddy','GPT','Gemini'];
const indexOf=id=>names.indexOf(id==='workbuddy'?'buddy':id);
const smooth=(v,a,b)=>{const k=clamp((v-a)/(b-a),0,1);return k*k*(3-2*k)};
const turn=(a,b,x)=>a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*x;
const poseAt=seat=>vec(seats[seat][0],0,seats[seat][1]);
const heading=(a,b)=>Math.atan2(b.x-a.x,b.z-a.z);

// A visitor can see a transition only if two adjacent positions were observed.
// No synthetic hops for late joins, skipped stages, reconnections or timeouts.
export function observedPass(prev,live,result){
  // Only the authenticated running → done transition emits delivered. A
  // single employee job has no public stages but can still return a file.
  if(!live&&indexOf(result?.delivered)>0)return [indexOf(result.delivered),0];
  if(!prev||!live||!Array.isArray(prev.members)||!Array.isArray(live.members)||prev.members.join()!==live.members.join())return;
  const diff=live.completed-prev.completed;
  if(diff!==1&&!(diff===-1&&live.revisionRound===1&&prev.stage==='gemini'&&live.stage==='gpt'))return;
  if(prev.members[prev.completed]!==prev.stage||live.members[live.completed]!==live.stage)return;
  const a=indexOf(prev.stage),b=indexOf(live.stage);
  if(a>0&&b>0&&a!==b)return [a,b];
}

// Fixed passages keep walking feet out of furniture even after a seat swap.
// Neighbours exchange in their own row. Across rows the centre aisle is used,
// with the open rug as the meeting place for people coming from the café.
function route(start,other){
  const x=-.535,sign=start%2?1:-1,front=start>1,home=poseAt(start);
  const path=[home];
  const point=(x,z)=>path.push(vec(x,0,z));
  if(start<4&&other<4){
    if(front===(other>1))point(x+sign*.667,home.z-.117);
    else{
      point(x+sign*.435,home.z-.108);
      point(x,home.z+(front?-.342:.162));
      point(x,-.707+(front?.667:-.667));
    }
  }else if(start===4&&other===5||start===5&&other===4){
    if(start===4){point(3.165,.342);point(3.042,1.82)}
    else point(3.042,3.154);
  }else if(start<4){
    point(x+sign*.394,home.z-.074);
    point(x,home.z+.258);
    point(x,2.26);
    point(x,3.04);
  }else{
    if(start===4){point(3.22,.298);point(3.043,.72);point(3.043,1.89);point(2.617,2.672)}
    point(1.84,3.04);
    point(.799,3.04);
  }
  const curve=new T.CatmullRomCurve3(path);
  return {curve,d:curve.getLength(),home:seats[start][2]??.23,end:path.at(-1)};
}
export function exchange(a,b){
  const tracks=[route(a,b),route(b,a)];
  const meeting=Math.max(...tracks.map(t=>t.d))/2.14+.84;
  const duration=2*meeting+1.22;
  function sample(t){
    if(t<0||t>=duration)return null;
    const delta=t-duration*.5,back=delta>0,clock=Math.min(t,duration-t);
    const pass=smooth(Math.abs(delta),.65,.16),rise=smooth(clock,0,.41);
    const actors=tracks.map(({curve,d,home,end},i)=>{
      const reach=heading(end,tracks[1-i].end);
      const span=d/2.14+.334;
      const u=clamp((clock-meeting+span)/span,0,1);
      const ramp=.166;
      // Constant stride through the aisle, with a short acceleration at both ends.
      const k=(u<ramp?u*u/(2*ramp):u>1-ramp?1-ramp-(1-u)**2/(2*ramp):u-ramp/2)/(1-ramp);
      const walk=smooth(u,0,ramp)*smooth(u,1,1-ramp);
      const phase=(back?2-k:k)*d*2*PI/.99;
      const pos=curve.getPointAt(k),dir=curve.getTangentAt(k);
      const travel=Math.atan2(dir.x,dir.z)+(back?PI:0);
      const facing=turn(turn(home,travel,smooth(clock,.095,.57)),reach,smooth(clock,meeting-.212,meeting+.255));
      const grip=i?smooth(delta,-.43,-.17):smooth(delta,.43,.17);
      pos.y=rise*(.103+.025*walk*Math.cos(phase*2));
      const nod=.18*pass+.063*walk*Math.sin(phase*2)+.095*Math.sin(PI*rise);
      return {pos,facing,grip,rise,pass,phase,walk,nod};
    });
    const owner=actors[back?1:0];
    const file=vec(0,.914+.077*pass,.46+.207*pass).applyAxisAngle(axisY,owner.facing).add(owner.pos);
    return {actors,position:file,glow:smooth(delta,-.11,.115)*smooth(delta,.605,.14),
      opacity:smooth(clock,.16,.421),yaw:owner.facing+(back?PI:0)};
  }
  return {duration,sample};
}
const axisY=vec(0,1,0);

const baseHint=()=>innerWidth<=730?'拖动旋转 · 双指缩放 · 长按小人换座':'拖动旋转 · 滚轮缩放 · 长按小人换座 · 轻点看详情';
function furnish(scene,cafe){
 const chairs=seats.map(()=>[]),slide=seats.map(()=>0);
 const cube=new T.BoxGeometry(),disk=new T.CylinderGeometry(1,1,1,20),bead=new T.SphereGeometry(1,12,8);
 const material=new T.MeshStandardMaterial({roughness:.77}),groups=new Map();
 const gray=0x334452,wood=0xc88555,paper=0xffedca,milk=0xfff4e4;
 seats.slice(0,4).forEach(([x,z],i)=>{
   const accent=[0xf2ac49,0x55abac,0xe39c85,0x8a9ecd][i];
   const origin=new T.Matrix4().makeTranslation(x,0,z);
   let chair=false;
   function form(g,x,y,z,w,h,d,c,a=0,b=0){
     if(!groups.has(g))groups.set(g,[]);
     const q=new T.Quaternion().setFromEuler(new T.Euler(b,a,0,'YXZ'));
     groups.get(g).push([new T.Matrix4().compose(vec(x,y,z),q,vec(w,h,d)).premultiply(origin),c,chair?i:null])
   }
   const box=(...args)=>form(cube,...args),cyl=(...args)=>form(disk,...args);
   // 柔边长桌、抽屉、小物件与职员转椅。
   for(const side of [-1,1]){
     for(const f of [.39,1.27])box(side*1.25,.39,f,.095,.78,.095,wood);
     box(side*1.25,.15,.83,.08,.08,.93,0xc6966c);
   }
   box(0,.79,.84,2.82,.105,1.12,paper);box(0,.714,1.24,2.58,.09,.09,wood);
   box(1.0,.392,.85,.49,.67,.76,0xd79f70);
   for(let k=0;k<3;k++){box(1.01,.2+.206*k,1.24,.47,.18,.04,0xffe0b6);box(1.01,.24+.206*k,1.27,.13,.026,.03,wood)}
   chair=true;
   for(let k=0;k<5;k++){
     const a=2*PI*k/5;box(Math.sin(a)*.174,.117,Math.cos(a)*.174,.048,.047,.353,gray,a);
     form(bead,Math.sin(a)*.335,.068,Math.cos(a)*.335,.056,.069,.058,gray);
   }
   cyl(0,.29,0,.059,.36,.059,gray);box(0,.464,.01,.78,.11,.68,accent);
   box(0,.818,-.35,.76,.79,.135,accent,0,-.11);box(0,.84,-.427,.12,.59,.06,gray,0,-.11);
   for(const side of [-1,1]){box(.385*side,.59,-.04,.055,.33,.055,gray);box(.385*side,.75,-.025,.11,.065,.4,gray)}
   chair=false;
   box(-.28,.85,.79,1.3,.015,.86,0x7c998f);box(-.09,.874,.578,.665,.032,.219,milk);
   for(let j=0;j<3;j++)for(let k=0;k<10;k++)box(k*.061-.36,.896,.512+.065*j,.052,.012,.051,j===2&&k===9?accent:0xced6cd);
   form(bead,.36,.875,.586,.08,.037,.108,milk);
   box(-.73,.87,1.026,.46,.044,.31,gray);box(-.73,1.028,1.027,.09,.325,.08,gray);
   box(-.73,1.376,1.055,1.01,.625,.095,gray,-.23,.06);
   box(-.744,1.376,1.116,.997,.609,.04,0x54636d,-.23,.06);
   box(-.715,1.38,.996,.95,.55,.012,0x225765,-.23,.06);
   for(let k=0;k<6;k++)box(-.788,1.556-k*.068,.968,.66-(k%3)*.11,.021,.018,k%2?0x97d8cc:0xffdb93,-.23);
   box(-.75,1.394,1.144,.115,.077,.01,milk,-.23);
   cyl(.696,.939,.57,.105,.189,.105,accent);cyl(.696,1.034,.57,.082,.008,.082,0x874b34);
   box(.808,.945,.57,.096,.096,.052,accent);
   for(let k=0;k<3;k++)box(.9,.878+.061*k,1.04,.488,.06,.371,[0xbe7250,milk,accent][k],k*.1);
   cyl(1.109,.966,.557,.105,.244,.105,0xf5e0cc);
   for(let k=0;k<4;k++)box(1.055+k*.035,1.122,.56,.021,.216+k*.018,.021,[gray,wood,accent,0x95af83][k]);
 });
 for(const [shape,batch] of groups){
   const mesh=new T.InstancedMesh(shape,material,batch.length);
   batch.forEach(([m,col,seat],i)=>{
     mesh.setMatrixAt(i,m);mesh.setColorAt(i,new T.Color(col));
     if(seat!=null)chairs[seat].push({mesh,i,z:m.elements[14]});
   });
   mesh.castShadow=mesh.receiveShadow=true;scene.add(mesh)
 }
 // Roll chairs out from under the actors, reusing the original three batches.
 return (seat,rise)=>{
   const d=.71*smooth(rise,.09,.99);
   if(slide[seat]===d)return;
   slide[seat]=d;
   if(seat>=4){
     const [x,z,yaw]=seats[seat];
     cafe[seat-4].position.set(x-d*Math.sin(yaw),0,z-d*Math.cos(yaw));
   }
   for(const {mesh,i,z} of chairs[seat]){
     mesh.instanceMatrix.array[16*i+14]=z-d;mesh.instanceMatrix.needsUpdate=true;
   }
 };
}

// One reusable batch for the occupied writing desks. The cursor, rear activity
// LED and keyboard highlights are decorative and contain no document text.
function deskLights(scene){
  const leds=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({toneMapped:false}),16);
  const transform=new T.Matrix4(),pos=vec(),size=vec(),flat=new T.Quaternion();
  const screen=new T.Quaternion().setFromEuler(new T.Euler(.06,-.23,0,'YXZ'));
  const gold=new T.Color(0xffbc41),teal=new T.Color(0x60ffdb),ivory=new T.Color(0xfff5aa);
  leds.count=0;leds.frustumCulled=false;scene.add(leds);
  return (time,modes,seating,action,held)=>{
    let n=0;
    for(let actor=0;actor<names.length;actor++){
      const seat=seating[actor];
      if(seat>=4||modes[names[actor]]!=='work'||action?.people.includes(actor)||held===actor)continue;
      const [x,z]=seats[seat],t=time+actor*.709;
      function show(dx,y,dz,w,h,d,c,q=flat){
        leds.setMatrixAt(n,transform.compose(pos.set(x+dx,y,z+dz),q,size.set(w,h,d)));
        leds.setColorAt(n++,c);
      }
      const offset=.41*(t*.68%1)-.22;
      show(-.704+offset,1.204,.981+offset*.233,.033,.059,.032,teal,screen);
      show(-.381,1.155,1.21,.143,.041,.025,Math.cos(t*6)>0?teal:ivory,screen);
      for(const s of [-1,1]){
        const col=Math.floor((t*5.3+s*5+10)%5)+(s>0?5:0),row=Math.floor((t*3.2+s*4+8)%3);
        show(-.36+.061*col,.904,.512+.065*row,.051,.009,.05,s>0?gold:teal);
      }
    }
    leds.visible=n>0;leds.count=n;
    if(n){leds.instanceMatrix.needsUpdate=true;leds.instanceColor.needsUpdate=true}
  };
}

function lights(scene,shadow){
 scene.add(new T.HemisphereLight(0xfff6e6,0xffdab8,1.89));
 const sun=new T.DirectionalLight(0xfff4de,2.03);sun.position.set(3,9,4);
 if(shadow){
   sun.castShadow=true;sun.shadow.mapSize.set(1536,1536);
   Object.assign(sun.shadow.camera,{left:-8.5,right:8.5,top:8.5,bottom:-8.5,near:.1,far:25});
   sun.shadow.normalBias=.021;sun.shadow.bias=-.0002;sun.shadow.radius=3
 }
 scene.add(sun);
 const glow=new T.DirectionalLight(0xd3dbff,.42);glow.position.set(-4,4,-3);scene.add(glow)
}
export function start(profile,Renderer=T.WebGLRenderer){
 const canvas=$('space'),area=$('viewport');
 const renderer=new Renderer({canvas,antialias:true,alpha:true,powerPreference:'low-power'});
 renderer.setSize(200,200,false);
 const scene=new T.Scene(),cam=new T.OrthographicCamera(-8,8,6,-6,.1,110);
 const crew=names.map(id=>id==='buddy'?makeBuddy():makeAgent(id)),tags=names.map(id=>$('tag-'+id));
 const studio=new T.Scene();lights(studio,false);
 const portrait=new T.OrthographicCamera(-.74,.74,.74,-.74,.1,25);
 portrait.position.set(.82,1.98,4);portrait.lookAt(0,1.15,0);
 crew.forEach(({root},i)=>{
   studio.add(root);renderer.render(studio,portrait);
   const face=$('face-'+names[i]);face.getContext('2d').drawImage(canvas,0,0,180,180);face.classList.add('filled');
   scene.add(root)
 });
 let positions=[0,1,3,2,4];
 try{
   const a=JSON.parse(localStorage.getItem('sj-office-seats'));
   if(Array.isArray(a)&&[2,3,names.length].includes(a.length)&&new Set(a).size===a.length&&a.every(i=>Number.isInteger(i)&&seats[i])){
     while(a.length<names.length)a.push([3,2,4,1,0,5].find(i=>!a.includes(i)));
     positions=a
   }
 }catch{}
 const place=()=>crew.forEach(({root},i)=>{
    const [x,z,angle=.23]=seats[positions[i]];root.position.set(x,0,z);root.rotation.y=angle
 });
 place();lights(scene,true);
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
 const {walls,chairs}=makeRoom(scene),roll=furnish(scene,chairs),type=deskLights(scene);
 const motion=matchMedia('(prefers-reduced-motion: reduce)');
 const points=new Map(),ray=new T.Raycaster(),plane=new T.Plane(vec(0,1,0),-1),hit=vec();
 let width=0,height=0,yaw=.55,pitch=.54,zoom=1,target=vec(0,1.25,0),mag=1,rx=yaw,ry=pitch,centre=target.clone();
 let drag=null,timer,patrol=-1,patrolAt=0,active=true,frame=0,last=0,modes={};
 const hint=t=>setText($('tips'),t||baseHint());
 function setText(n,s){if(n.textContent!==s)n.textContent=s}

 const dossier=makeDossier(),pointer=new T.Group();
 dossier.root.visible=pointer.visible=false;
 scene.add(dossier.root,pointer);
 const warning=new T.MeshBasicMaterial({color:0xcf442c,toneMapped:false});
 const beacon=new T.MeshBasicMaterial({color:0x00ae8e,toneMapped:false});
 const marker=new T.Mesh(new T.RingGeometry(.504,.584,40),beacon);
 marker.rotation.x=-PI/2;marker.position.y=.038;
 pointer.add(marker);
 const flag=new T.Group();
 flag.position.y=1.96;
 for(const [h,y] of [[.206,.076],[.061,-.114]]){
   const sign=new T.Mesh(new T.CylinderGeometry(.047,.035,h,10),warning);
   sign.position.y=y;flag.add(sign);
 }
 pointer.add(flag);
 let action=null,observed=null,issue=-1,issueTimer;
 function settle(){
   if(!action)return;
   for(const seat of action.seats)roll(seat,0);
   action=null;dossier.root.visible=false;place();
   if(patrol>=0)centre.copy(crew[patrol].root.position).y=1.02;
   if(!drag&&patrol<0)hint();
 }
 function walk(now){
   if(!action)return;
   const frame=motion.matches?null:action.path.sample(Math.max(0,now-action.at)*.001);
   if(!frame){settle();return}
   const {actors,position,glow,opacity}=frame;
   for(let n=0;n<2;n++){
     roll(action.seats[n],actors[n].rise);
     const body=crew[action.people[n]].root;
     body.position.copy(actors[n].pos);
     body.rotation.y=actors[n].facing;
   }
   dossier.root.position.copy(position);dossier.root.visible=opacity>.01;
   dossier.root.rotation.set(.041*actors[0].walk,frame.yaw,.042*Math.sin(actors[0].phase)*actors[0].walk,'YXZ');
   dossier.root.scale.setScalar(Math.max(.01,opacity));
   dossier.glint.visible=glow>.012;
   dossier.glint.position.y=.205*glow;
   dossier.glint.scale.setScalar(Math.max(.01,glow*1.29));
   if(patrol>=0&&action.people.includes(patrol)){
     centre.copy(crew[patrol].root.position).y=1.02;
     if(actors[0].pass>0)centre.lerp(position,actors[0].pass);
   }
   return actors;
 }
 function changes(live,event){
   const now=performance.now(),failed=indexOf(event?.issue);
   const online=modes.muse!=='offline'&&names.slice(1).some(id=>modes[id]&&modes[id]!=='offline');
   const people=online&&failed<0?observedPass(observed,live,event):null;
   const next=online&&live?{members:live.members.slice(),stage:live.stage,completed:live.completed}:null;
   if(!online||failed>0||next?.stage!==observed?.stage||next?.completed!==observed?.completed)settle();
   observed=next;
   if(!online||next||event?.delivered)issue=-1;
   else if(failed>0){
     issue=failed;clearTimeout(issueTimer);
     issueTimer=setTimeout(()=>{issue=-1;wake()},13500);
   }
   if(!people||!active||motion.matches||document.hidden||$('office').hidden||drag)return;
   const rev=people[0]===4&&people[1]===3;
   const chairs=people.map(i=>positions[i]);
   action={people,seats:chairs,path:exchange(...chairs),at:now};
   hint(title[people[0]]+(rev?' 退回修改 → ':' 交接 → ')+title[people[1]]);
 }

 function resize(){
   width=area.clientWidth;height=area.clientHeight;
   if(!width||!height)return;
   renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.7,Math.sqrt(1800000/(width*height))));
   renderer.setSize(width,height,false);
   const w=Math.max(Math.min(16.6,Math.max(10.4,12.2*width/height)),width/height*11.5);
   cam.left=-w/2;cam.right=w/2;cam.top=w*height/width/2;cam.bottom=-cam.top;
   paint(performance.now(),true);wake()
 }
 function paint(now,force=false){
   if(!width||!height)return;
   const sec=now*.001;
   if(patrol>=0&&!action&&now>=patrolAt){patrol=(patrol+1)%crew.length;focus(patrol,now)}
   const speed=force||motion.matches?1:.22;
   yaw+=(rx-yaw)*speed;pitch+=(ry-pitch)*speed;zoom+=(mag-zoom)*speed;target.lerp(centre,speed);
   cam.zoom=zoom;cam.updateProjectionMatrix();
   cam.position.setFromSphericalCoords(30,PI/2-pitch,yaw).add(target);cam.lookAt(target);cam.updateMatrixWorld();
   walls[0].visible=cam.position.z>-4;walls[1].visible=cam.position.x>-5.5;

   const actors=walk(now);
   type(motion.matches?0:sec,modes,positions,action,drag?.held);
   crew.forEach((c,i)=>{
     const n=action?.people.indexOf(i)??-1;
     const mode=drag?.held===i?'hold':n>=0?'idle':modes[names[i]]||'offline';
     c.update(motion.matches?0:sec,mode,actors?.[n]);
   });
   const lit=issue>0?issue:currentStage>=0?currentStage:names.findIndex((id,i)=>i>0&&modes[id]==='work');
   pointer.visible=lit>=0&&drag?.held!==lit;
   if(pointer.visible){
     const {x,z}=crew[lit].root.position;
     pointer.position.set(x,0,z);
     flag.visible=issue>0;
     marker.material=issue>0?warning:beacon;
     marker.scale.setScalar(motion.matches?1:1+.098*Math.sin(4*sec));
   }

   renderer.render(scene,cam);const rects=[];
   const cameraControls=$('zoomIn')?.parentElement;
   const avoid=cameraControls?.offsetWidth?{left:cameraControls.offsetLeft-7,top:cameraControls.offsetTop-7}:null;
   for(let i=0;i<crew.length;i++){
     const tag=tags[i],p=crew[i].root.position.clone().add(vec(0,i===issue?2.34:i>=2?2.13:1.99,0)).project(cam);
     const x=(p.x+1)*width*.5,y=(1-p.y)*height*.5;
     tag.hidden=x<2||x>width-2||y<20||y>height-10||drag?.held===i||patrol>=0&&patrol!==i;
     if(tag.hidden)continue;
     const w=tag.offsetWidth,h=tag.offsetHeight;
     const foot=crew[i].root.position.clone().add(vec(0,.31,0)).project(cam);
     const low=(1-foot.y)*height*.5;
     const below=patrol<0&&low+h<height-50&&crew.some((other,k)=>{
       if(k===i)return false;
       const face=other.root.position.clone().add(vec(0,1.42,0)).project(cam);
       return Math.abs((face.x+1)*width*.5-x)<w/2+24 && Math.abs((1-face.y)*height*.5-(y-h/2))<h/2+height*.045;
     });
     tag.classList.toggle('under',below);
     let a=clamp(Math.round(x-w/2),6,width-w-6);let b=clamp(Math.round(below?low:y-h),width<560?55:68,height-h-12);
     // Keep the touch target reachable on narrow phones, even as the room rotates.
     if(avoid&&a+w>avoid.left&&b+h>avoid.top)a=Math.max(6,avoid.left-w);
     const occupied=rects.filter(r=>a<r.a+r.w+5&&r.a<a+w+5);
     const limitY=avoid&&a+w>avoid.left?avoid.top-h:height-h-12;
     const choices=[Math.min(b,limitY),...occupied.flatMap(r=>[r.b-h-5,r.b+h+5])].sort((x,y)=>Math.abs(x-b)-Math.abs(y-b));
     b=choices.find(y=>y>=(width<560?55:68)&&y<=limitY&&occupied.every(r=>Math.abs(r.b-y)>=h+5))??Math.min(b,limitY);
     rects.push({a,b,w});tag.style.transform='translate('+a+'px,'+b+'px)';
   }
 }
 function loop(now){
   frame=0;if(!active||document.hidden||$('office').hidden||!width||!height)return;
   const moving=action||patrol>=0||Math.abs(ry-pitch)>.002||Math.abs(mag-zoom)>.002||Object.values(modes).includes('work');
   if(motion.matches||now-last>=(drag||Math.abs(rx-yaw)>.01?16:moving?32:62)){paint(now);last=now}
   if(!motion.matches||patrol>=0||drag)wake()
 }
 function wake(){if(!frame)frame=requestAnimationFrame(loop)}
 let previousMode='',currentStage=-1;
 function sync(next,live,event){
   modes=next;
   changes(live,event);
   const before=currentStage;
   const index=indexOf(observed?.stage);
   if(index!==currentStage){
     currentStage=index;
     tags.forEach((node,i)=>node.classList.toggle('activeDesk',i===currentStage));
     if(patrol>=0&&currentStage>=0){patrol=currentStage;focus(patrol,performance.now())}
   }
   const s=JSON.stringify(next);
   if(s!==previousMode||before!==currentStage||event||motion.matches){wake();previousMode=s}
 }
 function focus(i,now){
   centre.copy(crew[i].root.position).y=1.02;rx=(seats[positions[i]][2]??.23)+.14;ry=.41;mag=Math.min(2.35,cam.right/2.53);
   hint(['Muse 队长','Codex','WorkBuddy','GPT','Gemini'][i]+' · '+tags[i].querySelector('span').textContent+'　轻点查看详情');
   patrolAt=now+4200;wake()
 }
 function cancel(){patrol=-1;$('patrol').setAttribute('aria-pressed','false');setText($('patrol').querySelector('span'),'巡查');hint()}
 function reset(){
   cancel();mag=1;centre.set(0,1.25,0);rx=.55;ry=.54;wake()
 }
 $('patrol').onclick=()=>{
   if(patrol>=0){reset();return}
   patrol=currentStage>=0?currentStage:Math.max(0,names.findIndex(id=>id!=='muse'&&modes[id]==='work'));focus(patrol,performance.now());$('patrol').setAttribute('aria-pressed','true');setText($('patrol').querySelector('span'),'停止')
 };
 $('homeCam').onclick=reset;
 function wide(on){
   document.body.classList.toggle('wide',on);$('full').setAttribute('aria-pressed',String(on));
   setText($('full').querySelector('span'),on?'收起':'全景');reset();resize()
 }
 $('full').onclick=()=>wide(!document.body.classList.contains('wide'));
 window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('profile').open&&document.body.classList.contains('wide'))wide(false)});
 function magnify(v){cancel();mag=clamp(v,.65,2.8);wake()}
 $('zoomIn').onclick=()=>magnify(mag*1.23);$('zoomOut').onclick=()=>magnify(mag/1.23);
 canvas.addEventListener('wheel',e=>{e.preventDefault();magnify(mag*Math.exp(-clamp(e.deltaY,-250,250)*.0018))},{passive:false});
 canvas.onkeydown=e=>{
   if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','0','+','-'].includes(e.key))return;
   e.preventDefault();cancel();
   if(e.key==='0')reset();
   if(e.key==='+'||e.key==='-')magnify(mag*(e.key==='+'?1.17:.85));
   rx+=(e.key==='ArrowLeft'?.2:e.key==='ArrowRight'?-.2:0);
   ry=clamp(ry+(e.key==='ArrowUp'?.12:e.key==='ArrowDown'?-.12:0),.21,1.32);wake()
 };

 const point=e=>{const r=canvas.getBoundingClientRect();return new T.Vector2(e.clientX-r.left,e.clientY-r.top)};
 function cast(p){ray.setFromCamera(new T.Vector2(p.x/width*2-1,1-p.y/height*2),cam)}
 function pick(p){
   cast(p);let i=-1,depth=Infinity;
   crew.forEach(({root},index)=>{
     const first=ray.intersectObject(root,true).find(({object})=>{
       for(let p=object;p;p=p.parent)if(!p.visible)return false;
       return true
     });if(first&&first.distance<depth){depth=first.distance;i=index}
   });
   return i
 }
 const dist=()=>{const [a,b]=[...points.values()];return a&&b?Math.max(1,a.distanceTo(b)):1};
 const release=()=>{clearTimeout(timer);drag=null;if(!action)place();wake()};
 canvas.oncontextmenu=e=>e.preventDefault();
 canvas.onpointerdown=e=>{
   if(e.button!==0)return;
   cancel();wake();canvas.setPointerCapture(e.pointerId);
   const p=point(e);points.set(e.pointerId,p);
   if(points.size>1){release();drag={pinch:dist(),from:mag};return}
   const id=pick(p);drag={anchor:p,rx,ry,id,moved:false};
   if(id>=0)timer=setTimeout(()=>{
     if(!drag||drag.moved||points.size!==1)return;
     settle();drag.held=id;crew[id].root.position.y=.65;hint('拖到另一把椅子上松开 · 只改变本机座位');wake()
   },420)
 };
 canvas.onpointermove=e=>{
   const p=point(e);
   if(!points.has(e.pointerId)){if(e.pointerType==='mouse')canvas.style.cursor=pick(p)>=0?'pointer':'grab';return}
   points.set(e.pointerId,p);if(!drag)return;
   if(drag.pinch){if(points.size>=2)magnify(drag.from*dist()/drag.pinch);return}
   if(drag.held!=null){
      cast(p);
      if(ray.ray.intersectPlane(plane,hit)){
        const held=drag.held,root=crew[held].root;root.position.set(clamp(hit.x,-4,5),.66,clamp(hit.z,-3,3.7));
        let nearest=1.31;drag.dest=-1;
        seats.forEach(([x,z],i)=>{const d=Math.hypot(hit.x-x,hit.z-z);if(d<nearest){nearest=d;drag.dest=i}});
        hint(drag.dest<0?'移到另一把椅子上松开':positions.includes(drag.dest)?'松开交换座位':'松开坐到新工位');
      }
      wake();return
   }
   if(!drag.moved&&p.distanceTo(drag.anchor)<5)return;
   clearTimeout(timer);drag.moved=true;
   rx=drag.rx-(p.x-drag.anchor.x)*.008;ry=clamp(drag.ry+(p.y-drag.anchor.y)*.006,.21,1.32);wake()
 };
 function finish(e){
   if(!points.delete(e.pointerId))return;
   if(drag&&e.type==='pointerup'&&!drag.pinch){
     if(drag.held!=null&&drag.dest>=0){
       const other=positions.indexOf(drag.dest);if(other>=0)positions[other]=positions[drag.held];positions[drag.held]=drag.dest;
       try{localStorage.setItem('sj-office-seats',JSON.stringify(positions))}catch{}
     }else if(drag.held==null&&!drag.moved&&drag.id>=0)profile(names[drag.id])
   }
   release();hint()
 }
 canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=finish;
 new ResizeObserver(resize).observe(area);
 new IntersectionObserver(([entry])=>{active=entry.isIntersecting;if(active)wake();else{settle();observed=null}}).observe(area);
 document.addEventListener('visibilitychange',()=>{
   if(document.hidden){settle();observed=null}else wake();
 });
 motion.addEventListener?.('change',()=>{if(motion.matches)settle();wake()});
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();active=false;settle();observed=null;$('poster').hidden=false;area.classList.add('still');hint('静态全景 · 可从成员名单查看详情')});
 canvas.addEventListener('webglcontextrestored',()=>{active=true;area.classList.remove('still');$('poster').hidden=true;reset();wake()});
 hint();resize();$('poster').hidden=true;canvas.dataset.ready='yes';
 return {sync,leave(){settle();observed=null;points.clear();release();reset();if(document.body.classList.contains('wide'))wide(false)}}
}
