import * as T from './three.js';

// Local +Z is the desk. Keep the app's root transform free for picking and carrying.
const { sin, cos, PI, exp, max, min, abs } = Math;
const tau = 2 * PI;
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const up = V(0, 1, 0);
const mix = (a, b, t) => a + (b - a) * t;
const sides = [-1, 1];
const ink = 0x20334a, trim = 0x344f63, porcelain = 0xfff7df, white = 0xf4fffe;
const deep = 0x075c5c, petrol = 0x117c72, mint = 0x5aead1, ice = 0x9efff4;
const yolk = 0xffd54d, butter = 0xffec87, bronze = 0xe48627, orange = 0xff9a3d;
const blue = 0x2183ab, sea = 0x29c2bf, slate = 0x143449, coral = 0xff7560;

// Distribute vertices along bevels rather than tessellating the flat faces.
// Separate bevel depths allow a thin, pill-shaped inset on the robot's visor.
function housing(w, h, d, radius, depth = radius, cuts = 3) {
  const n = cuts * 2 + 1;
  const g = new T.BoxGeometry(2, 2, 2, n, n, n);
  const {position, normal} = g.attributes;
  const half = [w / 2, h / 2, d / 2];
  const r = [min(radius, w / 2), min(radius, h / 2), min(depth, d / 2)];
  const dir = V();
  for (let i = 0; i < position.count; i++) {
    const p = [position.getX(i), position.getY(i), position.getZ(i)];
    dir.fromArray(p.map(a => Math.sign(a) * max(0, (abs(a) * n - 1) / (n - 1)))).normalize();
    position.setXYZ(i, ...p.map((a, k) => Math.sign(a) * (half[k] - r[k]) + r[k] * dir.getComponent(k)));
    dir.set(dir.x / r[0], dir.y / r[1], dir.z / r[2]).normalize();
    normal.setXYZ(i, dir.x, dir.y, dir.z);
  }
  return g;
}

// Each rigid part becomes a single indexed mesh, including its seams, trim and badges.
function sculptor() {
  const surfaces = [];
  const finish = new T.MeshStandardMaterial({vertexColors: true, roughness: .64, metalness: .035});
  const lit = new T.MeshBasicMaterial({vertexColors: true, toneMapped: false});
  const orb = new T.SphereGeometry(1, 16, 11);
  const small = new T.SphereGeometry(1, 10, 7);
  const large = new T.SphereGeometry(1, 32, 23);
  const point = V(), normal = V(), palette = new T.Color();
  function part(parent, name, x = 0, y = 0, z = 0, light = false) {
    const mesh = new T.Mesh(new T.BufferGeometry(), light ? lit : finish);
    mesh.position.set(x, y, z);
    mesh.name = name;
    mesh.castShadow = !light;
    mesh.receiveShadow = !light;
    parent.add(mesh);
    const positions = [], normals = [], colors = [], triangles = [];
    function add(geo, tint, center, scale = V(1, 1, 1), rotation = new T.Quaternion()) {
      const transform = new T.Matrix4().compose(center, rotation, scale);
      const matrix = new T.Matrix3().getNormalMatrix(transform);
      const {position: p, normal: n} = geo.attributes;
      const base = positions.length / 3;
      palette.setHex(tint);
      for (let i = 0; i < p.count; i++) {
        point.fromBufferAttribute(p, i).applyMatrix4(transform);
        normal.fromBufferAttribute(n, i).applyNormalMatrix(matrix);
        positions.push(point.x, point.y, point.z);
        normals.push(normal.x, normal.y, normal.z);
        colors.push(palette.r, palette.g, palette.b);
      }
      if (geo.index) {
        for (const j of geo.index.array) triangles.push(j + base);
      } else {
        for (let j = 0; j < p.count; j++) triangles.push(j + base);
      }
    }
    const rotation = (a = 0, b = 0, c = 0) => new T.Quaternion().setFromEuler(new T.Euler(a, b, c));
    function oval(tint, x, y, z, rx, ry = rx, rz = rx, ...angles) {
      const biggest = max(rx, ry, rz);
      add(biggest > .24 ? large : biggest < .061 ? small : orb, tint, V(x, y, z), V(rx, ry, rz), rotation(...angles));
    }
    function box(tint, x, y, z, w, h, d, r, depth = r, ...angles) {
      add(housing(w, h, d, r, depth, w > .45 ? 5 : 2), tint, V(x, y, z), undefined, rotation(...angles));
    }
    function rod(tint, from, to, radius, upper = radius, rounded = false) {
      const a = V(...from), b = V(...to), axis = b.clone().sub(a);
      const g = rounded ? new T.CapsuleGeometry(radius, axis.length(), 3, 10)
        : new T.CylinderGeometry(upper, radius, axis.length(), radius > .08 ? 22 : 12, 1);
      add(g, tint, a.lerp(b, .5), undefined, new T.Quaternion().setFromUnitVectors(up, axis.normalize()));
    }
    function wire(tint, points, radius, caps = true) {
      const path = new T.CatmullRomCurve3(points.map(p => V(...p)));
      add(new T.TubeGeometry(path, points.length * 3, radius, 7, false), tint, V());
      if (caps) for (const p of [points[0], points.at(-1)]) oval(tint, ...p, radius);
    }
    surfaces.push(() => {
      mesh.geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
      mesh.geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
      mesh.geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
      mesh.geometry.setIndex(triangles);
      mesh.geometry.computeBoundingSphere();
      positions.length = normals.length = colors.length = triangles.length = 0;
    });
    return {mesh, add, oval, box, rod, wire};
  }
  return {part, finish: () => surfaces.forEach(build => build())};
}

