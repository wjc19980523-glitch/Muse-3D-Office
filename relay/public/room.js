import * as T from './three.js';

// 米制模型。墙体、挂画及窗景都在各自的局部坐标系中，可独立隐藏。
export function makeRoom(scene) {
  const PI = Math.PI, tau = 2*PI, {sin,cos} = Math;
  const V = (x=0,y=0,z=0) => new T.Vector3(x,y,z);
  const M = () => new T.Matrix4();
  const Q = (x=0,y=0,z=0) => new T.Quaternion().setFromEuler(new T.Euler(x,y,z,'YXZ'));
  let seed = 55283;
  function rnd() { seed = (Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296; }
  const choose = a => a[Math.floor(rnd()*a.length)];
  const colors = new Map();
  function rgb(c) {
    if (c.isColor) return c;
    if (!colors.has(c)) colors.set(c, new T.Color(c));
    return colors.get(c);
  }
  const shade = (c,s) => rgb(c).clone().multiplyScalar(s);
  const walnut=0x84503d, oak=0xc58455, honey=0xe3a76b, birch=0xf3cb91, ivory=0xfff1d0;
  const ink=0x3b3c53, cream=0xfff4db, brass=0xeab660, sea=0x397d7d, coral=0xdc674e;
  const covers=[0xe27453,0xf3bc56,0x419992,0x476990,0xf7e5b6,0x8b7299,0x94bb75,0xb55350];

  // 每组最多三个批次。顶点色保留不同木材、布料与陶器配色，窗景不受室内光照影响。
  const finishes=[
    new T.MeshStandardMaterial({vertexColors:true,roughness:.83,metalness:0,side:T.DoubleSide}),
    new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,toneMapped:false}),
    new T.MeshBasicMaterial({vertexColors:true,transparent:true,depthWrite:false,side:T.DoubleSide,toneMapped:false})
  ];
  finishes[2].forceSinglePass=true;
  let batches, frame=M();
  function build(name,x,y,z,angle,draw) {
    batches=finishes.map(()=>({p:[],n:[],c:[],i:[]}));
    frame=M();
    draw();
    const group=new T.Group();
    group.name=name; group.position.set(x,y,z); group.rotation.y=angle;
    batches.forEach((b,k)=>{
      if (!b.i.length) return;
      const g=new T.BufferGeometry();
      g.setAttribute('position',new T.Float32BufferAttribute(b.p,3));
      if (!k) g.setAttribute('normal',new T.Float32BufferAttribute(b.n,3));
      g.setAttribute('color',new T.Float32BufferAttribute(b.c,k===2?4:3));
      g.setIndex(b.i); g.computeBoundingSphere();
      const mesh=new T.Mesh(g,finishes[k]);
      mesh.name=name+[' · 实体',' · 窗景与灯光',' · 柔影'][k];
      mesh.castShadow=mesh.receiveShadow=k===0;
      if (k===2) mesh.renderOrder=1;
      group.add(mesh);
    });
    scene.add(group);
    return group;
  }
  function pose(x,y,z,ry,draw,rx=0,rz=0) {
    const prev=frame;
    frame=prev.clone().multiply(M().compose(V(x,y,z),Q(rx,ry,rz),V(1,1,1)));
    draw(); frame=prev;
  }
  const cached=new Map();
  function shape(id,make) {
    if (!cached.has(id)) cached.set(id,make());
    return cached.get(id);
  }
  function part(g,c,x,y,z,w=1,h=1,d=1,q=Q(),k=0) {
    const b=batches[k], start=b.p.length/3, cc=rgb(c);
    const m=frame.clone().multiply(M().compose(V(x,y,z),q,V(w,h,d)));
    const normal=new T.Matrix3().getNormalMatrix(m);
    const p=V(),n=V(),a=g.attributes;
    for(let i=0;i<a.position.count;i++) {
      p.fromBufferAttribute(a.position,i).applyMatrix4(m);
      b.p.push(p.x,p.y,p.z);
      if(!k) {
        n.fromBufferAttribute(a.normal,i).applyNormalMatrix(normal);
        b.n.push(n.x,n.y,n.z);
      }
      b.c.push(cc.r,cc.g,cc.b);
    }
    if(g.index) for(const i of g.index.array)b.i.push(start+i);
    else for(let i=0;i<a.position.count;i++)b.i.push(start+i);
  }
  const cube=shape('box',()=>new T.BoxGeometry());
  function box(x,y,z,w,h,d,c,round=0) {
    if(!round){part(cube,c,x,y,z,w,h,d);return;}
    const r=Math.min(w*.49,h*.49,d*.49,round);
    const g=shape([w,h,d,r].join(':'),()=>{
      const g=new T.BoxGeometry(1,1,1,5,5,5),a=g.attributes;
      const core=V(w/2-r,h/2-r,d/2-r),min=core.clone().negate();
      const p=V(),n=V();
      for(let i=0;i<a.position.count;i++){
        p.fromBufferAttribute(a.position,i);
        for (const k of ['x','y','z']) {
          const i=Math.round(Math.abs(p[k])*10);
          p[k]=Math.sign(p[k])*(core[k]+(i===5?r:i===3?.42*r:0));
        }
        const centre=p.clone().clamp(min,core);
        n.subVectors(p,centre).normalize();p.copy(centre).addScaledVector(n,r);
        a.position.setXYZ(i,p.x,p.y,p.z);a.normal.setXYZ(i,n.x,n.y,n.z);
      }
      return g;
    });
    part(g,c,x,y,z);
  }
  function ball(x,y,z,w,h,d,c,q=Q(),k=0) {
    part(shape('sphere',()=>new T.SphereGeometry(1,12,8)),c,x,y,z,w,h,d,q,k);
  }
  function cyl(x,y,z,r1,r2,h,c,n=20,q=Q(),k=0) {
    const g=shape('c'+[r1/r2,n].join(':'),()=>new T.CylinderGeometry(r1/r2,1,1,n));
    part(g,c,x,y,z,r2,h,r2,q,k);
  }
  function bar(a,b,r,c,r2=r) {
    const dir=b.clone().sub(a),p=b.clone().lerp(a,.5);
    cyl(p.x,p.y,p.z,r2,r,dir.length(),c,8,new T.Quaternion().setFromUnitVectors(V(0,1,0),dir.normalize()));
  }
  // 平面彩色插画与软阴影也写入同一批次，不使用外链纹理或 canvas。
  function poly(points,c,alpha=null) {
    const b=batches[alpha?2:1],start=b.p.length/3;
    points.forEach(([x,y,z],i)=>{
      const p=V(x,y,z).applyMatrix4(frame),cc=rgb(Array.isArray(c)?c[i]:c);
      b.p.push(p.x,p.y,p.z);b.c.push(cc.r,cc.g,cc.b);
      if(alpha)b.c.push(alpha[i]);
      if(i>=2)b.i.push(start,start+i-1,start+i);
    });
  }
  function disk(x,y,z,rx,ry,c,n=24) {
    poly(Array.from({length:n},(_,i)=>[x+rx*cos(tau*i/n),y+ry*sin(tau*i/n),z]),c);
  }
  function pool(x,y,z,rx,rz,a=.22,c=0x633529) {
    const steps=24, b=batches[2], start=b.p.length/3;
    for(const [r,opacity] of [[0,a],[.53,a*.81],[.79,a*.32],[1,0]]) {
      for(let i=0;i<steps;i++) {
        const p=V(x+rx*r*cos(tau*i/steps),y,z+rz*r*sin(tau*i/steps)).applyMatrix4(frame);
        const col=rgb(c);b.p.push(p.x,p.y,p.z);b.c.push(col.r,col.g,col.b,opacity);
      }
    }
    for(let ring=0;ring<3;ring++)for(let j=0;j<steps;j++){
      const u=start+ring*steps+j,v=start+ring*steps+(j+1)%steps;
      b.i.push(u,v,u+steps,v,v+steps,u+steps);
    }
  }
  // 折面叶片，中心脉高于两侧，叶尖随植株高度自然下垂。
  const leaf=shape('leaf',()=>{
    const g=new T.BufferGeometry(),a=[],i=[];
    for(const [t,w,y] of [[0,.04,0],[.3,.92,.22],[.63,1,.24],[.86,.57,.15],[1,.02,.03]]){
      const j=a.length/3;
      a.push(-w,y, t, 0,y+.055*w,t, w,y,t);
      if(j) i.push(j-3,j,j+1,j-3,j+1,j-2,j-2,j+1,j+2,j-2,j+2,j-1);
    }
    g.setAttribute('position',new T.Float32BufferAttribute(a,3));g.setIndex(i);g.computeVertexNormals();
    return g;
  });
  const greens=[0x2f7762,0x498857,0x629f5c,0x8ab65e,0x3e966f];
  function plant(x,y,z,s,color=ivory,tall=false) {
    const h=s*.42, rad=s*.24;
    pool(x,y+.004,z,rad*1.5,rad*1.3);
    cyl(x,y+h*.48,z,rad,rad*.74,h*.96,color,16);
    cyl(x,y+h*.9,z,rad*1.08,rad*1.06,s*.077,color,16);
    cyl(x,y+h,z,rad*.91,rad*.91,.016,0x513631,16);
    cyl(x,y+.054*s,z,rad*.79,rad*.79,.033*s,shade(color,.79),16);
    const count=tall?17:12;
    if(tall)bar(V(x,y+h,z),V(x,y+1.37*s,z),.018*s,0x658453,.009*s);
    for(let i=0;i<count;i++) {
      const t=i/count,a=2.4*i+.2,wide=(tall?.47:.38)*s*(1-.35*t);
      const length=s*(.37+rnd()*.24)*(tall?1.13:1);
      const root=V(x,y+h+s*t*(tall?.97:.19),z);
      const p=root.clone().add(V(sin(a)*wide*.37,.085*s,cos(a)*wide*.37));
      bar(root,p,.009*s,0x597b47);
      part(leaf,greens[(i*3+(t>.65?1:0))%5],p.x,p.y,p.z,.21*length,length,length,
        Q(-.05-t*.97+rnd()*.29,a,rnd()*.6-.3));
    }
  }
  function flowers(x,y,z,s) {
    pool(x,y+.003,z,.17*s,.14*s,.23);
    ball(x,y+.127*s,z,.12*s,.14*s,.12*s,0x529896);
    cyl(x,y+.254*s,z,.055*s,.07*s,.115*s,0x69b2a7,14);
    for(let i=0;i<7;i++){
      const a=2.4*i,r=(i===0?0:.11+rnd()*.1)*s;
      const p=V(x+r*sin(a),y+s*(.43+rnd()*.2),z+r*cos(a));
      bar(V(x,y+.25*s,z),p,.007*s,0x478555);
      const c=choose([ivory,0xffb638,0xff8666,0xf96d78]);
      for(let j=0;j<5;j++)ball(p.x+.035*s*sin(j*1.257),p.y,p.z+.035*s*cos(j*1.257),.032*s,.036*s,.034*s,c);
      ball(p.x,p.y+.025*s,p.z,.027*s,.026*s,.027*s,0xffb439);
    }
  }
  function mug(x,y,z,c) {
    pool(x,y+.003,z,.15,.13,.2);
    cyl(x,y+.079,z,.084,.074,.158,c,18);
    cyl(x,y+.159,z,.069,.069,.006,0x61382a,18);
    part(shape('handle',()=>new T.TorusGeometry(.046,.014,6,12)),c,x+.088,y+.09,z);
  }
  function stack(x,y,z,s,n=3) {
    for(let i=0;i<n;i++)pose(x,y+s*i*.071,z,(rnd()-.5)*.37,()=>{
      box(0,.031*s,0,.45*s,.065*s,.31*s,choose(covers));
      box(.008*s,.031*s,.004*s,.44*s,.04*s,.312*s,ivory);
    });
  }
  function books(x,y,z,length) {
    let a=x;
    while(a<x+length-.08) {
      const w=Math.min(.062+.077*rnd(),x+length-a),h=.24+rnd()*.18;
      const depth=.17+rnd()*.084, c=choose(covers);
      box(a+w*.5,y+h*.5,z,w-.006,h,depth,c);
      box(a+w*.5,y+h-.006,z,w*.69,.014,depth*.88,ivory);
      for(const dy of [.047,h-.065])box(a+w*.5,y+dy,z+depth/2,w*.9,.012,.008,choose([brass,ivory]));
      a+=w;
    }
  }
  function framed(x,y,z,w,h,bg,border=walnut){
    box(x,y,z,w,h,.068,border);
    box(x,y,z+.036,w-.086,h-.086,.01,bg);
  }
  function print(x,y,z,w,h,style) {
    framed(x,y,z,w,h,ivory,walnut);
    const p=z+.046;
    const l=x-w*.38,r=x+w*.38,b=y-h*.395,t=y+h*.395;
    poly([[l,b,p],[r,b,p],[r,t,p],[l,t,p]],style?0xf5c591:0xe4ddbe);
    disk(x+w*.116,y+h*.158,p+.002,w*.128,w*.128,style?0xe76b4c:0xf9a559);
    for(let n=0;n<3;n++) {
      const q=p+.004+n*.003;
      const a=y+h*(.08-n*.15);
      poly([[l,b,q],[r,b,q],[r,a-h*.07,q],[x+w*(n%2?.15:-.16),a+h*.09,q],[l,a,q]],
        (style?[0xd99167,0xab6661,0x784956]:[0x6fa597,0x407f82,0x305565])[n]);
    }
  }
  function wall(length,paint) {
    box(0,1.78,-.10,length,3.56,.20,paint);
    box(0,.398,.009,length,.79,.025,0xb6c6aa);
    const count=Math.round(length/.62);
    for(let i=0;i<=count;i++)box((i/count-.5)*length,.418,.032,.033,.68,.028,0x9db69e);
    box(0,.094,.049,length,.188,.098,oak);
    box(0,.182,.072,length,.036,.080,honey);
    box(0,.784,.054,length,.065,.106,honey);
    box(0,.832,.05,length,.032,.113,birch);
    box(0,3.545,-.093,length+.15,.134,.288,honey,.028);
    box(0,3.443,.01,length,.077,.076,oak);
    for(const dx of [-length*.5+.036,length*.5-.036]){
      box(dx,1.76,-.067,.152,3.51,.278,oak,.015);
      box(dx,1.765,.071,.094,3.39,.018,honey);
    }
  }

  function windowArt(x,w,sun,style) {
    pose(x,1.008,.022,0,()=>{
      const l=-w*.5,r=w*.5,h=2.14;
      const sky=[0xffbe83,0xffda89,0xff9690,0xda86bf,0x8275bc,0x625da7];
      const stops=[0,.32,.51,.73,.93,1];
      for(let i=0;i<5;i++){
        const b=stops[i]*h,t=stops[i+1]*h;
        poly([[l,b,0],[r,b,0],[r,t,0],[l,t,0]],[sky[i],sky[i],sky[i+1],sky[i+1]]);
      }
      // 远处夕阳、积云、雾山与河畔建筑分层，近看仍然有独立轮廓。
      if(sun) {
        for(let i=0;i<16;i++){
          const radius=.36-.008*i;
          disk(.49,1.063,.001+i*.0001,radius,radius,rgb(0xffb987).clone().lerp(rgb(0xfff8c1),i/15));
        }
      }
      for(let j=0;j<4;j++) {
        const a=l+.42+rnd()*(w-.85),b=1.23+rnd()*.63;
        const c=choose([0xffc7a9,0xffb5ac,0xfbb0ba]);
        disk(a,b,.004,.354,.028,c,14);
        disk(a-.111,b+.03,.0041,.12,.06,c,14);
        disk(a+.036,b+.056,.0042,.125,.084,c,14);
        disk(a+.178,b+.028,.0043,.106,.042,c,14);
      }
      for(let j=0;j<2;j++){
        const q=.006+.003*j,c=j===0?0xbe7e9d:0x9a7497;
        let a=.75+.27*rnd()-.175*j;
        for(let i=0;i<16;i++){
          const x=l+w*i/16,y=x+w/16+.001,b=.723+.205*cos(i*.63+style+j*3)+.12*rnd()-.16*j;
          poly([[x,0,q],[y,0,q],[y,b,q],[x,a,q]],c);a=b;
        }
      }
      for(let j=0;j<2;j++) {
        let a=l;
        while(a<r-.001) {
          const wid=Math.min(r-a,.1+rnd()*.30),height=.155+rnd()*.47-.13*j;
          const q=.012+.004*j,c=choose(j?[0x5d567a,0x665779,0x554f72]:[0x826390,0x8a6388,0x926c92]);
          poly([[a,0,q],[a+wid,0,q],[a+wid,height,q],[a,height,q]],c);
          for(let i=.05;i<wid-.03;i+=.076)for(let k=.093;k<height-.035;k+=.086){
            if(rnd()<.48)continue;
            const b=a+i,d=q+.001;
            poly([[b,k,d],[b+.025,k,d],[b+.025,k+.042,d],[b,k+.042,d]],choose([0xfac885,0xffdb96,0xf39d7a]));
          }
          a+=wid;
        }
      }
      for(let i=0;i<3;i++) {
        const a=-.9+.193*i,b=1.23+.09*sin(i*2);
        for(const j of [-1,1])poly([[a,b,.024],[a+.067*j,b+.033,.024],[a,b-.018,.024]],0x745278);
      }
      for (const dx of [l,r]){
        box(dx,h/2,.055,.112,h+.164,.133,oak);
        box(dx,h/2,.117,.078,h+.10,.058,birch);
      }
      for(const dy of [0,h])box(0,dy,.067,w+.22,.12,.153,honey,.018);
      box(0,h/2,.091,.061,h,.067,ivory);
      box(0,h*.735,.091,w,.053,.067,ivory);
      box(0,-.045,.125,w+.36,.105,.355,birch,.026);
      box(0,-.125,.074,w+.21,.067,.136,oak);
      for(let j=0;j<3;j++)box(0,h-.065*j,.14,w+.017,.062,.076,j===2?0xe2ae74:0xf7d59a);
      bar(V(r-.13,h,.17),V(r-.13,h-.54,.17),.008,ivory);
      ball(r-.13,h-.556,.17,.025,.05,.025,honey);
      if(style!==2) plant(l+.28,.011,.182,.365,style===0?coral:ivory);
    });
  }

  function memo(x,y) {
    framed(x,y,.053,2.10,1.34,0xc38c5c,walnut);
    box(x,y,.098,1.958,1.206,.01,0xd7a267);
    for(const [dx,dy,a,c,w,h] of [[-.65,.22,-.12,ivory,.395,.507],[-.148,.28,.055,0xfbe285,.354,.302],
      [.48,.206,-.066,cream,.683,.487],[-.541,-.334,.066,0x92d7cb,.495,.308],[-.058,-.21,-.12,0xf8a591,.316,.35],
      [.399,-.31,.042,0xfede71,.357,.312],[.766,-.295,-.135,0xf4efdc,.25,.305]]) {
      pose(x+dx,y+dy,.12,0,()=>{
        box(0,0,0,w,h,.018,c);
        if(w>.55){
          for(let i=0;i<5;i++) {
            const b=.09+i*.039+.05*sin(4*i);
            box((i-2)*.104,b/2-.169,.014,.068,b,.012,choose([0x70adb2,0xe7a451,0xdd7e61]));
          }
          box(-.104,.143,.014,.345,.027,.012,ink);
        } else {
          for(let j=0;j<3;j++)box(-.014,.036-j*.056,.014,(.45+rnd()*.26)*w,.014,.011,shade(c,.48));
        }
        ball(0,h*.36,.022,.026,.026,.028,choose([coral,sea,ink]));
      },0,a);
    }
  }
  function clock(x,y) {
    pose(x,y,.065,0,()=>{
      cyl(0,0,0,.432,.432,.121,walnut,44,Q(PI/2));
      cyl(0,0,.063,.377,.377,.016,cream,44,Q(PI/2));
      for(let i=0;i<12;i++){
        const a=tau*i/12;
        pose(.316*sin(a),.316*cos(a),.078,0,()=>box(0,0,0,.021,i%3?.044:.066,.012,walnut),0,-a);
      }
      bar(V(0,0,.089),V(-.174,.115,.089),.02,ink);
      bar(V(0,0,.093),V(.224,.141,.093),.016,ink);
      ball(0,0,.106,.043,.043,.025,coral);
    });
  }
  const back=build('北墙',0,0,-4.5,0,()=>{
    wall(12,0xf9e5c3);
    windowArt(-3.98,2.93,true,0);windowArt(-.571,2.878,false,1);
    memo(2.192,2.117);
    clock(4.495,2.931);
  });
  const left=build('西墙',-6,0,0,PI/2,()=>{
    wall(9,0xffebcd);
    windowArt(2.5,2.85,false,2);
    print(.048,2.174,.064,1.05,1.435,0);
    print(-.998,2.332,.064,.758,.904,1);
    print(-.998,1.57,.064,.663,.503,0);
    for(const x of [-3.46,-2.05])box(x,2.032,.145,.084,.343,.216,walnut);
    box(-2.755,2.195,.177,2.359,.099,.361,honey,.016);
    books(-3.745,2.245,.18,.63);
    print(-2.754,2.574,.12,.543,.655,1);
    plant(-1.98,2.245,.185,.53,sea);
    for(let i=0;i<3;i++) {
      const x=-1.97+i*.058, length=.585-i*.125;
      bar(V(x,2.286,.362),V(x,2.28-length,.362),.007,0x477d4f);
      for(let j=0;j<6;j++) {
        const sign=j%2?1:-1;
        ball(x+sign*.035,2.223-j*length/6,.373,.037,.059,.018,choose(greens),Q(0,0,sign*.67));
      }
    }
  });

  function floor(){
    box(0,-.265,0,12.13,.22,9.14,walnut,.07);
    box(0,-.167,0,12.23,.08,9.23,birch,.03);
    box(0,-.103,0,12.24,.125,9.24,oak,.035);
    box(0,-.06,0,12.07,.063,9.07,0xd19d72);
    for(const t of [-1,1]){
      box(0,-.041,t*4.555,12.21,.08,.11,honey,.016);
      box(t*6.055,-.041,0,.11,.08,9.002,honey,.016);
    }
    const pitch=9/22;
    for(let j=0;j<22;j++){
      let x=-6;
      const z=-4.5+pitch*(j+.5);
      while(x<6){
        let w=Math.min(6-x,x===-6?.79+rnd()*2:2.28+rnd()*1.05);
        if(6-x-w<.41)w=6-x;
        const color=choose([0xf5d49f,0xf9dfb3,0xf6d6aa,0xf8dfb4,0xffe3b3,0xf4d1a2]);
        box(x+w/2,-.024,z,w-.013,.048,pitch-.013,color);
        for(let k=0;k<3;k++){
          const l=w*(.084+rnd()*.29);
          box(x+.04+l/2+rnd()*(w-l-.08),.0005,z+(rnd()-.5)*.324,
            l,.001,.006+rnd()*.009,shade(color,k===0?1.072:.918));
        }
        x+=w;
      }
    }
    // 午后残光，浅浅落在窗边木板上。
    for(let j=0;j<3;j++){
      const z=-3.96+j*.935;
      poly([[-5.88,.003,z],[-5.88,.003,z+.87],[-1.41,.003,z+2.87],[-1.41,.003,z+2]],
        0xffe89d,[.36,.36,0,0]);
    }
    for(const [x,z,w,d] of [[-5.89,0,.45,4.48],[0,-4.39,5.98,.41]]){
      const s=w<d;
      poly([[x-(s?0:w),.004,z-(s?d:0)],[x+(s?0:w),.004,z+(s?d:0)],
            [x+w,.004,z+d],[x+(s?w:-w),.004,z+(s?-d:d)]],0x80422b,[.21,.21,0,0]);
    }
  }
  function storage(){
    pose(4.47,0,-4.05,0,()=>{
      pool(0,.006,.08,1.44,.52,.36);
      box(0,1.135,-.264,2.27,2.09,.062,0x86513b);
      box(0,.11,0,2.22,.19,.525,walnut);
      for(const side of [-1,1])box(side*1.10,1.11,0,.094,2.112,.591,honey,.012);
      for(let i=0;i<4;i++)box(0,.138+i*.502,0,2.13,.06,.58,honey);
      box(0,2.15,0,2.396,.109,.65,oak,.025);
      box(0,2.19,.018,2.417,.052,.675,birch,.016);
      for(const x of [-.79,-.263,.263,.79]) {
        box(x,.388,.049,.509,.419,.51,oak,.019);
        box(x,.39,.301,.445,.344,.012,honey);
        ball(x,.478,.332,.042,.042,.041,brass);
      }
      for(const [i,s] of [[0,.11],[1,-.28],[2,.362]])box(s,.891+i*.502,0,.047,.462,.578,oak);
      books(-1.013,.67,.118,1.069);
      for(let i=0;i<2;i++){
        const x=.389+i*.436;
        box(x,.835,.04,.402,.324,.405,i?0x8baaa0:0xf6dbb3,.024);
        box(x,.98,.04,.412,.048,.421,i?sea:oak);
        box(x,.856,.248,.151,.077,.014,brass);box(x,.856,.256,.111,.051,.008,ivory);
      }
      stack(-.646,1.17,.04,1.07,4);
      books(-.19,1.173,.116,1.223);
      books(-1.025,1.675,.105,.776);
      stack(.033,1.675,.064,.905,3);
      print(.702,1.879,.083,.477,.393,1);
      plant(-.832,2.216,0,.635,sea);
      stack(.804,2.216,0,.918,2);
      ball(.828,2.425,0,.118,.109,.113,coral);
      bar(V(.828,2.512,0),V(.856,2.582,0),.012,walnut);
    });
    plant(5.176,0,-2.847,1.04,0xf4aa71,true);
    pose(-5.544,0,-2.543,PI/2,()=>{
      pool(0,.005,.038,1.64,.572,.33);
      for(const x of [-1.146,1.146])for(const z of [-.202,.202])
        bar(V(x,.014,z),V(x,.231,z),.042,walnut,.071);
      box(0,.439,0,2.6,.558,.582,0x315b55,.024);
      for(let i=0;i<4;i++){
        const x=(i-1.5)*.64;
        box(x,.446,.311,.62,.509,.046,0x649884,.014);
        box(x+(i%2?-.208:.208),.5,.354,.033,.152,.054,brass,.009);
      }
      box(0,.757,0,2.685,.094,.679,honey,.024);
      plant(-1.017,.804,0,.555,ivory);
      stack(-.489,.804,0,.82);
      // 胡桃木收音机、织物扬声器、调谐刻度与旋钮。
      pose(.418,.804,0,-.089,()=>{
        box(0,.209,0,.793,.418,.29,walnut,.055);
        box(0,.204,.14,.743,.355,.029,0xffe1ab,.014);
        for(let j=0;j<9;j++)box(-.319+j*.042,.204,.161,.019,.256,.015,oak);
        box(.185,.267,.155,.238,.083,.018,ink);
        box(.185,.272,.169,.204,.008,.006,ivory);
        box(.151,.265,.173,.012,.05,.006,coral);
        for(const x of [.114,.248])cyl(x,.134,.176,.047,.047,.042,brass,14,Q(PI/2));
        bar(V(.292,.379,-.064),V(.541,.791,-.064),.01,ink);
      });
    });
    plant(-5.181,0,-.754,.886,ivory,true);
  }
  function lamp(){
    pose(-5.335,0,.404,0,()=>{
      pool(0,.005,0,.56,.532,.26);
      for(let i=0;i<3;i++){
        const a=i*tau/3;
        bar(V(.321*cos(a),.018,.321*sin(a)),V(0,1.447,0),.031,walnut,.042);
      }
      cyl(0,1.358,0,.069,.081,.188,brass);
      cyl(0,1.656,0,.251,.438,.534,0xffe79d,24,Q(),1);
      for(let i=0;i<16;i++){
        const a=i*tau/16;
        bar(V(.437*cos(a),1.391,.437*sin(a)),V(.25*cos(a),1.921,.25*sin(a)),.008,0xf9c783);
      }
      cyl(0,1.392,0,.444,.444,.029,honey,24);
      cyl(0,1.918,0,.262,.262,.027,honey,24);
      cyl(0,1.934,0,.247,.247,.012,0xffefb8,24,Q(),1);
      ball(0,1.395,0,.158,.115,.158,0xffeda5,Q(),1);
    });
  }
  function rug(x,z,w,d,base,accent,kilim){
    pose(x,0,z,0,()=>{
      box(0,.011,0,w,.022,d,base,.01);
      for(const s of [-1,1]){
        for(let j=0;j<27;j++){
          const zz=(d-.1)*(j/26-.5);
          box(s*(w*.5+.04),.008,zz,.106+rnd()*.05,.009,.036,ivory);
        }
        for(const [a,b] of [[.077,.043],[.157,.02]]){
          box(s*(w*.5-a),.022,0,b,.003,d-a*2,accent);
          box(0,.022,s*(d*.5-a),w-a*2+b,.003,b,accent);
        }
      }
      if(kilim) {
        for(let i=-2;i<=2;i++){
          const x=i*.644;
          for(const [j,l] of [.45,.355,.217,.114].entries()){
            part(cube,[accent,i%2?0x608885:0xb35247,ivory,0xe4a448][j],
              x,.024+j*.0016,0,l,.002,l,Q(0,PI/4));
          }
          for(const s of [-1,1]) {
            part(cube,accent,x,.024,s*.464,.132,.002,.132,Q(0,PI/4));
            if(i<2)part(cube,accent,x+.322,.024,s*.296,.073,.002,.073,Q(0,PI/4));
          }
        }
      }else for(const s of [-1,1])for(let i=0;i<3;i++)
        box(0,.023,s*(d*.5-.254-i*.089),w-.395,.003,i===1?.069:.028,i===1?0xe0ab5f:accent);
    });
  }
  function lounge(){
    rug(-3.94,2.944,3.26,2.383,0xffebbd,0xc47a52,false);
    pose(-5.15,0,2.489,PI/2,()=>{
      pool(0,.027,0,1.696,.789,.41);
      for(const s of [-1,1])for(const t of [-1,1])
        bar(V(s*1.294,.024,t*.413),V(s*1.232,.244,t*.36),.052,walnut,.076);
      box(0,.245,0,2.846,.193,1.133,0x2e726e,.061);
      box(0,.723,-.456,2.813,.996,.274,0x377d77,.116);
      for(const s of [-1,1]){
        box(s*.58,.446,.091,1.151,.253,.942,0x62af9b,.089);
        pose(s*.587,.881,-.211,0,()=>{
          box(0,0,0,1.169,.768,.292,0x54a48f,.126);
          for(const x of [-.241,.241])ball(x,.091,.14,.031,.031,.014,sea);
        },-.136);
        box(s*1.308,.527,.012,.302,.621,1.159,0x489687,.101);
        pose(s*.823,.831,.108,-s*.23,()=>{
          box(0,0,0,.517,.522,.231,s===1?0xffbd48:0xfb927a,.104);
          for(let i=-1;i<=1;i++){
            part(cube,cream,i*.122,0,.116,.082,.082,.009,Q(0,0,PI/4));
          }
        },-.319,-s*.184);
      }
      // 搭在近侧扶手的条纹薄毯。
      box(-1.31,.847,.15,.376,.048,.642,0xf5cd89,.02);
      box(-1.481,.598,.15,.044,.508,.642,0xf5cd89,.019);
      for(const z of [-.1,-.041,.341,.4]){
        box(-1.31,.874,z,.375,.009,.025,coral);
        box(-1.506,.602,z,.008,.507,.025,coral);
      }
      for(let i=0;i<13;i++)box(-1.486,.321,-.146+i*.049,.021,.085,.021,cream);
    });
    pose(-3.462,.026,2.95,PI/2,()=>{
      pool(0,.003,0,1.065,.55,.32);
      for(const s of [-1,1])for(const t of [-1,1]){
        bar(V(s*.646,0,t*.281),V(s*.54,.388,t*.222),.034,walnut,.052);
      }
      box(0,.159,0,1.215,.041,.52,oak,.012);
      box(0,.421,0,1.578,.103,.792,honey,.046);
      box(0,.471,0,1.558,.039,.781,birch,.018);
      stack(-.439,.491,.056,.908,2);
      flowers(.351,.491,-.053,.837);
      mug(.013,.491,.193,cream);
    });
  }
  function cafeChair(x,z,angle,fabric){
    pose(x,0,z,angle,()=>{
      pool(0,.005,0,.577,.54,.31);
      for(const s of [-1,1]){
        for(const t of [-1,1]){
          const foot=V(s*.339,.017,t*.312);
          bar(foot,V(s*.245,.436,t*.212),.031,walnut,.047);
          pool(foot.x,.005,foot.z,.086,.082,.29);
        }
        bar(V(s*.26,.39,-.246),V(s*.299,.985,-.353),.031,oak);
      }
      box(0,.395,0,.718,.076,.679,oak,.036);
      box(0,.481,.01,.747,.136,.693,fabric,.067);
      pose(0,.893,-.327,0,()=>{
        box(0,0,0,.772,.36,.116,honey,.056);
        box(0,.002,.05,.717,.318,.11,fabric,.051);
      },-.165);
    });
  }
  function laptop(){
    box(0,.018,0,.639,.036,.412,0x9ba7b8,.017);
    box(0,.038,-.048,.58,.009,.215,ink);
    for(let row=0;row<4;row++)for(let col=0;col<11;col++)
      box((col-5)*.051,.044,row*.049-.12,.041,.004,.036,0x717180);
    box(0,.036,.124,.204,.004,.102,0x75808e);
    pose(0,.027,-.19,0,()=>{
      box(0,.207,0,.638,.411,.026,0x3a465a,.012);
      part(cube,0x303758,0,.208,.014,.595,.36,.005,Q(),1);
      part(cube,0x68598c,0,.366,.018,.595,.043,.003,Q(),1);
      for(let i=0;i<3;i++)disk(-.266+.029*i,.365,.021,.009,.009,[coral,brass,0x85deb9][i],8);
      for(let i=0;i<7;i++){
        const w=.111+rnd()*.208;
        part(cube,choose([0x92d7c9,0xffdc90,0xee99bf,0xaa9fee]),-.248+(i%3)*.031+w/2,
          .307-.037*i,.018,w,.014,.004,Q(),1);
      }
    },-.318);
  }
  function cafe(){
    pose(4.41,0,1.723,0,()=>{
      cafeChair(1.332*cos(.386),1.332*sin(.386),-PI/2-.386,0xe39d53);
      pool(0,.004,0,1.219,1.137,.24);
      pool(0,.005,0,.655,.644,.31);
      cyl(0,.068,0,.354,.447,.105,walnut,32);
      cyl(0,.154,0,.122,.316,.113,oak,24);
      cyl(0,.464,0,.112,.109,.555,oak,20);
      cyl(0,.254,0,.118,.118,.079,brass,24);
      cyl(0,.705,0,.435,.117,.106,walnut,24);
      cyl(0,.774,0,.987,.923,.094,oak,48);
      cyl(0,.832,0,.963,.986,.043,0xffdfa7,48);
      flowers(-.367,.854,-.184,1.02);
      pose(.189,.854,.291,-.333,laptop);
      mug(.536,.854,-.243,sea);
      pose(-.429,.855,.443,.283,()=>{
        stack(0,0,0,.825,1);
        box(-.069,.055,0,.17,.006,.058,ivory);
        bar(V(.12,.069,-.124),V(.12,.069,.122),.011,ink);
      });
    });
  }
  build('枫木地板和家具',0,0,0,0,()=>{
    floor();
    storage();
    lamp();
    lounge();
    rug(.05,2.998,3.851,1.691,0xcf644d,0xffda92,true);
    cafe();
  });
  const chairs=[[4.521,0xca6a57],[2.15,0x66a59a]].map(([a,c])=>
    build('会客椅',4.41+1.332*cos(a),0,1.723+1.332*sin(a),-PI/2-a,()=>cafeChair(0,0,0,c)));
  for(const g of cached.values())g.dispose();
  return {walls:[back,left],chairs};
}
