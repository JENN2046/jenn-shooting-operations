import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const digest=x=>createHash('sha256').update(x).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const ticketPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const key=/^[A-Za-z0-9_.:-]{1,160}$/;
const root='/api/v3/kaka';
const cookieName='jso_kaka_r1a';
const err=(status,code)=>Object.assign(new Error(code),{status,code});
const exact=(o,...fields)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===fields.sort().join(',');
const statusMap={shooting:'拍摄中',blocked:'受阻',completed:'已完成',cancelled:'已取消',scheduled:'待开始'};
const sampleMap={arrivedVerified:'样品已确认'};
const safeText=(x,cap=1200)=>typeof x==='string'?x.slice(0,cap):'';

export function readKakaOrderFacts(db,orderId,now=Date.now()) {
  db.exec('BEGIN');
  try {
    const order=db.prepare('SELECT name,request_lifecycle,sample_status FROM requests_v2 WHERE id=?').get(orderId);
    if(!order)return null;
    const sessions=db.prepare(`SELECT s.planned_start AS startsAt,s.planned_end AS endsAt,
      (SELECT r.status FROM production_runs r WHERE r.schedule_item_id=s.id AND r.task_id=t.task_id
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS recordedRun
      FROM schedule_item_tasks t JOIN schedule_items s ON s.id=t.schedule_item_id
      WHERE t.task_id=? AND s.resource_resolution_status='resolved'
        AND s.schedule_status='confirmed' ORDER BY s.planned_start,s.id`).all(orderId).map(s=>({
      startsAt:s.startsAt, endsAt:s.endsAt,state:statusMap[s.recordedRun]??'待开始',
    }));
    const rev=db.prepare('SELECT schedule_revision AS scheduleRevision,projection_revision AS projectionRevision FROM revision_counters WHERE id=1').get();
    return {orderName:safeText(order.name,200),status:order.request_lifecycle==='cancelled'?'已取消':sessions.length?'已排期':'尚无已确认排期',
      sessions:order.request_lifecycle==='cancelled'?[]:sessions,
      preparation:sampleMap[order.sample_status]??'样品尚未确认',
      timeZone:'Asia/Shanghai',...rev,observedAt:new Date(now).toISOString()};
  } finally {db.exec('ROLLBACK');}
}

