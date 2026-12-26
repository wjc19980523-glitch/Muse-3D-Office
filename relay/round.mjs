// 中转只保存加密箱和任务元数据。配对码、私钥、明文和本机证据始终留在两端。
import { ECDH, createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, GRANT = 30 * DAY;
const iso = t => new Date(t).toISOString();
const online = (r, t) => Number.isFinite(r.seen) && t >= r.seen && t - r.seen < 20_000;
const usedPair = id => createHash('sha256').update('pair:' + id).digest('base64url');
const crewNames = ['gpt', 'gemini', 'team', 'teamplus'];
const people = {g:'gpt', m:'gemini', c:'codex', b:'workbuddy'};
// 只接受确定的十二条路线，不允许请求随意拼接人员和顺序。
const smartRoutes = new Map(['g','m','c','b','gm','gc','mb','gb','gmb','mcb','gcb','gmcb']
  .map(code => ['smart' + code, [...code].map(letter => people[letter])]));
const versions = new Set(['v38','v38s','v38n','v38sn']);
const smartVersion = crew => versions.has(crew?.version);
const buddyBlocked = (crew, members) => crew?.version?.endsWith('n') && members.includes('workbuddy');
const routes = new Map([
  ['team', ['gpt', 'codex', 'workbuddy']],
  ['teamplus', ['gpt', 'gemini', 'codex', 'workbuddy']],
  ...smartRoutes
]);
const targetJoins = 'LEFT JOIN team_targets b ON b.id=j.id LEFT JOIN crew_targets c ON c.id=j.id LEFT JOIN smart_targets s ON s.id=j.id';
const targetColumns = 'COALESCE(s.target,c.target,b.target) AS target,COALESCE(s.stage,c.stage) AS stage,EXISTS (SELECT 1 FROM job_revisions x WHERE x.id=j.id) AS returned';
const packetFlag = 'EXISTS (SELECT 1 FROM job_packets k WHERE k.id=j.id AND k.grant_id=j.grant_id) AS has_packet';
export class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function requireThat(ok, status = 400, message = '请求格式不符') {
  if (!ok) throw new Refusal(status, message);
}
function fields(body, ...names) {
  requireThat(Object.keys(body).length === names.length && names.every(k => Object.hasOwn(body, k)));
}
function parseCrew(value) {
  requireThat(typeof value === 'string' && value.length <= 37);
  const states = value.split(',');
  const version = states.length === 5 ? states.pop() : undefined;
  requireThat(version === undefined || versions.has(version));
  requireThat(states.length === crewNames.length &&
    states.every(s => ['ready','paused','offline','setup'].includes(s)), 400, '员工状态格式错误');
  const crew = Object.fromEntries(crewNames.map((name, i) => [name, states[i]]));
  if (version) crew.version = version;
  return crew;
}
// 协作还需要所有参与者正式就绪，不能靠单独的协作开关提升权限。
function availability(r) {
  const states = {codex: r.ready ? 'ready' : 'paused', workbuddy: r.workbuddy, ...r.crew};
  for (const [target, members] of routes) {
    if (smartRoutes.has(target) ? !smartVersion(r.crew) : states[target] !== 'ready') continue;
    // n 仅屏蔽需要个人免费通道的路线，独立 WorkBuddy 仍以原有授权或测试状态为准。
    const short = r.crew.version?.includes('s') && members.includes('gpt') && members.includes('codex');
    states[target] = !short && !buddyBlocked(r.crew,members) && members.every(name => states[name] === 'ready') ? 'ready' : 'paused';
  }
  return states;
}
function canTake(states, target) {
  return states[target] === 'ready' || (target === 'workbuddy' && states[target] === 'test');
}
function uuid(x) {
  requireThat(typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x));
}
function binary(x, min, max) {
  requireThat(typeof x === 'string' && x.length >= min && x.length <= max && /^[\w-]+$/.test(x));
  const bytes = Buffer.from(x, 'base64url');
  requireThat(bytes.toString('base64url') === x);
  return bytes;
}
function publicKey(x) {
  const raw = binary(x, 87, 87);
  requireThat(raw.length === 65 && raw[0] === 4);
  // 使用 Node 内建 P-256 点解析器，同时拒绝长度正确但无效的输入。
  try { ECDH.convertKey(raw, 'prime256v1'); }
  catch { throw new Refusal(400, '公钥无效'); }
}
// 进度只取自已领取的首步、工作端确认的交接和终态。访客投影也只复用这三个字段。
function progressOf(j) {
  const members = routes.get(j.target);
  if (!members || !members.includes(j.stage)) return;
  return { members:[...members], stage:j.stage,...(j.returned?{revisionRound:1}:{}), completed:j.status === 'done' ? members.length : members.indexOf(j.stage) };
}
function metadata(j, crew) {
  const meta = { id: j.id, status: j.status, createdAt: iso(j.created) };
  if (j.has_paths) meta.hasPaths = true;
  if (j.has_packet) meta.hasPacket = true;
  if (j.target) meta.target = j.target;
  if (j.status === 'running' && j.stage && routes.has(j.target)) meta.stage = j.stage;
  if (j.stage && (smartRoutes.has(j.target) || smartVersion(crew))) meta.progress = progressOf(j);
  for (const [column, key] of [['started','startedAt'], ['ended','completedAt'], ['acked','ackAt']]) {
    if (j[column] != null) meta[key] = iso(j[column]);
  }
  return meta;
}