function group(parent, name, x = 0, y = 0, z = 0) {
  const node = new T.Group();
  node.name = name;
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

function uniform(body, chick) {
  if (chick) {
    body.oval(petrol, 0, .765, 0, .298, .284, .251);
    body.oval(deep, 0, .61, -.005, .286, .115, .224);
    body.oval(porcelain, 0, .823, .202, .157, .156, .055);
    // Folded kerchief, knot and double-breasted buttons.
    for (const s of sides) {
      body.oval(0xee6246, s * .105, .904, .204, .15, .043, .051, 0, s * .35, s * .34);
      body.oval(s < 0 ? coral : 0xe9563e, s * .045, .815, .258, .034, .072, .026, 0, 0, s * .49);
      for (const y of [.695, .775]) body.oval(0xffcf65, s * .163, y, .208, .019, .019, .012);
    }
    body.oval(orange, 0, .87, .259, .048, .037, .032);
    // Tail feathers remain visible from the rear of the desk.
    for (const s of sides) body.oval(yolk, s * .074, .706, -.247, .078, .082, .151, .45, s * .36);
  } else {
    body.box(ink, 0, .69, -.015, .488, .302, .389, .112);
    body.box(0xc9e8e9, 0, .808, 0, .555, .362, .437, .147);
    body.box(white, 0, .823, .078, .524, .323, .328, .132);
    body.rod(deep, [0, .939, 0], [0, 1.044, 0], .142);
    body.box(slate, 0, .808, .246, .265, .146, .043, .048, .02);
    body.wire(mint, [[-.074, .841, .27], [-.031, .808, .27], [-.074, .775, .27]], .011);
    body.rod(white, [.006, .781, .27], [.067, .781, .27], .009, undefined, true);
    for (const s of sides) {
      body.oval(sea, s * .196, .83, .208, .024, .064, .026);
      body.box(blue, s * .154, .804, -.211, .076, .175, .055, .024);
    }
  }
}

function chickFace(head, eyes, mouth, plume) {
  head.oval(yolk, 0, 0, 0, .463, .375, .409);
  for (const s of sides) {
    const x = s * .164;
    // Ink pupils and two little catch lights sit on the curve of the head.
    eyes.oval(0x422939, x, 0, .384, .055, .071, .032, 0, s * .32);
    eyes.oval(0x70412d, x + s * .009, -.032, .404, .035, .026, .011, 0, s * .32);
    eyes.oval(white, x - .013, .026, .415 + s * .005, .0175);
    eyes.oval(porcelain, x + .017, -.017, .415 - s * .005, .0075);
    head.oval(0xa95c26, s * .168, .137, .352, .044, .012, .019, 0, s * .32, s * -.15);
    head.oval(0xff8e66, s * .266, -.069, .33, .077, .039, .019, .12, s * .61, 0);
    for (const k of [-1, 1]) {
      head.oval(0xffc394, s * (.268 + k * .02), -.065, .35 - k * .014, .007);
    }
  }
  mouth.oval(0xc85522, 0, -.009, .437, .079, .032, .065);
  head.oval(0x923d25, 0, -.087, .447, .088, .015, .063);
  head.oval(orange, 0, -.058, .438, .101, .046, .084);
  for (const s of sides) head.oval(bronze, s * .028, -.04, .51, .008, .005, .008);
  // Captain's cap, a curved visor, piped edge and a winged enamel badge.
  head.oval(ink, 0, .263, .018, .411, .096, .371);
  head.oval(0xfbb849, 0, .231, .197, .352, .037, .296, .083);
  head.oval(0x135c59, 0, .241, .2, .362, .042, .301, .075);
  head.oval(porcelain, 0, .325, -.015, .432, .127, .384, -.055);
  head.oval(0x217a72, 0, .444, -.019, .053, .021, .051);
  head.oval(deep, 0, .325, .36, .087, .081, .023);
  head.oval(0xffc450, 0, .327, .382, .046, .045, .014);
  head.box(white, 0, .329, .398, .035, .035, .009, .004, .003, 0, 0, PI / 4);
  for (const s of sides) {
    head.oval(0xffbd3f, s * .107, .33, .356, .06, .017, .014, 0, s * .23, s * .22);
    head.oval(0xffbd3f, s * .1, .303, .353, .041, .011, .012, 0, s * .23, s * .24);
  }
  plume.oval(0xffae32, .04, .052, -.037, .031, .095, .041, -.45, 0, -.49);
  plume.oval(0xf57843, .093, .026, .006, .029, .085, .033, -.14, 0, -.96);
}

function botFace(head, eyes, mouth, mast) {
  // Ceramic cowl, rubber gasket and inset rounded OLED glass.
  head.box(0x168d9d, 0, 0, -.045, .914, .697, .706, .247);
  head.box(sea, 0, .018, .035, .94, .699, .673, .232);
  head.box(0xcaf6ed, 0, .01, .275, .866, .557, .223, .197, .108);
  head.box(0x0d454f, 0, .006, .338, .821, .518, .161, .18, .078);
  head.box(0x142b42, 0, .011, .369, .786, .479, .125, .163, .06);
  for (const s of sides) {
    eyes.box(mint, s * .158, 0, .435, .094, .148, .02, .047, .01);
    eyes.oval(0xcafffa, s * .158 - .011, .039, .446, .022, .024, .006);
    for (let k = 0; k < 3; k++) {
      const x = s * (.231 + .026 * k);
      head.rod(0xff907d, [x - .006, -.08, .435], [x + .005, -.054, .435], .0065, undefined, true);
    }
    head.box(blue, s * .348, .096, -.366, .04, .15, .027, .012);
  }
  mouth.wire(ice, [[-.062, .025, .439], [-.033, -.001, .439], [0, -.009, .439],
    [.033, -.001, .439], [.062, .025, .439]], .011);
  // Two off-centre status pixels, recessed rear grille and a spring antenna.
  head.box(white, -.22, .177, .43, .078, .013, .012, .005);
  head.oval(mint, -.153, .177, .434, .008);
  for (const k of [-2, -1, 0, 1, 2]) head.box(deep, k * .053, .01, -.401, .026, .13, .012, .01);
  mast.rod(slate, [0, 0, 0], [.041, .146, -.026], .019, .016);
  mast.rod(blue, [0, -.01, 0], [.013, .046, -.01], .049, .04);
  mast.oval(orange, .042, .15, -.027, .06);
  mast.oval(0xffeb99, .035, .17, .022, .018, .016, .01);
}

function headset(head, part, chick) {
  const arcs = [];
  for (const s of sides) {
    const y = -.002;
    const cap = chick ? 0x14695f : blue;
    const rim = chick ? 0xffbf48 : mint;
    const pad = (from, to, r, tint) => head.rod(tint, [s * from, y, -.021], [s * to, y, -.021], r);
    // Separate cushions, coloured outer shells, split hinges and enamel ear discs.
    pad(.414, .485, .139, ink);
    pad(.481, .53, .128, cap);
    pad(.526, .549, .106, chick ? porcelain : 0xe3fcff);
    pad(.547, .555, .081, slate);
    pad(.554, .561, .042, cap);
    pad(.56, .564, .025, rim);
    head.wire(ink, [[s * .49, .074, -.024], [s * .47, .166, -.042], [s * .397, .251, -.049],
      [s * .297, .302, -.055]], .024);
    head.oval(rim, s * .51, .103, .01, .022);
    const arc = part(head.mesh, 'Headset • status', s * .557, y, -.021, true);
    arc.add(new T.TorusGeometry(.063, .009, 6, 12, tau / 4), rim, V());
    arc.mesh.rotation.order = 'YXZ';
    arc.mesh.rotation.y = s * PI / 2;
    arcs.push(arc.mesh);
  }
  const s = chick ? -1 : 1;
  head.wire(trim, [[s * .506, -.045, .043], [s * .476, -.15, .211],
    [s * .361, -.172, .369], [s * .216, -.156, .45]], .014);
  head.oval(ink, s * .208, -.156, .457, .064, .034, .035, 0, s * .23);
  head.oval(chick ? orange : mint, s * .191, -.153, .489, .015, .009, .008);
  return arcs;
}


// Split hip and knee. Phase is the actual distance traversed in the aisle.
function stride(thigh, knee, s, seatAngle, step) {
  const rise=step?.rise||0, weight=step?.walk||0;
  const phase=(step?.phase||0)+(s<0?PI:0);
  const swing=.55*weight*sin(phase), bend=weight*max(0,cos(phase))*.78;
  thigh.position.z=.117*(1-rise);
  thigh.rotation.x=mix(seatAngle,PI/2-swing-bend*.55,rise);
  knee.rotation.x=(bend-PI/2)*rise;
}
function reachForFile(s,elbow,wrist,step) {
  if(!step)return;
  const {rise,phase,walk,grip,pass}=step;
  const swing=-s*.24*sin(phase)*walk;
  elbow.x=mix(elbow.x,s*(.326+.055*grip),rise);
  elbow.y=mix(elbow.y,.614+.166*grip+.057*pass,rise);
  elbow.z=mix(elbow.z,.032+mix(swing*.47,.226+.077*pass,grip),rise);
  wrist.x=mix(wrist.x,s*(.346-.092*grip),rise);
  wrist.y=mix(wrist.y,.415+grip*(.445+.091*pass),rise);
  wrist.z=mix(wrist.z,.105+mix(swing,.329+.134*pass,grip),rise);
}
export function makeDossier(){
  const {part,finish}=sculptor();
  const root=new T.Group(),p=part(root,'交接文件');
  p.box(bronze,0,-.027,0,.692,.049,.442,.021);
  p.box(yolk,.198,-.026,-.226,.231,.043,.094,.021);
  p.box(white,0,.012,0,.63,.044,.399,.018);
  p.box(petrol,-.198,.04,-.113,.129,.012,.053,.005);
  for(let n=0;n<3;n++)p.box(blue,-.086,.04,-.026+n*.058,.368-n*.035,.007,.024,.003);
  p.oval(coral,.191,.041,.059,.071,.014,.071);
  p.box(white,.19,.057,.059,.056,.005,.019,.002);
  const glint=part(root,'交接闪光',0,0,0,true);
  for(let n=0;n<7;n++){
    const a=tau*n/7, x=.448*sin(a), z=.316*cos(a),y=.14+.072*cos(3*a);
    glint.oval(n%2?butter:ice,x,y,z,.022,.093,.022);
    glint.oval(white,x,y,z,.075,.019,.038);
  }
  finish();
  return {root,glint:glint.mesh};
}

// Bone axes are local +Y; only bone transforms change while typing.
function limb(part, parent, chick, s) {
  const upper = part(parent, 'Upper arm');
  const lower = part(parent, 'Cuff');
  const hand = part(parent, 'Hand');
  const leg = part(parent, 'Leg', s * .153, .567, .121);
  const cuff = chick ? deep : blue;
  upper.oval(chick ? petrol : white, 0, .134, 0, .109, .202, .108);
  upper.rod(cuff, [0, .209, 0], [0, .279, 0], .103, .091);
  upper.rod(chick ? 0xffcf67 : mint, [0, .232, 0], [0, .249, 0], .103, .101);
  lower.oval(chick ? yolk : slate, 0, 0, 0, .088);
  lower.oval(chick ? yolk : sea, 0, .149, 0, .083, .197, .086);
  if (chick) {
    hand.oval(yolk, 0, 0, -.019, .098, .071, .12);
    for (let k = -1; k <= 1; k++) {
      hand.oval(k === 0 ? butter : yolk, k * .048, 0, .043 - abs(k) * .016, .044, .052, .078, 0, k * .12);
    }
  } else {
    lower.rod(white, [0, .189, 0], [0, .243, 0], .086, .081);
    hand.box(0xd6f7f4, 0, 0, -.012, .19, .117, .158, .052);
    for (const k of [-1, 0, 1]) hand.box(white, k * .056, -.012, .062, .05, .078, .082, .024);
    hand.oval(sea, -s * .083, .006, .018, .043, .042, .066, 0, -s * .45);
  }
  leg.oval(chick ? deep : slate, 0, .016, .11, .121, .104, .214, .15);
  const knee=group(leg.mesh,'Knee',0,0,.24);
  const boot=part(knee,'Boot',0,0,-.24);
  boot.rod(chick ? orange : trim, [0, -.017, .24], [0, -.298, .234], .068, .059);
  if (chick) {
    boot.oval(orange, 0, -.323, .28, .102, .061, .142);
    for (const k of [-1, 0, 1]) boot.oval(0xffab3b, k * .059, -.326, .371, .044, .041, .081, 0, k * .24);
  } else {
    boot.box(white, 0, -.238, .242, .171, .189, .179, .068);
    boot.box(sea, 0, -.328, .287, .224, .143, .316, .061);
    boot.box(ink, 0, -.381, .291, .231, .061, .321, .03);
  }
  const shoulder = V(), elbow = V(), wrist = V(), axis = V();
  function pose(mesh, a, b) {
    mesh.position.copy(a);
    axis.subVectors(b, a);
    mesh.scale.y = axis.length() / .299;
    mesh.quaternion.setFromUnitVectors(up, axis.normalize());
  }
  return (t, breathing, work, hold, nap, done, step, read, scan) => {
    const cycle = t * 17.6 + s * 1.67 + .48 * sin(t * 5.3);
    const tap = work * (.5 + .5 * sin(cycle)) ** 2;
    const wave = done * (s === 1 ? 1 : .18);
    const sway = sin(t * 8 + s);
    const reach = .228 + .022 * sin(t * 2.16 + s) * work;
    shoulder.set(s * .226, .88 + breathing, .037);
    elbow.set(s * (.338 + .092 * hold + .15 * wave), .789 + breathing + .012 * tap - .096 * hold + .247 * wave,
      .284 - .166 * hold - .074 * wave);
    wrist.set(s * (reach + (.37 + .075 * sway) * wave + .245 * hold + .04 * nap),
      .871 + .031 * work - .053 * tap + (.443 + .032 * sway) * wave - .332 * hold - .01 * nap,
      .578 + .019 * work * cos(t * 2.56 + s) - .354 * hold - .282 * wave);
    if(read){
      wrist.y+=read*(.113+.037*s);
      wrist.z-=.061*read;
      elbow.y+=read*.067;
    }
    if(scan&&s>0){
      wrist.x=mix(wrist.x,.354,scan);
      wrist.y=mix(wrist.y,.934+.014*sin(t*18),scan);
      wrist.z=mix(wrist.z,.513+.091*sin(t*6),scan);
    }
    reachForFile(s,elbow,wrist,step);
    pose(upper.mesh, shoulder, elbow);
    pose(lower.mesh, elbow, wrist);
    hand.mesh.position.copy(wrist);
    hand.mesh.rotation.set(.13 + .23 * tap + hold - 1.52 * wave, -s * .23, s * (.075 + .34 * wave * sway));
    stride(leg.mesh,knee,s,.038 * sin(t * 2.4 + s) + hold * (.26 + .26 * sin(t * 6 + s * 1.45))
      + .14 * done * cos(t * 5.4 + s),step);
    leg.mesh.rotation.z = s * (.048 + .14 * hold);
  };
}

// The writer has round spectacles and a quill, the reviewer wears a pair of comet ears.
// Their faces share the seated rig so carrying, sleep and eye tracking work at every desk.
function specialist(body, head, eyes, mouth, plume, fox) {
  const fur = fox ? 0xf08a43 : 0xcbbcff, coat = fox ? deep : 0x6562b4;
  const trim = fox ? 0xfaac49 : 0x7395ef, liner = fox ? 0xffccb2 : 0x9485db;
  body.oval(coat, 0, .753, 0, .297, .272, .246);
  body.oval(ink, 0, .611, -.006, .267, .108, .225);
  body.oval(porcelain, 0, .8, .21, .123, .144, .051);
  for (const s of sides) {
    body.oval(trim, .071*s, .868, .24, .083, .05, .032, 0, s*.26, s*.25);
    body.oval(white, s*.145, .725, .207, .015);
  }
  body.oval(fox ? bronze : mint, 0, .862, .265, .036);
  head.oval(fur, 0, 0, 0, .46, .369, .396);
  head.oval(porcelain, 0, -.042, .15, .422, .282, .262);
  for (const s of sides) {
    if (fox) {
      head.rod(fur, [s*.26,.196,-.018],[s*.395,.498,-.04], .172, .034);
      head.oval(fur, s*.395, .497, -.04, .035);
      head.oval(liner, s*.33, .324, .068, .071, .134, .039, -.26, 0, -s*.406);
      head.add(new T.TorusGeometry(.133,.0125,7,30), ink, V(s*.16,.012,.422));
      head.rod(ink, [s*.283,.052,.42],[s*.446,.058,.039],.012);
    } else {
      head.oval(fur, s*.232,.336,-.062,.105,.236,.095,-.21,0,-s*.28);
      head.oval(liner, s*.238,.363,.009,.062,.178,.032,-.21,0,-s*.28);
      head.oval(coat, s*.424,.003,0,.076,.164,.167);
      head.oval(mint, s*.487,.012,.008,.019,.107,.109);
      head.wire(coat, [[s*.103,.132,.382],[s*.165,.155,.361],[s*.201,.146,.351]],.012);
    }
    const x=s*.16;
    head.oval(0xff9884, s*.258,-.106,.344,.066,.032,.017,0,s*.46);
    eyes.oval(ink,x,0,.404,.049,.067,.027);
    eyes.oval(white,x-.012,.022,.43,.014);
    eyes.oval(fox ? butter : mint,x+.014,-.024,.429,.008);
    mouth.wire(ink, [[0,.012,.416],[s*.036,-.011,.416],[s*.069,.001,.411]],.009);
  }
  head.oval(fox ? ink : 0x8460b4,0,-.069,.417,.033,.024,.02);
  if (fox) {
    head.rod(ink,[-.032,.03,.421],[.032,.03,.421],.013);
    head.oval(petrol, -.048,.306,-.037,.298,.111,.277,0,0,-.097);
    head.oval(deep, -.061,.396,-.037,.046,.042,.046);
    plume.oval(yolk,-.085,.093,.031,.056,.156,.031,0,0,-.61);
    plume.rod(bronze,[-.168,-.038,.048],[-.006,.208,.06],.01);
    plume.mesh.position.z=.091;
  } else {
    plume.mesh.position.set(0,.34,.09);
    plume.rod(coat,[0,-.03,0],[0,.127,0],.011);
    plume.oval(butter,0,.137,0,.099,.027,.03);
    plume.oval(butter,0,.137,0,.033,.104,.03);
    plume.oval(white,0,.137,.01,.046);
    head.oval(coat,0,.215,.314,.063,.063,.023);
    head.box(mint,0,.214,.337,.054,.054,.014,.01,.006,0,0,PI/4);
  }
}

export function makeAgent(id) {
  const chick = id === 'muse';
  const guest = id === 'gpt' || id === 'gemini';
  const root = new T.Group();
  root.name = guest ? (id === 'gpt' ? 'GPT' : 'Gemini') : chick ? 'Muse' : 'Codex';
  const {part, finish} = sculptor();
  const swing = group(root, 'Carry pivot', 0, 1.57, 0);
  const pose = group(swing, 'Seated', 0, -1.57, 0);
  const body = part(pose, 'Uniform');
  if (!guest) uniform(body, chick);
  const head = part(pose, 'Head', 0, 1.286);
  const eyes = part(head.mesh, 'Eyes', 0, .021, 0, !chick && !guest);
  const sleepy = part(head.mesh, 'Eyelids', 0, .016, 0, !chick && !guest);
  const mouth = part(head.mesh, 'Smile', 0, -.099, 0, !chick && !guest);
  const plume = part(head.mesh, chick ? 'Feathers' : 'Antenna', .214, chick ? .376 : .317, -.104);
  if (guest) specialist(body, head, eyes, mouth, plume, id === 'gpt');
  else if (chick) chickFace(head, eyes, mouth, plume);
  else botFace(head, eyes, mouth, plume);
  for (const s of sides) {
    const x = s * .16;
    const z = guest ? .414 : chick ? .389 : .443;
    const slope = chick ? s * .017 : 0;
    sleepy.wire(guest ? ink : chick ? 0x482f31 : mint, [[x - .05, -.014, z + slope], [x, .013, z + .003],
      [x + .05, -.014, z - slope]], chick ? .012 : .015);
  }
  const arcs = guest ? [] : headset(head, part, chick);
  const arms = sides.map(s => limb(part, pose, chick, s));
  const review=guest||chick;
  const sheet=review?part(pose,'Annotated page'):null;
  if(sheet){
    sheet.box(guest?petrol:orange,0,0,0,.516,.036,.374,.014);
    sheet.box(porcelain,0,.028,0,.48,.024,.341,.012);
    for(let i=0;i<4;i++) sheet.box(i===0?coral:blue,.04,.044,.099-i*.067,
      i===0?.153:.265,.007,.017,.003);
    sheet.box(yolk,-.221,.044,-.092,.087,.013,.048,.005);
  }
  finish();
  let previous, work = 0, hold = 0, nap = 0, done = 0, blink = 0, wheel = .3;
  function update(seconds, mode = 'idle', step=null) {
    const first = previous === undefined;
    const dt = first ? 0 : min(.15, max(0, seconds - previous));
    previous = seconds;
    const ease = first || seconds === 0 ? 1 : 1 - exp(-11 * dt);
    const t = seconds + (id === 'gpt' ? 3.17 : id === 'gemini' ? 4.3 : chick ? 0 : 1.76);
    work = mix(work, +(mode === 'work'), ease);
    hold = mix(hold, +(mode === 'hold'), ease);
    nap = mix(nap, +(mode === 'offline'), ease);
    done = mix(done, +(mode === 'done'), ease);
    const idle = max(0, 1 - work - nap - done - hold);
    const breath = .011 * sin(t * 2.22) + .008 * nap * sin(t * 1.52);
    const cheer = done * (.02 + .034 * sin(6.3 * t));
    const glance = sin(t * .89) * (.49 + .51 * cos(t * 1.39));
    const nod = sin(t * 3.8 + sin(t * 1.55));
    swing.rotation.z = .123 * sin(t * 4.94) * hold;
    swing.rotation.x = -.055 * cos(t * 5.12) * hold;
    body.mesh.position.y = breath * .48 + cheer * .58;
    head.mesh.position.set(.012 * sin(t * 1.2), 1.286 + breath + cheer - .051 * nap - .009 * work,
      .011 + .057 * work + .092 * nap);
    head.mesh.rotation.set(-.114 * idle + (.132 + .035 * nod) * work + .347 * nap - .12 * hold - .136 * done,
      .294 * idle * glance + .067 * work * sin(t * 2.1) + .067 * hold * cos(t * 4.9),
      .046 * sin(t * 1.46) + nap * .137 + .074 * done * sin(t * 5.8) - .038 * work * nod, 'YXZ');
    plume.mesh.rotation.z = .067 * sin(t * 3.2) + (hold * .2 + done * .15 + work * .043) * sin(t * 9.4);
    const pulse = (period, offset) => max(0, 1 - abs(((t + offset) % period) - .126) / .09);
    blink = max(pulse(4.71, 1.34), pulse(7.69, 2.65));
    eyes.mesh.scale.y = max(.065, (1 - blink) * (1 + .22 * hold - .065 * work));
    eyes.mesh.position.x = .018 * idle * glance + .008 * work * sin(t * 3.1);
    eyes.mesh.position.y = .021 - .015 * work + .012 * hold;
    sleepy.mesh.visible = max(nap, done) > .55;
    sleepy.mesh.rotation.z = nap > done ? PI : 0;
    eyes.mesh.visible = !sleepy.mesh.visible;
    mouth.mesh.position.y = -.099 - (chick ? .023 * hold + .023 * done * (.5 + .5 * nod) : 0);
    mouth.mesh.scale.y = 1 + .27 * done - .78 * nap;
    // Design Hub ldrs.ring-2: a quarter arc on a recessed track, no percentage implied.
    wheel = (wheel + tau * dt * work / .8) % tau;
    for (let i = 0; i < arcs.length; i++) {
      arcs[i].visible = nap < .8;
      arcs[i].rotation.z = sides[i] * wheel;
    }
    // Lean into a proof, then tip it toward the light. The coder alternates
    // between typing bursts and reading the left-hand screen with one hand on the mouse.
    const look=step?0:work*min(1,max(0,.67+1.45*sin(1.63*t)));
    const read=review?look:0,scan=review?0:look;
    if(sheet){
      sheet.mesh.visible=read>.03;
      sheet.mesh.scale.setScalar(min(1,read*3));
      sheet.mesh.position.set(.012,.937+.112*read,.633-.051*read);
      sheet.mesh.rotation.set(.16+.407*read+.055*sin(t*6),-.061*sin(t*4),.09*read);
    }
    head.mesh.rotation.x+=(step?.nod||0)+read*.153-scan*.152;
    head.mesh.rotation.y-=.54*scan+.128*read*sin(t*4.3);
    eyes.mesh.position.x-=.017*read*sin(t*4.3);
    for (const arm of arms) arm(t, breath + cheer * .55, work*(1-.92*read), hold, nap, done, step, read, scan);
  }
  // A freshly created figure also has a valid seated pose before its first frame.
  update(0, 'idle');
  previous = undefined;
  return {root, update};
}

// The archivist writes in a pocket notebook. The book and pencil share a local
// page plane, so the tip stays on the paper while both paws follow their props.
export function makeBuddy() {
  const root = new T.Group();
  root.name = 'WorkBuddy';
  const {part, finish} = sculptor();
  const fur = 0x2b293e, dark = 0x18192b, blush = 0xff998a, gold = 0xffbd45;
  const poppy = 0xe34547, vermilion = 0xff604d, denim = 0x396cb2;
  const carry = group(root, 'Carry pivot', 0, 1.59);
  const pose = group(carry, 'Seated', 0, -1.59);
  const body = part(pose, 'Denim smock');
  body.oval(porcelain, 0, .773, 0, .303, .285, .248);
  body.oval(denim, 0, .705, 0, .312, .215, .258);
  body.oval(0x21538b, 0, .612, 0, .3, .119, .243);
  body.oval(porcelain, 0, .685, -.243, .085, .081, .077);
  for (const s of sides) {
    body.wire(denim, [[s*.133,.788,.225],[s*.185,.949,.13],[s*.178,.978,-.074],
      [s*.112,.837,-.214]], .041, false);
    body.oval(gold, s*.143, .819, .22, .023, .023, .015);
    body.oval(gold, s*.108, .945, .196, .169, .048, .081, 0, s*.41, s*.27);
    body.oval(s < 0 ? yolk : orange, s*.049, .861, .265, .036, .072, .024, 0, 0, s*.5);
  }
  body.oval(orange, 0, .919, .249, .053, .048, .043);

  const head = part(pose, 'Panda', 0, 1.292);
  const eyes = part(head.mesh, 'Eyes');
  const lids = part(head.mesh, 'Eyelids');
  const leaves = part(head.mesh, 'Bamboo pin', .149, .415, .013);
  head.oval(0xfffbef, 0, 0, 0, .466, .376, .409);
  const rim = new T.TorusGeometry(.115, .012, 7, 32);
  for (const s of sides) {
    const x = s*.165;
    head.oval(fur, s*.359, .261, -.048, .151, .156, .109, -.1, s*.34);
    head.oval(0x71495b, s*.367, .27, .021, .094, .092, .051, -.1, s*.34);
    head.oval(blush, s*.365, .255, .046, .065, .056, .032, -.1, s*.34);
    head.oval(fur, s*.181, -.006, .362, .113, .151, .052, 0, s*.372, s*.526);
    head.oval(blush, s*.283, -.114, .297, .064, .029, .014, .207, s*.631);
    head.oval(fur, s*.135, .17, .347, .036, .013, .014, 0, s*.302, -s*.15);
    eyes.oval(dark, x, 0, .408, .049, .067, .023, 0, s*.35);
    eyes.oval(0xab6744, x, -.034, .422, .031, .018, .009, 0, s*.35);
    eyes.oval(white, x-.013, .025, .433+s*.005, .017);
    eyes.oval(white, x+.013, -.018, .433-s*.005, .007);
    lids.wire(0xffe6ba, [[x-.047,-.012,.426+s*.016],[x,.012,.43],
      [x+.047,-.012,.426-s*.016]], .01);
    head.add(rim, gold, V(x,.006,.438), V(1,1,1), new T.Quaternion().setFromAxisAngle(up, s*.301));
    head.wire(bronze, [[s*.276,.018,.403],[s*.396,.026,.26],[s*.462,.062,.079],
      [s*.454,.094,-.043]], .012, false);
    head.oval(gold, s*.279, .018, .402, .021);
    head.oval(porcelain, s*.042, -.103, .394, .071, .055, .044);
    head.wire(dark, [[0,-.105,.436],[s*.029,-.125,.437],[s*.061,-.111,.44]], .007);
  }
  head.wire(gold, [[-.055,.012,.469],[0,.028,.478],[.055,.012,.469]], .012, false);
  head.oval(dark, 0, -.071, .438, .046, .03, .023);
  head.oval(0x937783, -.011, -.061, .458, .014, .005, .005);
  // Beret tilted clear of both ears, with an enamel sprig above the button.
  head.oval(0xb02b44, -.043, .301, -.027, .288, .061, .272, 0, 0, .138);
  head.oval(poppy, -.064, .356, -.044, .306, .102, .282, -.046, 0, .154);
  head.oval(vermilion, -.056, .381, -.043, .279, .085, .256, -.046, 0, .154);
  head.oval(0xb02b44, -.087, .467, -.042, .043, .031, .042);
  leaves.oval(gold, 0, 0, 0, .048);
  leaves.oval(0x37ac75, .061, .061, .007, .042, .103, .026, -.23, 0, -.79);
  leaves.oval(0x9bce43, .005, .079, .024, .036, .092, .024, .24, 0, .211);

  const book = part(pose, 'Field notes');
  book.box(0x148b86, 0, -.022, 0, .423, .033, .312, .026, .014);
  book.box(porcelain, .006, -.001, 0, .396, .023, .292, .011);
  book.box(coral, .208, -.008, .077, .051, .009, .054, .004);
  const ring = new T.TorusGeometry(.034, .007, 5, 12);
  for (let k = -2; k <= 2; k++) {
    book.add(ring, gold, V(-.191,0,k*.054));
    book.rod(k === 2 ? poppy : 0x86adba, [-.117,.011,k*.047],[k === 2 ? .033 : .152,.011,k*.047],.004);
  }
  book.oval(fur, -.238, -.018, -.012, .087, .081, .087);
  book.oval(fur, -.165, .033, -.054, .054, .036, .048);
  // A page hinged to the spiral binding lifts as the pencil clears it.
  const turn=part(book.mesh,'Turning page',-.184,.021,0);
  turn.box(porcelain,.183,0,0,.367,.011,.281,.004);
  for(let i=-2;i<=2;i++)turn.box(i===2?poppy:0x86adba,.161,.007,i*.046,.213,.003,.009,.001);
  const pencil = part(book.mesh, 'Writing paw');
  pencil.rod(dark, [0,0,0], [.016,.023,.003], .002, .012);
  pencil.rod(0xf8bc7c, [.015,.022,.003],[.038,.055,.007], .011, .022);
  pencil.rod(yolk, [.038,.055,.007],[.181,.264,.034], .022);
  pencil.rod(0x527696, [.175,.255,.033],[.192,.28,.036],.024);
  pencil.rod(blush, [.192,.28,.036],[.207,.302,.039],.022);
  pencil.oval(fur, .127,.105,.011,.095,.08,.087);
  pencil.oval(fur, .073,.12,.052,.049,.039,.047);

  const axis = V();
  function align(mesh, start, end) {
    mesh.position.copy(start);
    axis.subVectors(end, start);
    mesh.scale.y = axis.length() / .3;
    mesh.quaternion.setFromUnitVectors(up, axis.normalize());
  }
  const arms = sides.map(s => {
    const leg = part(pose, 'Dangling boot', s*.151, .581, .113);
    leg.oval(denim, 0, 0, .108, .124, .116, .199);
    const knee=group(leg.mesh,'Knee',0,0,.231);
    const boot=part(knee,'Boot',0,0,-.231);
    boot.rod(fur, [0,0,.231],[0,-.29,.221],.084,.069);
    boot.rod(vermilion, [0,-.211,.224],[0,-.269,.222],.081);
    boot.oval(fur, 0,-.314,.282,.112,.092,.146);
    boot.oval(blush, 0,-.326,.412,.051,.038,.017);
    const sleeve = part(pose, 'Shoulder'), arm = part(pose, 'Forearm');
    sleeve.oval(fur, 0,.138,0,.105,.206,.107);
    sleeve.rod(denim,[0,.075,0],[0,.193,0],.113,.11);
    sleeve.rod(0x72aef1,[0,.176,0],[0,.201,0],.113);
    arm.oval(fur, 0,0,0,.087);
    arm.oval(fur, 0,.144,0,.081,.193,.083);
    const paw=part(pose,'Paw');
    paw.oval(fur,0,0,.024,.096,.076,.102);
    paw.oval(blush,0,.049,.051,.048,.037,.042);
    const shoulder = V(), elbow = V(), wrist = V();
    return (t, lift, hold, cheer, step) => {
      shoulder.set(s*.233, .874 + lift, .047);
      elbow.set(s*(.342 + .062*hold), .849 + lift + .065*cheer, .252 - .135*hold);
      if (s < 0) wrist.set(-.238, -.018, -.012);
      else wrist.set(.127,.105,.011).applyQuaternion(pencil.mesh.quaternion).add(pencil.mesh.position);
      wrist.applyQuaternion(book.mesh.quaternion).add(book.mesh.position);
      reachForFile(s,elbow,wrist,step);
      paw.mesh.visible=!!step;
      paw.mesh.position.copy(wrist);
      align(sleeve.mesh, shoulder, elbow);
      align(arm.mesh, elbow, wrist);
      stride(leg.mesh,knee,s,.046*sin(t*2.3+s) + hold*(.27+.263*sin(t*6.1+s*1.45)) + .15*cheer*cos(t*6+s),step);
      leg.mesh.rotation.z = s*(.047+.162*hold);
    };
  });
  finish();
  let previous, work=0, nap=0, hold=0, cheer=0;
  function update(seconds, mode='idle', step=null) {
    const dt = previous === undefined ? 0 : min(.15, max(0, seconds-previous));
    const ease = previous === undefined ? 1 : 1-exp(-11*dt);
    previous = seconds;
    const t = seconds + .876;
    work = mix(work, +(mode==='work'), ease);
    nap = mix(nap, +(mode==='offline'), ease);
    hold = mix(hold, +(mode==='hold'), ease);
    cheer = mix(cheer, +(mode==='done'), ease);
    const idle = max(0, 1-work-nap-hold-cheer);
    const glance = sin(.94*t)*cos(1.18*t);
    const lift = .012*sin(t*2.13) + nap*.007*sin(t*1.5) + cheer*(.026+.035*sin(t*6));
    carry.rotation.set(-.06*cos(t*5)*hold, 0, .143*sin(t*4.94)*hold);
    body.mesh.position.y = lift*.52;
    head.mesh.position.set(.009*sin(t*1.62), 1.302+lift-.046*nap, .013+.039*work+.055*nap);
    head.mesh.rotation.set(-.138*idle + (.232+.033*sin(t*4.6))*work + .317*nap - .176*hold - .165*cheer,
      .295*idle*glance + .07*work*sin(t*3.3), .051*sin(t*1.48)+.159*nap+.069*cheer*sin(7*t), 'YXZ');
    leaves.mesh.rotation.z = .075*sin(t*2.68) + (.23*hold+.18*cheer+.031*work)*sin(t*8.7);
    const blink = max(0, 1-abs((t%4.1)-.75)/.107);
    eyes.mesh.scale.y = max(.066, (1-blink)*(1+.24*hold-.087*work));
    eyes.mesh.position.set(.013*glance*idle+.006*sin(t*3.3)*work,.013*hold-.012*work,0);
    lids.mesh.visible = max(nap,cheer) > .55;
    lids.mesh.rotation.z = nap > cheer ? PI : 0;
    eyes.mesh.visible = !lids.mesh.visible;
    book.mesh.position.set(-.021,.994+lift*.57-.028*nap-.209*hold,.612-.248*hold);
    book.mesh.rotation.set(.114+.837*hold-.114*nap, -.158+.045*sin(t*2.3)*work, .026*sin(t*1.9));
    const line = (t*1.186)%1;
    const returnStroke = max(0, (line-.84)/.16);
    const travel = line/.84-returnStroke/.84;
    pencil.mesh.position.set(.128-.183*work*(1-travel)+.102*hold+.195*cheer,
      .016+.049*idle+.065*hold+.051*returnStroke*work+.009*work*cos(t*39)+cheer*(.201+.036*sin(t*6)),
      -.037+.013*work*sin(t*37)+.047*work*(Math.floor(t*1.186)%3-1)-.124*cheer);
    pencil.mesh.rotation.z = .079*work*sin(t*38)-.14*idle+.31*cheer*sin(8*t)-.49*hold;
    const leaf=(t*.2965)%1;
    turn.mesh.visible=work>.55&&leaf>.854;
    turn.mesh.rotation.z=PI*(leaf-.854)/.146;
    if(turn.mesh.visible)pencil.mesh.position.y+=.241*sin(turn.mesh.rotation.z);
    book.mesh.visible=!step;
    book.mesh.rotation.x+=work*.23*Math.pow(max(0,sin(t*1.34)),6);
    head.mesh.rotation.x+=step?.nod||0;
    for (const arm of arms) arm(t,lift,hold,cheer,step);
  }
  update(0);
  previous = undefined;
  return {root, update};
}

/*
Ear light motion adapted from Design Hub ldrs.ring-2, LDRS 1.1.9, Griffin Johnston.
https://github.com/GriffinJohnston/ldrs/tree/f759f65beb8ab4f4a1f010438072180693ca01ec

MIT License

Copyright (c) 2022 Griffin Johnston

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