function send(res,status,value,extra={}) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra});
  res.end(JSON.stringify(value));
}
async function body(req) {
  if(req.headers['content-type']!=='application/json')throw err(415,'JSON_REQUIRED');
  const pieces=[];let size=0;
  for await(const p of req){size+=p.length;if(size>4096)throw err(413,'BODY_TOO_LARGE');pieces.push(p);}
  try{return JSON.parse(Buffer.concat(pieces).toString('utf8'));}catch{throw err(400,'INVALID_JSON');}
}
function cookie(req){
  const parts=String(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
  const sid=parts.length===1?parts[0].slice(cookieName.length+1):'';
  return ticketPattern.test(sid)?digest(sid):null;
}

export function createKakaBoardRuntime({filename,origin,orderDb,core,clock=Date.now,allowLoopback=false,authenticateOperator,authorityKey}) {
  const parsed=new URL(origin);
  if(parsed.origin!==origin || !(parsed.protocol==='https:' || allowLoopback&&parsed.protocol==='http:'&&parsed.hostname==='127.0.0.1'))throw Error('KAKA_ORIGIN_REQUIRED');
  if(!key.test(core?.storageId??'') || !['ensure','history','send','receipt'].every(k=>typeof core[k]==='function'))throw Error('KAKA_CORE_BINDING_REQUIRED');
  const db=new DatabaseSync(filename);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS kaka_access(scope TEXT PRIMARY KEY,subject TEXT NOT NULL,order_id TEXT NOT NULL,
      valid_until INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, UNIQUE(subject,order_id)) STRICT;
    CREATE TABLE IF NOT EXISTS kaka_invite(hash TEXT PRIMARY KEY,scope TEXT NOT NULL REFERENCES kaka_access(scope),
      valid_until INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE IF NOT EXISTS kaka_session(hash TEXT PRIMARY KEY,scope TEXT NOT NULL REFERENCES kaka_access(scope),
      valid_until INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS kaka_topic(scope TEXT PRIMARY KEY REFERENCES kaka_access(scope),
      core_storage TEXT NOT NULL, create_id TEXT NOT NULL UNIQUE, topic TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS kaka_request(scope TEXT NOT NULL REFERENCES kaka_access(scope), client_id TEXT NOT NULL,
      core_id TEXT NOT NULL UNIQUE, payload_hash TEXT NOT NULL, PRIMARY KEY(scope,client_id)) STRICT;`);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Internal-only issuance. Caller MUST already know the customer owns this order.
  // No HTTP endpoint can mint an invite, select a subject, or change its order.
  function issueVerifiedInvite({subject,orderId,accessMs=7*86400000,inviteMs=15*60000}) {
    if(!key.test(subject??'')||!key.test(orderId??'')||!Number.isSafeInteger(accessMs)||accessMs<60000||accessMs>7*86400000
      ||!Number.isSafeInteger(inviteMs)||inviteMs<60000||inviteMs>15*60000||!readKakaOrderFacts(orderDb,orderId,clock()))throw Error('INVALID_VERIFIED_INVITE');
    const value=token();
    tx(()=>{
      db.prepare(`INSERT INTO kaka_access(scope,subject,order_id,valid_until) VALUES(?,?,?,?)
        ON CONFLICT(subject,order_id) DO UPDATE SET valid_until=excluded.valid_until WHERE revoked=0`).run(randomUUID(),subject,orderId,clock()+accessMs);
      const a=db.prepare('SELECT * FROM kaka_access WHERE subject=? AND order_id=?').get(subject,orderId);
      if(a.revoked)throw Error('ACCESS_REVOKED');
      db.prepare('INSERT INTO kaka_invite(hash,scope,valid_until) VALUES(?,?,?)').run(digest(value),a.scope,clock()+inviteMs);
    });
    return value;
  }
  function revoke({subject,orderId}) {
    return db.prepare('UPDATE kaka_access SET revoked=1 WHERE subject=? AND order_id=?').run(subject,orderId).changes===1;
  }
  function who(req) {
    return db.prepare(`SELECT a.*,s.hash AS session_hash FROM kaka_session s JOIN kaka_access a ON a.scope=s.scope
      WHERE s.hash=? AND s.valid_until>? AND a.valid_until>? AND a.revoked=0`).get(cookie(req),clock(),clock())??null;
  }
  function requireSame(req,access) {
    if(who(req)?.scope!==access.scope)throw err(401,'ACCESS_REVOKED_OR_EXPIRED');
  }
  function sessionFromInvite(req,invite) {
    const value=token();
    tx(()=>{
      const i=db.prepare(`SELECT i.scope,a.valid_until FROM kaka_invite i JOIN kaka_access a ON a.scope=i.scope
        WHERE i.hash=? AND i.used=0 AND i.valid_until>? AND a.valid_until>? AND a.revoked=0`)
        .get(digest(invite),clock(),clock());
      if(!i)throw err(401,'INVITE_UNAVAILABLE');
      db.prepare('UPDATE kaka_invite SET used=1 WHERE hash=?').run(digest(invite));
      db.prepare('DELETE FROM kaka_session WHERE hash=? OR valid_until<=?').run(cookie(req),clock());
      db.prepare('INSERT INTO kaka_session VALUES(?,?,?)').run(digest(value),i.scope,Math.min(clock()+86400000,i.valid_until));
    });
    return value;
  }
  function topicLink(scope) {
    const row=db.prepare('SELECT * FROM kaka_topic WHERE scope=?').get(scope);
    if(row&&row.core_storage!==core.storageId)throw err(409,'CORE_IDENTITY_CHANGED');
    return row;
  }
  async function ensureTopic(req,access) {
    let row=topicLink(access.scope);
    if(row?.topic)return row.topic;
    if(!row){
      db.prepare('INSERT OR IGNORE INTO kaka_topic(scope,core_storage,create_id) VALUES(?,?,?)')
        .run(access.scope,core.storageId,randomUUID());
      row=topicLink(access.scope);
    }
    const id=await core.ensure(row.create_id,()=>requireSame(req,access),access.scope);
    requireSame(req,access);
    if(typeof id!=='string'||!key.test(id))throw err(503,'CORE_RECEIPT_UNAVAILABLE');
    db.prepare('UPDATE kaka_topic SET topic=? WHERE scope=? AND topic IS NULL').run(id,access.scope);
    if(topicLink(access.scope).topic!==id)throw err(409,'CORE_TOPIC_CHANGED');
    return id;
  }
  function verifiedPost(req){
    if(req.headers.origin!==origin||!['same-origin','none',undefined].includes(req.headers['sec-fetch-site']))throw err(403,'ORIGIN_REJECTED');
  }
  function visibleMessage(x) {
    return {role:x.role,text:safeText(x.text,6000)};
  }
  function publicReply(x){
    if(!x)return {state:'unknown'};
    const state=['queued','running','completed','failed','cancelled','review_required'].includes(x.state)?x.state:'unknown';
    return {state,...(state==='completed'&&typeof x.text==='string'?{text:safeText(x.text,6000)}:{})};
  }
  async function handle(req,res,url) {
    if(url.pathname==='/internal/order-chat/authorize'){
      const token=Buffer.from(req.headers.authorization||'');
      const expected=Buffer.from('Bearer '+authorityKey);
      if(!authorityKey||url.search||req.method!=='POST'||req.headers.origin||req.headers.forwarded||
        req.headers['x-forwarded-for']||req.headers['x-forwarded-host']||
        token.length!==expected.length||!timingSafeEqual(token,expected))return send(res,404,{ok:false}),true;
      try {
        const b=await body(req);
        if(!(exact(b,'scope')||exact(b,'scope','requestId'))||typeof b.scope!=='string'||!uuid.test(b.scope)||
          Object.hasOwn(b,'requestId')&&(typeof b.requestId!=='string'||!uuid.test(b.requestId)))throw err(400,'INVALID_SCOPE');
        // This is the same entitlement table used by the browser session.
        // An old Core topic or a durable request row cannot restore revoked access.
        const access=db.prepare('SELECT order_id FROM kaka_access WHERE scope=? AND valid_until>? AND revoked=0').get(b.scope,clock());
        if(!access||b.requestId&&!db.prepare('SELECT 1 FROM kaka_request WHERE scope=? AND core_id=?').get(b.scope,b.requestId))
          throw err(403,'ORDER_ACCESS_REVOKED');
        const facts=readKakaOrderFacts(orderDb,access.order_id,clock());
        if(!facts)throw err(403,'ORDER_ACCESS_REVOKED');
        const latest=b.requestId?{...facts,sessions:facts.sessions.slice(0,24)}:null;
        return send(res,200,{allowed:true,...(latest&&{facts:latest})}),true;
      }catch(e){return send(res,e.status??503,{allowed:false}),true;}
    }
    if(!url.pathname.startsWith(root+'/'))return false;
    try {
      if(url.search)throw err(400,'INVALID_REQUEST');
      const method=req.method, name=url.pathname.slice(root.length+1);
      if(method==='POST')verifiedPost(req);
      if(name==='redeem'&&method==='POST'){
        const b=await body(req);
        if(!exact(b,'invite')||typeof b.invite!=='string'||!ticketPattern.test(b.invite))throw err(400,'INVALID_INVITE');
        const sid=sessionFromInvite(req,b.invite);
        return send(res,200,{ok:true},{'Set-Cookie':cookieName+'='+sid+'; Path='+root+'; HttpOnly; SameSite=Strict; Max-Age=86400'+(parsed.protocol==='https:'?'; Secure':'')}),true;
      }
      if(method==='POST'&&['operator/issue','operator/revoke'].includes(name)){
        if(typeof authenticateOperator!=='function')throw err(404,'NOT_FOUND');
        const b=await body(req);
        if(!exact(b,'verifiedSubject','orderId')||typeof b.verifiedSubject!=='string'||!key.test(b.verifiedSubject)
          ||typeof b.orderId!=='string'||!key.test(b.orderId))throw err(400,'VERIFIED_ORDER_REQUIRED');
        const principal=await authenticateOperator(req);
        if(principal?.role!=='administrator'||!Array.isArray(principal.resourceIds))throw err(403,'OPERATOR_REQUIRED');
        // Only the authorised catalogue operator may make the verified person-
        // order binding. The order's display name or requested_by is not proof.
        const resources=orderDb.prepare('SELECT resource_id FROM scheduling_resources').all();
        if(!resources.length||!resources.every(r=>principal.resourceIds.includes(r.resource_id)))throw err(403,'CATALOGUE_AUTHORITY_REQUIRED');
        const scope={subject:b.verifiedSubject,orderId:b.orderId};
        if(name==='operator/revoke')return send(res,200,{ok:true,revoked:revoke(scope)}),true;
        const invite=issueVerifiedInvite(scope);
        return send(res,201,{ok:true,inviteUrl:origin+'/kaka-board#invite='+invite}),true;
      }
      const access=who(req);
      if(!access)throw err(401,'ACCESS_REQUIRED');
      if(name==='facts'&&method==='GET'){
        const facts=readKakaOrderFacts(orderDb,access.order_id,clock());
        if(!facts)throw err(404,'ORDER_UNAVAILABLE');
        return send(res,200,{ok:true,facts}),true;
      }
      if(name==='history'&&method==='GET'){
        const topic=topicLink(access.scope)?.topic;
        const history=topic?await core.history(topic):[];
        requireSame(req,access);
        return send(res,200,{ok:true,messages:history.slice(-50).filter(x=>['user','assistant'].includes(x.role)).map(visibleMessage)}),true;
      }
      if(name==='send'&&method==='POST'){
        const b=await body(req);
        if(!exact(b,'requestId','text')||typeof b.requestId!=='string'||!uuid.test(b.requestId)||typeof b.text!=='string'||!b.text.trim()||b.text.length>500)throw err(400,'INVALID_MESSAGE');
        requireSame(req,access);
        const payloadHash=digest(b.text.trim());
        const created=db.prepare('INSERT OR IGNORE INTO kaka_request VALUES(?,?,?,?)').run(access.scope,b.requestId,randomUUID(),payloadHash).changes===1;
        const op=db.prepare('SELECT * FROM kaka_request WHERE scope=? AND client_id=?').get(access.scope,b.requestId);
        if(op.payload_hash!==payloadHash)throw err(409,'REQUEST_CONFLICT');
        if(!created)return send(res,202,{ok:true,requestId:b.requestId,state:'check-original'}),true;
        const facts=readKakaOrderFacts(orderDb,access.order_id,clock());
        if(!facts)throw err(404,'ORDER_UNAVAILABLE');
        try {
          const topic=await ensureTopic(req,access);
          requireSame(req,access);
          await core.send(topic,op.core_id,b.text.trim(),facts,()=>requireSame(req,access));
          requireSame(req,access);
        }catch(e){if(e.status===401||e.status===409)throw e;return send(res,202,{ok:true,requestId:b.requestId,state:'unknown'}),true;}
        return send(res,202,{ok:true,requestId:b.requestId,state:'accepted'}),true;
      }
      const id= /^receipt\/([a-f0-9-]{36})$/.exec(name)?.[1];
      if(method==='GET'&&id&&uuid.test(id)){
        const op=db.prepare('SELECT * FROM kaka_request WHERE scope=? AND client_id=?').get(access.scope,id);
        if(!op)throw err(404,'RECEIPT_NOT_FOUND');
        const topic=topicLink(access.scope)?.topic;
        const reply=topic?await core.receipt(topic,op.core_id):null;
        requireSame(req,access);
        return send(res,200,{ok:true,requestId:id,...publicReply(reply)}),true;
      }
      throw err(404,'NOT_FOUND');
    } catch(e) {
      send(res,e.status??503,{ok:false,code:e.status?e.code:'KAKA_UNAVAILABLE'});
      return true;
    }
  }
  return {handle,issueVerifiedInvite,revoke,close:()=>db.close()};
}