export function createStore(dbPath, now = Date.now, onTask) {
  const db = new DatabaseSync(dbPath, { allowExtension: false });
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA trusted_schema=OFF;
    PRAGMA journal_mode=DELETE;
    PRAGMA synchronous=FULL;
    PRAGMA secure_delete=ON;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS dispatch (k INTEGER PRIMARY KEY CHECK(k=1), data TEXT NOT NULL);
    INSERT OR IGNORE INTO dispatch VALUES (1,'{"ready":false,"pending":[]}');
    CREATE TABLE IF NOT EXISTS visitors (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS visitor_expiry ON visitors(expires);
    CREATE TABLE IF NOT EXISTS retired_sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS retired_pairs (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS used_ids (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS jobs (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, grant_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed','uncertain','cancelled')),
      created INTEGER NOT NULL, started INTEGER, ended INTEGER, acked INTEGER,
      box TEXT NOT NULL, result TEXT
    );
    CREATE TABLE IF NOT EXISTS team_targets (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      target TEXT NOT NULL CHECK(target='workbuddy')
    );
    CREATE TABLE IF NOT EXISTS crew_targets (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      target TEXT NOT NULL CHECK(target IN ('gpt','gemini','team','teamplus')),
      stage TEXT CHECK(stage IS NULL OR
        (target IN ('team','teamplus') AND stage IN ('gpt','codex','workbuddy')) OR
        (target='teamplus' AND stage='gemini'))
    );
    CREATE TABLE IF NOT EXISTS smart_targets (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      target TEXT NOT NULL CHECK(target IN (${[...smartRoutes.keys()].map(t => "'"+t+"'").join(',')})),
      stage TEXT CHECK(stage IS NULL OR
        ${Object.entries(people).map(([letter, name]) => "(stage='"+name+"' AND instr(substr(target,6),'"+letter+"')>0)").join(' OR ')})
    );
    CREATE UNIQUE INDEX IF NOT EXISTS single_running ON jobs(status) WHERE status='running';
    CREATE INDEX IF NOT EXISTS queue ON jobs(status,seq);
    CREATE INDEX IF NOT EXISTS job_expiry ON jobs(created);
    CREATE TABLE IF NOT EXISTS job_paths (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      grant_id TEXT NOT NULL, path_box TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS packet_readers (
      grant_id TEXT PRIMARY KEY, reader TEXT NOT NULL, updated INTEGER NOT NULL, stats TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS receipt_guards (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_runs (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      updated INTEGER NOT NULL, progress_box TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_presence (
      id TEXT PRIMARY KEY REFERENCES project_runs(id) ON DELETE CASCADE, roles TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_revisions (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS staff_logs (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      grant_id TEXT NOT NULL REFERENCES packet_readers(grant_id) ON DELETE CASCADE,
      sealed TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_packets (
      id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      grant_id TEXT NOT NULL REFERENCES packet_readers(grant_id) ON DELETE CASCADE,
      bytes INTEGER NOT NULL, packet TEXT NOT NULL, wrapped TEXT NOT NULL, owner_box TEXT NOT NULL
    );
  `);
  const statements = new Map();
  function sql(text) {
    if (!statements.has(text)) statements.set(text, db.prepare(text));
    return statements.get(text);
  }
  const getJob = (id, pairId) => sql(`SELECT j.*, ${targetColumns},${packetFlag} FROM jobs j ${targetJoins}
    WHERE j.id=? AND j.grant_id=?`).get(id, pairId);
  const paths = (id, pairId) => sql('SELECT path_box FROM job_paths WHERE id=? AND grant_id=?').get(id, pairId)?.path_box;
  const running = () => sql("SELECT id FROM jobs WHERE status='running'").get()?.id;
  const capacity = () => sql("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')").get().n < 5;
  const retire = (digest, t) => {
    sql('DELETE FROM visitors WHERE digest=?').run(digest);
    sql('INSERT OR REPLACE INTO retired_sessions VALUES(?,?)').run(digest, t + MINUTE);
  };
  function clearGrant(r, t) {
    if (r.owner) {
      sql('DELETE FROM visitors WHERE digest=?').run(r.owner.digest);
      sql('INSERT OR REPLACE INTO retired_pairs VALUES(?,?)').run(usedPair(r.owner.pairId), t + GRANT);
    }
    delete r.owner;
    r.pending = [];
    r.ready = false; delete r.workbuddy; delete r.crew;
    r.seen = null;
    sql('DELETE FROM packet_readers').run();
    sql('DELETE FROM jobs').run();
    sql('DELETE FROM used_ids').run();
  }
  // No task identifiers, job boxes, results, dates or arbitrary text enter the
  // notification channel. Record a transition only when the write takes effect.
  function stopped(id, owner, notices) {
    if (!id) return;
    sql('DELETE FROM project_runs WHERE id=?').run(id);
    if (!owner || !notices) return;
    const job=getJob(id,owner.pairId);
    if(job)notices.push({event:'uncertain',employee:job.stage??job.target??'codex'});
  }
  function sweep(r, t, notices) {
    if (r.owner && r.owner.until <= t) clearGrant(r, t);
    r.pending = r.pending.filter(p => p.until > t);
    if (!r.owner && r.keyUntil <= t) {
      delete r.workerKey;
      delete r.keyUntil;
    }
    sql('DELETE FROM visitors WHERE expires<=?').run(t);
    sql('DELETE FROM retired_sessions WHERE expires<=?').run(t);
    sql('DELETE FROM retired_pairs WHERE expires<=?').run(t);
    // 到期删除所有密文和详情，授权期内只留随机 ID 防止迟到的提交再次入队。
    sql('DELETE FROM jobs WHERE created<=?').run(t - DAY);
    sql('DELETE FROM packet_readers WHERE updated<=?').run(t - DAY);
    const expired=sql(`UPDATE jobs SET status='uncertain',ended=?,result='' WHERE status='running'
      AND NOT EXISTS (SELECT 1 FROM project_runs p WHERE p.id=jobs.id AND p.updated>? AND jobs.created>?)
      AND started<=CASE WHEN EXISTS (SELECT 1 FROM smart_targets WHERE id=jobs.id)
        OR EXISTS (SELECT 1 FROM crew_targets WHERE id=jobs.id AND target IN ('team','teamplus'))
      THEN ? ELSE ? END RETURNING id`).get(t, t - 45 * MINUTE, t - 23 * HOUR, t - 25 * MINUTE, t - 12 * MINUTE);
    stopped(expired?.id,r.owner,notices);
  }
  // 状态判断、入队、领取和写回都在同一个写事务，不在中途等待任何异步操作。
  function transact(fn) {
    const notices=[];
    db.exec('BEGIN IMMEDIATE');
    try {
      const t = now(), raw = sql('SELECT data FROM dispatch WHERE k=1').get().data;
      const r = JSON.parse(raw);
      sweep(r, t, notices);
      const reply = fn(r, t, notices);
      const updated = JSON.stringify(r);
      if (updated !== raw) sql('UPDATE dispatch SET data=? WHERE k=1').run(updated);
      db.exec('COMMIT');
      // Dispatch after commit only. Failure of the optional notifier cannot
      // turn a successful claim, handoff or finish into a retried request.
      if(onTask && r.owner && !r.owner.rotate)for(const notice of notices){
        try{onTask(r.owner.pairId,notice,r.owner.until)}catch{}
      }
      return reply;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function setStage(id, target, stage) {
    const change = smartRoutes.has(target) ? 'UPDATE smart_targets SET stage=? WHERE id=?' :
      'UPDATE crew_targets SET stage=? WHERE id=?';
    requireThat(sql(change).run(stage,id).changes === 1, 409, '找不到当前协作单');
  }
  function updateStage({owner,crew}, report, notices) {
    requireThat(typeof report === 'string');
    const [id, stage, ...extra] = report.split('|');
    uuid(id);
    const returning=extra.length===1&&extra[0]==='return'&&stage==='gpt';
    requireThat((returning||!extra.length) && ['gpt','gemini','codex','workbuddy'].includes(stage));
    const job = owner && getJob(id, owner.pairId);
    const route = routes.get(job?.target);
    requireThat(job?.status === 'running' && route, 409, '协作单未在执行');
    requireThat(route.includes(stage), 400, '该员工不参与此协作');
    const delta = route.indexOf(stage) - route.indexOf(job.stage);
    if(returning){
      requireThat(smartVersion(crew)&&route[0]==='gpt'&&route[1]==='gemini',409,'此路线不支持退回');
      requireThat(job.returned ? job.stage==='gpt' : job.stage==='gemini',409,'仅允许退回一次');
      if(!job.returned)sql('INSERT INTO job_revisions(id) VALUES(?)').run(id);
    }else requireThat(delta >= 0, 409, '协作阶段已更新');
    if(job.returned)requireThat(delta<=1,409,'须完成复核才能继续');
    requireThat(!buddyBlocked(crew,route), 409, 'WorkBuddy 协作通道不可用');
    if (smartRoutes.has(job.target)) {
      requireThat(smartVersion(crew) && delta <= 1, 409, '请用支持智能派单的工作端依次交接');
    }
    if (delta) {
      setStage(id,job.target,stage);
      notices.push({event:returning?'return':'handoff',employee:stage,from:job.stage});
    }
  }

  function worker(r, t, action, body, notices) {
    const { workerKey, pairId, clientKey, id, status, result } = body;
    publicKey(workerKey);
    // 启动时可能会重传上次的撤销请求，此时空库或过期库已经没有可撤销的授权。
    const alreadyEmpty = !r.workerKey && !r.owner && !r.pending.length && ['stop', 'revoke'].includes(action);
    if (workerKey !== r.workerKey && !alreadyEmpty) {
      requireThat(action === 'poll' && !online(r, t) && !r.owner && !r.pending.length,
        409, '当前配对或心跳属于另一台工作端');
      r.workerKey = workerKey;
    }
    const matchOwner = () => {
      uuid(pairId);
      requireThat(r.owner?.pairId === pairId, 403, '配对无效或已撤销');
    };
    const reply = {};
    switch (action) {
      case 'poll': {
        const hasCrew = Object.hasOwn(body,'crew'), hasStage = Object.hasOwn(body,'stage');
        const hasBuddy = Object.hasOwn(body,'workbuddy'), hasProjects = Object.hasOwn(body,'projects');
        requireThat(!hasProjects || (['v42','v43'].includes(body.projects)&&hasCrew));
        if(hasProjects)r.projects=body.projects==='v43'?43:42;else delete r.projects;
        fields(body,'workerKey','ready',...(hasBuddy ? ['workbuddy'] : []),
          ...(hasCrew ? ['crew'] : []), ...(hasStage ? ['stage'] : []), ...(hasProjects ? ['projects'] : []));
        requireThat(typeof body.ready === 'boolean' && (!hasCrew || hasBuddy) && (!hasStage || hasCrew));
        if (hasBuddy) {
          requireThat(['setup','offline','paused','test','ready'].includes(body.workbuddy));
          r.workbuddy=body.workbuddy;
        } else delete r.workbuddy;
        if (hasCrew) r.crew = parseCrew(body.crew);
        else delete r.crew;
        if (hasStage) updateStage(r, body.stage, notices);
        r.seen = t;
        r.keyUntil = t + GRANT;
        r.ready = body.ready;
        if (r.owner) {
          const grant = r.owner.pairId;
          reply.activeCount = sql("SELECT COUNT(*) AS n FROM jobs WHERE grant_id=? AND status IN ('queued','running')").get(grant).n;
          reply.acknowledged = sql(`SELECT id,acked FROM jobs WHERE grant_id=? AND acked IS NOT NULL
            ORDER BY acked DESC,seq DESC LIMIT 100`).all(grant).map(j => ({ id: j.id, ackAt: iso(j.acked) }));
          reply.missingPaths = sql(`SELECT j.id FROM jobs j WHERE j.grant_id=? AND j.status='done'
            AND NOT EXISTS (SELECT 1 FROM job_paths p WHERE p.id=j.id AND p.grant_id=j.grant_id)
            ORDER BY j.seq DESC LIMIT 50`).all(grant).map(j => j.id);
          reply.missingPackets = sql(`SELECT j.id FROM jobs j WHERE j.grant_id=? AND j.status='done'
            AND NOT EXISTS (SELECT 1 FROM job_packets k WHERE k.id=j.id AND k.grant_id=j.grant_id)
            ORDER BY j.seq DESC LIMIT 50`).all(grant).map(j => j.id);
        }
        break;
      }
      case 'approve': {
        fields(body, 'workerKey', 'pairId', 'clientKey');
        uuid(pairId);
        publicKey(clientKey);
        requireThat(online(r, t), 409, '请先恢复工作端心跳');
        if (r.owner?.pairId === pairId && r.owner.clientKey === clientKey) break;
        const p = r.pending.find(p => p.pairId === pairId && p.clientKey === clientKey);
        requireThat(!r.owner && p, 403, '配对申请已失效或密钥不匹配');
        r.owner = { ...p, rotate: true, until: t + GRANT };
        requireThat(sql('UPDATE visitors SET expires=? WHERE digest=?').run(r.owner.until, p.digest).changes === 1,
          403, '浏览器会话已过期');
        r.pending = [];
        break;
      }
      case 'claim': {
        const modern = Object.hasOwn(body,'crew');
        fields(body, 'workerKey', 'pairId', ...(modern ? ['crew'] : []));
        matchOwner();
        if (modern) {
          const claimCrew = parseCrew(body.crew);
          requireThat(r.crew && claimCrew.version === r.crew.version && crewNames.every(n => claimCrew[n] === r.crew[n]),
            409,'员工状态已变化，请刷新心跳');
        }
        if (running()) break;
        // 保留原版领单协议，但未声明 crew 的调用永远看不到新目标的密文。
        const states = availability(r);
        const eligible = target => (modern || target === 'codex' || target === 'workbuddy') && canTake(states,target);
        requireThat(online(r, t) && Object.keys(states).some(eligible), 409, '工作端未就绪');
        // 队列至多五项，按原始顺序跳过暂时不可执行的目标。
        const j = sql(`SELECT j.id,j.created,j.box,${targetColumns} FROM jobs j ${targetJoins}
          WHERE j.grant_id=? AND j.status='queued' ORDER BY j.seq`).all(pairId)
          .find(row => eligible(row.target ?? 'codex'));
        if (!j) break;
        requireThat(sql("UPDATE jobs SET status='running',started=? WHERE id=? AND status='queued'").run(t, j.id).changes === 1, 409);
        if (routes.has(j.target)) setStage(j.id,j.target,routes.get(j.target)[0]);
        notices.push({event:'start',employee:routes.get(j.target)?.[0]??j.target??'codex'});
        reply.claim = { id: j.id, box: j.box, createdAt: iso(j.created), ...(j.target ? {target:j.target} : {}) };
        break;
      }
      // Only an authenticated worker can extend its own in-flight Codex job. The relay
      // never sees the project alias, step names, evidence or source code.
      case 'project': {
        const hasRoles=Object.hasOwn(body,'roles');
        fields(body,'workerKey','pairId','id','progressBox',...(hasRoles?['roles']:[]));
        requireThat(!hasRoles||r.projects===43&&['gpt','both'].includes(body.roles));
        matchOwner();uuid(id);binary(body.progressBox,40,8192);
        const j=getJob(id,pairId);
        requireThat([42,43].includes(r.projects) && !j?.target && j?.status==='running' && j.created>t-23*HOUR,
          409,'持续开发单已停止或接近过期');
        sql('INSERT INTO project_runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,progress_box=excluded.progress_box')
          .run(id,t,body.progressBox);
        if(hasRoles)sql('INSERT INTO project_presence VALUES(?,?) ON CONFLICT(id) DO UPDATE SET roles=excluded.roles').run(id,body.roles);
        else sql('DELETE FROM project_presence WHERE id=?').run(id);
        reply.projectConfirmed=id;
        break;
      }
      case 'finish': {
        const guarded=Object.hasOwn(body,'reportHash');
        fields(body, 'workerKey', 'pairId', 'id', 'status', 'result',...(guarded?['reportHash']:[]));
        if(guarded)requireThat(status==='done'&&typeof body.reportHash==='string'&&/^[a-f0-9]{64}$/.test(body.reportHash));
        matchOwner();
        uuid(id);
        requireThat(['done', 'failed', 'uncertain'].includes(status));
        if (result !== '' || status === 'done') binary(result, 40, 196608);
        const j = getJob(id, pairId);
        requireThat(j, 404, '任务不存在或已过期');
        if (j.status === 'running') {
          if (status === 'done' && smartRoutes.has(j.target)) {
            requireThat(j.stage === smartRoutes.get(j.target).at(-1), 409, '智能任务尚未交接到最后一步');
          }
          sql('DELETE FROM project_runs WHERE id=?').run(id);
          sql('UPDATE jobs SET status=?,ended=?,result=? WHERE id=?').run(status, t, result, id);
          if(guarded)sql('INSERT INTO receipt_guards(id,digest) VALUES(?,?)').run(id,body.reportHash);
          notices.push({event:status,employee:j.stage??j.target??'codex'});
        } else {
          requireThat(j.status === status && j.result === result &&
            sql('SELECT digest FROM receipt_guards WHERE id=?').get(id)?.digest===body.reportHash, 409, '无法覆盖原任务状态或结果');
        }
        reply.confirmed = id;
        break;
      }
      case 'log': {
        fields(body,'workerKey','pairId','id','reader','sealed');
        matchOwner();uuid(body.id);binary(body.reader,43,43);binary(body.sealed,40,16384);
        requireThat(sql('SELECT 1 FROM packet_readers WHERE grant_id=? AND reader=?').get(pairId,body.reader)&&
          getJob(body.id,pairId),409,'仅支持有效任务记录');
        sql('INSERT INTO staff_logs(id,grant_id,sealed) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed WHERE grant_id=excluded.grant_id')
          .run(body.id,pairId,body.sealed);
        reply.logged=body.id;
        break;
      }
      case 'reader': {
        fields(body,'workerKey','pairId','reader','stats');
        matchOwner();
        binary(body.reader,43,43);
        binary(body.stats,40,65536);
        // 变更手机密钥时级联清除旧资料包，保留原始派单、密文回执和已读状态。
        sql('DELETE FROM packet_readers WHERE grant_id=? AND reader<>?').run(pairId,body.reader);
        sql(`INSERT INTO packet_readers(grant_id,reader,updated,stats) VALUES(?,?,?,?)
          ON CONFLICT(grant_id) DO UPDATE SET updated=excluded.updated,stats=excluded.stats`)
          .run(pairId,body.reader,t,body.stats);
        reply.readerConfirmed = true;
        break;
      }
      case 'packet': {
        fields(body,'workerKey','pairId','id','reader','packet','wrapped','ownerBox');
        matchOwner();
        uuid(id);
        const {reader,packet,wrapped,ownerBox} = body;
        binary(reader,43,43);
        requireThat(sql('SELECT 1 FROM packet_readers WHERE grant_id=? AND reader=?').get(pairId,reader),
          409,'只读授权已变化，请重新同步');
        const job = sql('SELECT status FROM jobs WHERE id=? AND grant_id=?').get(id,pairId);
        requireThat(job,404,'任务不存在或已过期');
        requireThat(job.status === 'done',409,'仅能为已完成任务补充资料包');
        binary(packet,40,524288);
        binary(wrapped,40,2048);
        binary(ownerBox,40,2048);
        const bytes = packet.length + wrapped.length + ownerBox.length;
        const created = sql(`INSERT INTO job_packets(id,grant_id,bytes,packet,wrapped,owner_box)
          VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(id,pairId,bytes,packet,wrapped,ownerBox);
        if (!created.changes) {
          requireThat(sql(`SELECT 1 FROM job_packets WHERE id=? AND grant_id=? AND bytes=?
            AND packet=? AND wrapped=? AND owner_box=?`).get(id,pairId,bytes,packet,wrapped,ownerBox),
            409,'不能覆盖已经保存的资料包');
        }
        reply.packetConfirmed = id;
        break;
      }
      case 'paths': {
        fields(body, 'workerKey', 'pairId', 'id', 'pathBox');
        matchOwner();
        uuid(id);
        binary(body.pathBox, 40, 16384);
        const job = sql('SELECT status FROM jobs WHERE id=? AND grant_id=?').get(id, pairId);
        requireThat(job, 404, '任务不存在或已过期');
        requireThat(job.status === 'done', 409, '仅能为已完成任务补充路径');
        // 附加密文独立保存，不更新原结果、确认时间或过期时间。原单删除时同步清除。
        const saved = paths(id, pairId);
        if (saved === undefined) {
          sql('INSERT INTO job_paths(id,grant_id,path_box) VALUES(?,?,?)').run(id, pairId, body.pathBox);
        } else requireThat(saved === body.pathBox, 409, '不能覆盖已经保存的路径');
        reply.pathsConfirmed = id;
        break;
      }
      case 'stop':
        fields(body, 'workerKey');
        r.seen = null;
        r.ready = false;
        if (smartVersion(r.crew)) {
          // 显式停止和心跳到期都应向原配对返回空路线，不会误报为未升级。
          for (const member of crewNames) r.crew[member] = 'offline';
          r.workbuddy = 'offline';
        } else { delete r.workbuddy; delete r.crew; }
        r.pending = [];
        sql("UPDATE jobs SET status='cancelled',ended=? WHERE status='queued'").run(t);
        stopped(sql("UPDATE jobs SET status='uncertain',ended=?,result='' WHERE status='running' RETURNING id").get(t)?.id,r.owner,notices);
        break;
      case 'revoke':
        fields(body, 'workerKey');
        clearGrant(r, t);
        break;
      default: throw new Refusal(404, '接口不存在');
    }
    reply.paired = !!r.owner;
    reply.pending = r.pending.map(p => ({ pairId: p.pairId, clientKey: p.clientKey, expiresAt: iso(p.until) }));
    if (r.owner) {
      reply.pairId = r.owner.pairId;
      reply.clientKey = r.owner.clientKey;
      reply.expiresAt = iso(r.owner.until);
      reply.runningId = running();
    }
    return reply;
  }

  function pair(r, t, digest, body) {
    fields(body, 'pairId', 'clientKey');
    const { pairId, clientKey } = body;
    uuid(pairId);
    publicKey(clientKey);
    requireThat(!r.owner && online(r, t), 409, '本机已配对或离线');
    requireThat(clientKey !== r.workerKey, 400, '浏览器公钥无效');
    const existing = r.pending.find(p => p.digest === digest);
    if (existing?.pairId === pairId && existing.clientKey === clientKey) return;
    requireThat(!existing && !r.pending.some(p => p.pairId === pairId || p.clientKey === clientKey) &&
      !sql('SELECT 1 FROM retired_pairs WHERE digest=?').get(usedPair(pairId)), 409, '请勿重复申请配对');
    requireThat(r.pending.length < 12, 429, '申请已满，请稍后重试');
    r.pending.push({ digest, pairId, clientKey, until: t + 5 * MINUTE });
    sql('UPDATE visitors SET expires=? WHERE digest=?').run(t + HOUR, digest);
  }

  function browserAction(r, t, digest, action, body) {
    if (action === 'state') return;
    if (action === 'pair') return pair(r, t, digest, body);
    const { pairId, id, box } = body;
    if (action === 'revoke') {
      fields(body, 'pairId');
      uuid(pairId);
      if (!r.owner) {
        const pending = r.pending.find(p => p.digest === digest && p.pairId === pairId);
        requireThat(pending, 403, '未找到本浏览器的授权');
        r.pending = r.pending.filter(p => p !== pending);
        return;
      }
      requireThat(r.owner.digest === digest && r.owner.pairId === pairId, 403, '无权撤销此授权');
      return clearGrant(r, t);
    }
    requireThat(r.owner?.digest === digest && !r.owner.rotate, 403, '请先与本机配对');
    uuid(id);
    const grant = r.owner.pairId;
    const j = getJob(id, grant);
    if (action === 'submit') {
      const buddy=body.target==='workbuddy';
      if (Object.hasOwn(body,'target')) {
        fields(body,'pairId','id','box','target');
        requireThat(buddy || crewNames.includes(body.target) || smartRoutes.has(body.target),400,'未知员工');
      } else fields(body,'pairId','id','box');
      requireThat(pairId === grant, 403, '配对已变更');
      binary(box, 40, 65536);
      if (j) {
        requireThat(j.box === box && (j.target??'codex')===(body.target??'codex'),409,'任务号已使用且内容不一致');
        return;
      }
      requireThat(!sql('SELECT 1 FROM used_ids WHERE id=?').get(id), 410, '原任务已过期，无法重复提交');
      requireThat(online(r,t) && canTake(availability(r),body.target ?? 'codex'),409,buddy?'WorkBuddy 未授权或未就绪':'工作端或所选员工未就绪');
      if(buddy && r.workbuddy==='test')requireThat(!sql("SELECT 1 FROM team_targets JOIN jobs USING(id) WHERE status IN ('queued','running')").get(),409,'测试任务已在处理');
      requireThat(capacity(), 409, '队列已满，请等待现有任务完成');
      sql('INSERT INTO used_ids VALUES(?)').run(id);
      sql("INSERT INTO jobs(id,grant_id,status,created,box) VALUES(?,?,'queued',?,?)").run(id, grant, t, box);
      if(buddy)sql('INSERT INTO team_targets VALUES(?,?)').run(id,body.target);
      else if (smartRoutes.has(body.target)) sql('INSERT INTO smart_targets(id,target) VALUES(?,?)').run(id,body.target);
      else if (body.target) sql('INSERT INTO crew_targets(id,target) VALUES(?,?)').run(id,body.target);
      return;
    }
    fields(body, 'id',...(action==='ack'&&Object.hasOwn(body,'receipt')?['receipt']:[]));
    requireThat(j, 404, '任务不存在或已过期');
    switch (action) {
      case 'packet':
      case 'read': {
        const pathBox = paths(id, grant);
        let extra;
        if (action === 'packet') {
          requireThat(j.status === 'done' && j.has_packet,404,'资料包不可用');
          extra = sql('SELECT packet,wrapped FROM job_packets WHERE id=? AND grant_id=?').get(id,grant);
        }
        return { ...metadata(j,r.crew), box: j.box, ...(j.result ? { result: j.result } : {}),
          ...(pathBox ? { hasPaths: true, pathBox } : {}), ...extra };
      }
      case 'cancel':
        requireThat(j.status === 'queued', 409, '只能取消排队中的任务');
        sql("UPDATE jobs SET status='cancelled',ended=? WHERE id=?").run(t, id);
        break;
      case 'ack': {
        requireThat(['done', 'failed', 'uncertain'].includes(j.status), 409, '尚无可确认的结果');
        const guard=sql('SELECT digest FROM receipt_guards WHERE id=?').get(id);
        requireThat(guard?j.has_packet&&body.receipt===guard.digest:!Object.hasOwn(body,'receipt'),409,'请先核对本单平台核验单');
        sql('UPDATE jobs SET acked=? WHERE id=? AND acked IS NULL').run(t, id);
        break;
      }
      default: throw new Refusal(404, '接口不存在');
    }
  }

  // Project only the current activity, never a job, credential, member limit or pause reason.
  function teamPresence(r, connected) {
    const active = r.owner ? sql(`SELECT ${targetColumns},j.status,(SELECT roles FROM project_presence pp WHERE pp.id=j.id) roles
      FROM jobs j ${targetJoins}
      WHERE j.grant_id=? AND j.status IN ('queued','running')`).all(r.owner.pairId) : [];
    const activityByName = new Map();
    let progress;
    for (const row of active) {
      if(row.roles&&row.status==='running'&&!row.target){
        activityByName.set('gpt','running');
        if(row.roles==='both')activityByName.set('codex','running');
        continue;
      }
      const route = routes.get(row.target) ?? [row.target ?? 'codex'];
      if (row.status === 'running' && connected && smartVersion(r.crew)) progress = progressOf(row);
      const from = row.status === 'running' && row.stage ? route.indexOf(row.stage) : 0;
      // 一个主单只在当前员工处显示执行中，后续员工排队，已交接员工不再占用。
      for (let i=from; i<route.length; i++) {
        if (activityByName.get(route[i]) !== 'running') {
          activityByName.set(route[i], i === from ? row.status : 'queued');
        }
      }
    }
    function activity(target, fallback) {
      if (!connected) return 'offline';
      return activityByName.get(target) ?? fallback;
    }
    const buddy = ['ready','test'].includes(r.workbuddy) ? 'idle'
      : ['setup','paused'].includes(r.workbuddy) ? 'paused' : 'offline';
    const presence = {
      muse: !r.owner ? 'unpaired' : active.length ? 'dispatching' : 'paired',
      codex: activity('codex', r.ready ? 'idle' : 'paused'),
      workbuddy: activity('workbuddy', buddy)
    };
    if (r.crew) {
      for (const name of ['gpt','gemini']) {
        presence[name] = activity(name, r.crew[name] === 'ready' ? 'idle' : r.crew[name]);
      }
    }
    return progress ? {presence,progress} : {presence};
  }

  function browserState(r, t, digest, detail) {
    const connected = online(r, t);
    const activity = teamPresence(r, connected);
    // A separate allowlist keeps any newly added private fields out of visitor responses.
    if (r.owner && r.owner.digest !== digest) return { phase: 'occupied', online: connected, ...activity };
    const room = capacity();
    const info = { phase: 'new', online: connected, ...activity, ready: connected && r.ready && room,
      workerKey: r.workerKey };
    if (r.owner) {
      if(connected&&[42,43].includes(r.projects))info.projects=r.projects;
      const list = sql(`SELECT j.id,${targetColumns},j.status,j.created,j.started,j.ended,j.acked,p.id IS NOT NULL AS has_paths,${packetFlag}
        FROM jobs j ${targetJoins} LEFT JOIN job_paths p ON p.id=j.id AND p.grant_id=j.grant_id
        WHERE j.grant_id=? ORDER BY j.seq DESC LIMIT 50`);
      const states = availability(r);
      if (smartVersion(r.crew)) {
        info.smart = connected && room ? [...smartRoutes.keys()].filter(name => canTake(states,name)) : [];
      }
      for (const name of ['workbuddy', ...crewNames]) {
        if (states[name]) info[name] = !connected ? 'offline' : !room ? 'paused' : states[name];
      }
      return { ...info, phase: 'paired', pairId: r.owner.pairId, expiresAt: iso(r.owner.until),
        jobs: list.all(r.owner.pairId).map(j => {
          const meta=metadata(j,r.crew);
          if(j.status==='running'&&!j.target){
            const live=sql('SELECT progress_box FROM project_runs WHERE id=?').get(j.id);
            if(live)meta.projectBox=live.progress_box;
          }
          return meta;
        }), detail };
    }
    const p = r.pending.find(p => p.digest === digest);
    if (p) return { ...info, phase: 'pending', pairId: p.pairId, expiresAt: iso(p.until) };
    return info;
  }

  function browser(r, t, action, body, digest, replacement) {
    let renew = false, maxAge = GRANT / 1000;
    function issue(expires) {
      digest = replacement;
      sql('INSERT INTO visitors VALUES(?,?)').run(digest, expires);
      renew = true;
    }
    if (!digest || !sql('SELECT 1 FROM visitors WHERE digest=?').get(digest)) {
      requireThat(action === 'state', 403, '浏览器会话已失效，请刷新页面');
      // 并发标签页的旧请求不能另发 Cookie 覆盖刚批准的新会话。
      requireThat(!digest || !sql('SELECT 1 FROM retired_sessions WHERE digest=?').get(digest),
        409, '会话正在更新，请稍后刷新');
      requireThat(sql('SELECT COUNT(*) AS n FROM visitors').get().n < 1000, 429, '请求过多，请稍后再试');
      issue(t + HOUR);
    }
    if (r.owner?.digest === digest && r.owner.rotate) {
      requireThat(action === 'state', 409, '请先刷新以完成配对');
      retire(digest, t);
      issue(r.owner.until);
      maxAge = Math.max(1, Math.floor((r.owner.until - t) / 1000));
      r.owner.digest = digest;
      r.owner.rotate = false;
    }
    const hadGrant = !!r.owner;
    const detail = browserAction(r, t, digest, action, body);
    if (hadGrant && !r.owner) issue(t + HOUR);
    return { state: browserState(r, t, digest, detail), renew, maxAge };
  }
  // Only allow the independently authenticated resource panel to read aggregate counts.
  // The pairing must still belong to this worker at the moment of every operation.
  function binding(workerKey) {
    const r = JSON.parse(sql('SELECT data FROM dispatch WHERE k=1').get().data);
    if (!r.owner || r.owner.rotate || r.owner.until <= now() ||
        (workerKey !== undefined && r.workerKey !== workerKey)) return null;
    return r.owner.pairId;
  }
  function pickup(body) {
    const detail = Object.hasOwn(body,'id');
    const office=body.office===true;
    fields(body,'token',...(detail ? ['id'] : []),...(office?['office']:[]));
    const {token,id} = body;
    const allowed = ok => requireThat(ok,403,'无法读取资料');
    allowed(typeof token === 'string' && /^[\w-]{43}$/.test(token) && Buffer.from(token,'base64url').toString('base64url') === token);
    if (detail) uuid(id);
    const presented = createHash('sha256').update(token,'utf8').digest();
    // 同一只读快照内核对授权并取包，不建立访客会话，不续期，不触发已读。
    db.exec('BEGIN');
    try {
      const pairId = binding(), since = now() - DAY;
      const entry = pairId && sql('SELECT reader FROM packet_readers WHERE grant_id=? AND updated>?').get(pairId,since);
      const expected = entry ? Buffer.from(entry.reader,'base64url') : Buffer.alloc(32);
      allowed(timingSafeEqual(presented,expected) && entry);
      const response = {pairId,stats:sql('SELECT stats FROM packet_readers WHERE grant_id=?').get(pairId).stats};
      if(office){
        const dispatch=JSON.parse(sql('SELECT data FROM dispatch WHERE k=1').get().data);
        const connected=online(dispatch,now());
        response.office={online:connected,runningId:running()??null,...teamPresence(dispatch,connected)};
        const rows=sql(`SELECT j.id,l.sealed FROM jobs j INNER JOIN staff_logs l ON l.id=j.id AND l.grant_id=j.grant_id
          WHERE j.grant_id=? AND j.created>? ORDER BY j.seq DESC LIMIT 50`).all(pairId,since);
        response.stats={box:response.stats,rows};
      }
      const valid = ` FROM jobs j INNER JOIN job_packets k ON k.id=j.id AND k.grant_id=j.grant_id
        WHERE j.grant_id=? AND j.status='done' AND j.created>?`;
      response.jobs = sql('SELECT j.id,j.ended' + valid + ' ORDER BY j.ended DESC,j.seq DESC')
        .all(pairId,since).map(j => ({id:j.id,completedAt:iso(j.ended)}));
      if (detail) {
        const row = sql('SELECT k.packet,k.owner_box' + valid + ' AND j.id=?').get(pairId,since,id);
        allowed(row);
        response.detail = {id, packet:row.packet, ownerBox:row.owner_box};
      }
      db.exec('COMMIT');
      return response;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const sums = `SELECT count(*) AS n, coalesce(sum(length(j.box)+coalesce(length(j.result),0)
    +coalesce(length(p.path_box),0)+coalesce(k.bytes,0)+coalesce(length(l.sealed),0)),0) AS bytes
    FROM jobs j LEFT JOIN job_paths p ON j.id=p.id AND j.grant_id=p.grant_id
    LEFT JOIN job_packets k ON j.id=k.id AND j.grant_id=k.grant_id LEFT JOIN staff_logs l ON j.id=l.id AND j.grant_id=l.grant_id`;
  function counts() {
    const page = sql('PRAGMA page_size').get().page_size;
    const live = sql(sums).get();
    return {
      dbBytes: page * sql('PRAGMA page_count').get().page_count,
      freeBytes: page * sql('PRAGMA freelist_count').get().freelist_count,
      taskCount: live.n, cipherBytes: live.bytes + sql('SELECT coalesce(sum(length(stats)),0) AS bytes FROM packet_readers').get().bytes,
      activeCount: sql("SELECT count(*) AS n FROM jobs WHERE status IN ('queued','running')").get().n
    };
  }
  function cleanExpired(pairId) {
    // Same policy as the periodic sweep. No VACUUM, no path supplied by a client.
    db.exec('BEGIN IMMEDIATE');
    let result;
    try {
      const t = now();
      requireThat(pairId && binding() === pairId, 403, '资源中心授权失效');
      requireThat(!sql("SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1").get(),
        409, '任务排队或执行中，请等空闲时再清理');
      const old = sql(sums + ' WHERE j.created<=?').get(t - DAY);
      const stale = sql(`SELECT coalesce(sum(length(r.stats)),0) + coalesce(sum(
        (SELECT sum(k.bytes) FROM job_packets k JOIN jobs j ON j.id=k.id WHERE k.grant_id=r.grant_id AND j.created>?)
        ),0) AS bytes FROM packet_readers r WHERE r.updated<=?`).get(t - DAY,t - DAY);
      const sessions = sql('SELECT count(*) AS n FROM visitors WHERE expires<=?').get(t).n;
      const raw = sql('SELECT data FROM dispatch WHERE k=1').get().data;
      const r = JSON.parse(raw);
      sweep(r,t);
      if (JSON.stringify(r) !== raw) sql('UPDATE dispatch SET data=? WHERE k=1').run(JSON.stringify(r));
      result = {at:t, jobs:old.n, sessions, bytes:old.bytes+stale.bytes};
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    db.exec('PRAGMA shrink_memory');
    return result;
  }
  return {
    binding, counts, cleanExpired, pickup,
    worker: (action, body) => transact((r, t, notices) => worker(r, t, action, body, notices)),
    browser: (action, body, digest, replacement) =>
      transact((r, t) => browser(r, t, action, body, digest, replacement)),
    sweep: () => transact(() => {}),
    close: () => db.close()
  };
}
