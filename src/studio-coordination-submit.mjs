import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {checkStudioDatabase} from './studio-private-files.mjs';
import {readFileSync} from 'node:fs';
import {readStudioAvailability} from './studio-coordination-read.mjs';
import {readKakaOrderFacts} from './kaka-board-r1a.mjs';
import {studioInvestigation} from './studio-investigation.mjs';
import {createStudioDecisionRuntime} from './studio-coordination-decision.mjs';
import {createStudioShootingIntake} from './studio-shooting-intake.mjs';
import {createStudioShootingReview} from './studio-shooting-review.mjs';
import {createStudioShootingDelivery} from './studio-shooting-delivery.mjs';

const root='/api/v3/studio-coordination';
export const studioAuthorityRoute='/internal/studio-coordination/authorize';
const ownerRoot='/api/v3/business/studio-coordination/';
const cookieName='jso_studio_collaborator';
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const trustedKey=/^[A-Za-z0-9_-]{43,128}$/;
const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id=/^[A-Za-z0-9._:-]{1,120}$/;
const hour=3600000;
// The JSO appointment values are modern Asia/Shanghai times. Only model-facing fields
// are projected; persisted requests, authorization, scheduler inputs and receipts stay as-is.
const forKakaTime=value=>new Date(Date.parse(value)+8*hour).toISOString().replace(/Z$/,'+08:00');

const digest=text=>createHash('sha256').update(text).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const exact=(obj,...keys)=>obj&&!Array.isArray(obj)&&typeof obj==='object'&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const send=(res,status,body,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(body));};
const serviceKey=(value,key)=>{const a=Buffer.from(value||''),b=Buffer.from('Bearer '+key);return a.length===b.length&&timingSafeEqual(a,b);};
const isLoopback=req=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const cookie=req=>{
  const values=String(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'='));
  const value=values.length===1?values[0].slice(cookieName.length+1):'';
  return tokenPattern.test(value)?digest(value):null;
};
async function json(req, maxBytes=4096) {
  if(req.headers['content-type']!=='application/json')throw fail(415,'STUDIO_JSON_REQUIRED');
  const buf=[];let bytes=0;
  for await(const part of req){bytes+=part.length;if(bytes>maxBytes)throw fail(413,'STUDIO_INPUT_INVALID');buf.push(part);}
  try{return JSON.parse(Buffer.concat(buf).toString('utf8'));}catch{throw fail(400,'STUDIO_INPUT_INVALID');}
}
function validate(b) {
  if(!exact(b,'requestId','confirmed','kind','orderId','date','startsAt','duration','urgency','reason')||
    typeof b.requestId!=='string'||!uuid.test(b.requestId)||b.confirmed!==true||
    !['insert','move'].includes(b.kind)||!(b.orderId===null||typeof b.orderId==='string'&&id.test(b.orderId))||
    b.kind==='move'&&b.orderId===null||typeof b.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.date)||
    typeof b.startsAt!=='string'||!Number.isFinite(Date.parse(b.startsAt))||new Date(b.startsAt).toISOString()!==b.startsAt||
    new Date(Date.parse(b.startsAt)+8*hour).toISOString().slice(0,10)!==b.date||
    !['normal','urgent'].includes(b.urgency)||!Number.isInteger(b.duration)||b.duration<5||b.duration>480||
    typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>360)throw fail(400,'STUDIO_INPUT_INVALID');
  return {kind:b.kind,orderId:b.orderId,date:b.date,startsAt:b.startsAt,duration:b.duration,urgency:b.urgency,reason:b.reason.trim()};
}

// Shared execution-time authorization. It never writes or dispatches a Work.
export function createStudioAuthorityHandler({db,orderDb,authorityKey,clock=Date.now,validOrder,onlyMatterId,investigation,recoveryOnly}) {
  if(!trustedKey.test(authorityKey||'')||(onlyMatterId!==undefined&&!uuid.test(onlyMatterId)))
    throw Error('STUDIO_AUTHORITY_BINDING_REQUIRED');
  const lookup=db.prepare(`SELECT m.* FROM studio_matter m JOIN studio_collaborator c ON m.subject=c.subject
    WHERE m.id=? AND c.revoked=0`);
  return async (req,res,url)=>{
    if(url.pathname===studioAuthorityRoute){
      if(req.method!=='POST'||url.search||!isLoopback(req)||['origin','forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip'].some(h=>Object.hasOwn(req.headers,h))||
        !serviceKey(req.headers.authorization,authorityKey)){send(res,404,{ok:false,code:'NOT_FOUND'});return true;}
      try{
        const b=await json(req);
        if(investigation&&!onlyMatterId&&exact(b,'requestId','version','grant','action')){
          const result=await investigation.probe(b);
          send(res,200,result);return true;
        }
        if(recoveryOnly)throw fail(404,'NOT_FOUND');
        if(!exact(b,'requestId')||typeof b.requestId!=='string'||!uuid.test(b.requestId))throw fail(400,'STUDIO_INPUT_INVALID');
        if(onlyMatterId&&b.requestId!==onlyMatterId)throw fail(403,'STUDIO_AUTHORITY_REVOKED');
        const row=lookup.get(b.requestId);
        const matter=row&&JSON.parse(row.payload);
        if(!row||!validOrder(row.subject,matter.orderId))throw fail(403,'STUDIO_AUTHORITY_REVOKED');
        const {options,bufferMinutes,requestedSlot}=readStudioAvailability(orderDb,{
          date:matter.date,band:'any',duration:matter.duration,startsAt:matter.startsAt
        },clock());
        const order=matter.orderId&&readKakaOrderFacts(orderDb,matter.orderId,clock());
        send(res,200,{allowed:true,facts:{matterId:row.id,submitter:row.submitted_as,...matter,
          startsAt:forKakaTime(matter.startsAt),timeZone:'Asia/Shanghai',displayTimeZone:'北京时间 UTC+08:00',
          ...(order&&{order:{status:order.status,sessions:order.sessions.slice(0,12).map(s=>({
            ...s,startsAt:forKakaTime(s.startsAt),endsAt:forKakaTime(s.endsAt)}))}}),
          planning:requestedSlot?{
            suggestedWindows:(options??[]).map(({start,end})=>({start:forKakaTime(start),end:forKakaTime(end)})),
            bufferMinutes:bufferMinutes??null,estimated:true,
            requestedSlot:{...requestedSlot,start:forKakaTime(requestedSlot.start),end:forKakaTime(requestedSlot.end),
              reservedUntil:requestedSlot.reservedUntil===null?null:forKakaTime(requestedSlot.reservedUntil)}
          }:null}});
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_AUTHORITY_UNAVAILABLE'});}
      return true;
    }
    return false;
  };
}

// This adapter only sees verified identities from server-side provisioning, never from a chat or request payload.
export function createStudioCoordinationRuntime({filename,origin,orderDb,core,authorityKey,
  allowLoopback=false,clock=Date.now,mayUseOrder=()=>false,enableDecisions=false,enableRecovery=false,recoveryOnly=false,shootingIntake=null}) {
  const site=new URL(origin);
  if(site.origin!==origin||!(site.protocol==='https:'||allowLoopback&&site.protocol==='http:'&&site.hostname==='127.0.0.1')||
    !trustedKey.test(authorityKey||'')||!['submit','receipt'].every(name=>typeof core?.[name]==='function'))throw Error('STUDIO_RUNTIME_BINDING_REQUIRED');
  if(recoveryOnly&&shootingIntake)throw Error('STUDIO_RECOVERY_SCOPE_CONFLICT');
  if (shootingIntake && typeof shootingIntake.writeAdmission !== 'function') throw Error('STUDIO_SHOOTING_WRITE_GUARD_REQUIRED');
  if (shootingIntake?.enableReview===true && (typeof shootingIntake.ownerSubjectId!=='string' ||
    !shootingIntake.ownerSubjectId.trim() || shootingIntake.ownerSubjectId.length>160)) throw Error('STUDIO_SHOOTING_OWNER_BINDING_REQUIRED');
  const fileBacked=filename!==':memory:';
  if(fileBacked)checkStudioDatabase(filename,{create:!recoveryOnly});
  const db=new DatabaseSync(filename);
  try{
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS studio_collaborator(subject TEXT PRIMARY KEY, label TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS studio_invite(hash TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES studio_collaborator(subject), expires INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS studio_session(hash TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES studio_collaborator(subject), expires INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS studio_matter(id TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES studio_collaborator(subject),
        payload TEXT NOT NULL, submitted_as TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS studio_matter_person_history ON studio_matter(subject,created DESC,id DESC);`);
    if(fileBacked)checkStudioDatabase(filename);
  }catch(e){db.close();throw e;}
  const intake = shootingIntake && createStudioShootingIntake({db,clock,
    writeAdmission:shootingIntake.writeAdmission, mayAttach:shootingIntake.mayAttach,
    uploadStore:shootingIntake.uploadStore});
  const shootingReview=shootingIntake?.enableReview===true && createStudioShootingReview({
    db,orders:orderDb,clock,writeAdmission:shootingIntake.writeAdmission,ownerSubjectId:shootingIntake.ownerSubjectId
  });
  const shootingDelivery=shootingReview && shootingIntake.delivery && createStudioShootingDelivery({
    db,clock,writeAdmission:shootingIntake.writeAdmission, reviewStatus:shootingReview.status,
    authorizeOwner:shootingReview.authorize,shareRoots:shootingIntake.delivery.shareRoots,
    recipientFor:shootingIntake.delivery.recipientFor,confirmedOwnerId:shootingIntake.ownerSubjectId,
    findFormalOrder:(orderId,intakeId)=>{
      if(!orderId&&!intakeId)return null;
      const query=orderId?"id=? AND source_operation_id LIKE 'coffer-intake:%'":'source_operation_id=?';
      const row=orderDb.prepare('SELECT id,sku,source_operation_id FROM requests_v2 WHERE '+query).get(orderId??'coffer-intake:'+intakeId);
      if(!row||orderDb.prepare('SELECT COUNT(*) n FROM requests_v2 WHERE source_operation_id=?').get(row.source_operation_id).n!==1)return null;
      return {orderId:row.id,sku:row.sku,intakeId:row.source_operation_id.slice('coffer-intake:'.length)};
    }
  });
  const channelStatus=shootingReview && typeof shootingIntake.channelStatusSubject==='function'
    ? shootingIntake.channelStatusSubject : null;
  const validOrder=(subject,orderId)=>orderId===null||mayUseOrder(subject,orderId)===true&&
    Boolean(orderDb.prepare("SELECT 1 FROM requests_v2 WHERE id=? AND request_lifecycle='open'").get(orderId));
  const investigation=enableDecisions&&enableRecovery===true&&typeof core.investigate==='function'
    ?studioInvestigation({db,core,clock}):null;
  const authorize=createStudioAuthorityHandler({db,orderDb,authorityKey,clock,validOrder,investigation,recoveryOnly});
  const decisions=enableDecisions?createStudioDecisionRuntime({db,orders:orderDb,clock,core,validOrder,investigation,recoveryOnly}):null;
  const needSession=(req,expectedSubject)=>{
    const identity=db.prepare(`SELECT s.subject,c.label FROM studio_session s JOIN studio_collaborator c ON s.subject=c.subject
      WHERE s.hash=? AND s.expires>? AND c.revoked=0`).get(cookie(req),clock());
    if(!identity||expectedSubject&&identity.subject!==expectedSubject)throw fail(401,'STUDIO_COLLEAGUE_REQUIRED');
    return identity;
  };
  function tx(fn){db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
  function issueVerifiedInvite({subject,label}) {
    if(typeof subject!=='string'||!id.test(subject)||typeof label!=='string'||!label.trim()||label.length>100)throw Error('STUDIO_VERIFIED_COLLEAGUE_REQUIRED');
    const code=token();
    tx(()=>{
      db.prepare(`INSERT INTO studio_collaborator(subject,label) VALUES(?,?)
        ON CONFLICT(subject) DO UPDATE SET label=excluded.label WHERE revoked=0`).run(subject,label.trim());
      if(db.prepare('SELECT revoked FROM studio_collaborator WHERE subject=?').get(subject).revoked)throw Error('STUDIO_COLLEAGUE_REVOKED');
      db.prepare('INSERT INTO studio_invite VALUES(?,?,?)').run(digest(code),subject,clock()+15*60000);
    });
    return code;
  }
  const revoke=subject=>db.prepare('UPDATE studio_collaborator SET revoked=1 WHERE subject=?').run(subject).changes===1;
  const project=(requestId,receipt)=>({ok:true,id:requestId,state:
    ({queued:'received',running:'reviewing',completed:'analyzed',failed:'needs_review',
      review_required:'needs_review',cancelled:'needs_review'})[receipt?.state]??'delivery_unknown'});
  async function status(requestId,agent) {
    const decision=agent&&decisions?.readResult(requestId,agent);
    if(decision)return {ok:true,id:requestId,...decision};
    try{return project(requestId,await core.receipt(requestId));}
    catch{return project(requestId,null);}
  }
  async function handle(req,res,url,{agent,authenticateOwner,isCurrentOwner,createOrder}={}) {
    if(url.pathname==='/internal/studio-shooting/status'){
      if(!channelStatus)return false;
      try{
        if(req.method!=='POST'||url.search||!isLoopback(req)||req.headers.origin!==undefined||
          ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip'].some(k=>req.headers[k]!==undefined))
          throw fail(404,'NOT_FOUND');
        const credential=String(req.headers.authorization||'');
        const key=/^Bearer ([A-Za-z0-9_-]{43,128})$/u.exec(credential)?.[1];
        const subject=key&&channelStatus(key);
        if(typeof subject!=='string'||!id.test(subject))throw fail(404,'NOT_FOUND');
        const body=await json(req);
        if(!exact(body,'id')||typeof body.id!=='string'||!uuid.test(body.id))throw fail(400,'STUDIO_SHOOTING_INVALID');
        const receipt=intake.get(subject,body.id);
        const business=shootingReview.status(receipt.id);
        const delivery=shootingDelivery ? shootingDelivery.view(subject,receipt.id) : null;
        // Only the minimum progress projection is sent to Core; file paths remain in JSO.
        // Older Core builds only know the legacy closed lifecycle value.
        const shootingCompleted=business.state==='shooting_completed';
        send(res,200,{ok:true,id:receipt.id,state:shootingCompleted?'order_closed':business.state,
          ...(shootingCompleted&&{shootingCompleted:true}),
          ...(business.orderId&&{orderId:business.orderId}),
          ...(delivery?.state&&{delivery:delivery.state})});
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_UNAVAILABLE'});}
      return true;
    }
    const reviewRoot='/api/v3/business/shooting-intake';
    if(url.pathname===reviewRoot+'-review'||url.pathname===reviewRoot+'-review.js'||url.pathname===reviewRoot+'-review.css'){
      if(!shootingReview||req.method!=='GET'||url.search)return false;
      try{
        const owner=await authenticateOwner?.(req);
        if(!owner)throw fail(401,'STUDIO_OWNER_REQUIRED');
        shootingReview.authorize(owner,isCurrentOwner,false);
        const asset=url.pathname.endsWith('.js')?'js':url.pathname.endsWith('.css')?'css':'html';
        const contents=readFileSync(new URL('../public/studio-shooting-owner.'+asset,import.meta.url));
        const type={js:'text/javascript',css:'text/css',html:'text/html'}[asset];
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8',
          'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        res.end(contents);
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_REVIEW_UNAVAILABLE'});}
      return true;
    }
    const attachmentMatch=/^\/([a-f0-9-]+)\/attachments\/([A-Za-z0-9._:-]+)$/u.exec(url.pathname.slice(reviewRoot.length));
    if(url.pathname.startsWith(reviewRoot+'/')&&attachmentMatch){
      if(!shootingReview||req.method!=='GET'||url.search)return false;
      try{
        const owner=await authenticateOwner?.(req);
        if(!owner)throw fail(401,'STUDIO_OWNER_REQUIRED');
        const file=shootingReview.attachment({id:attachmentMatch[1],attachmentId:attachmentMatch[2],owner,
          stillAuthorized:isCurrentOwner,read:shootingIntake.uploadStore?.read});
        res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store',
          'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.fileName),
          'X-Content-Type-Options':'nosniff'});
        res.end(file.bytes);
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_ATTACHMENT_UNAVAILABLE'});}
      return true;
    }
    if (url.pathname===reviewRoot || url.pathname.startsWith(reviewRoot+'/')) {
      if (!shootingReview) return false;
      try {
        const match=/^\/([a-f0-9-]+)\/(approve|delivery)$/u.exec(url.pathname.slice(reviewRoot.length));
        const list=req.method==='GET'&&url.pathname===reviewRoot;
        if (!(list || req.method==='POST'&&match&&!url.search)) throw fail(404,'NOT_FOUND');
        if(list&&([...url.searchParams.keys()].some(key=>key!=='cursor')||url.searchParams.getAll('cursor').length>1))
          throw fail(400,'STUDIO_SHOOTING_CURSOR_INVALID');
        if (req.method==='POST'&&req.headers.origin!==origin)throw fail(403,'STUDIO_ORIGIN_REQUIRED');
        const owner=await authenticateOwner?.(req);
        if(!owner)throw fail(401,'STUDIO_OWNER_REQUIRED');
        const auth={owner,stillAuthorized:isCurrentOwner};
        if (list) {
          const page=shootingReview.list({...auth,cursor:url.searchParams.get('cursor')});
          if(shootingDelivery)page.items=shootingDelivery.ownerItems(auth,page.items);
          send(res,200,{ok:true,...page});
        }else if(match[2]==='approve') send(res,200,{ok:true,...await shootingReview.approve({...auth,id:match[1],input:await json(req,16*1024),createOrder})});
        else {
          if(!shootingDelivery)throw fail(404,'NOT_FOUND');
          const {color,version,path,confirmed,retryId}=await json(req);
          send(res,200,{ok:true,delivery:shootingDelivery.confirm({...auth,id:match[1],color,version,path,confirmed,retryId})});
        }
      } catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_REVIEW_UNAVAILABLE'});}
      return true;
    }
    if(url.pathname.startsWith(ownerRoot)){
      if(!decisions){send(res,404,{ok:false,code:'NOT_FOUND'});return true;}
      try{
        const [action,id,...extra]=url.pathname.slice(ownerRoot.length).split('/');
        if(recoveryOnly&&!['queue','review','reconcile'].includes(action))throw fail(404,'NOT_FOUND');
        const reconcile=investigation&&action==='reconcile';
        const write=Boolean(reconcile)||['preview','confirm'].includes(action);
        if(url.search||extra.length||(!reconcile&&!['queue','review','preview','confirm'].includes(action))||
          (write?req.method!=='POST':req.method!=='GET')||(action==='queue'?id!==undefined:!uuid.test(id||'')))
          throw fail(404,'NOT_FOUND');
        if(write&&req.headers.origin!==origin)throw fail(403,'STUDIO_ORIGIN_REQUIRED');
        const input=write?await json(req):null, principal=await authenticateOwner?.(req);
        if(!principal)throw fail(401,'STUDIO_OWNER_REQUIRED');
        const reauthorize=async()=>{
          const live=await authenticateOwner?.(req);
          if(!live||live.role!==principal.role||live.subjectId!==principal.subjectId||
            !live.resourceIds?.includes('Jenn')||isCurrentOwner?.(live,write)!==true)
            throw fail(403,'STUDIO_OWNER_REQUIRED');
        };
        const value=await decisions.owner({action,id,input,principal,agent,reauthorize,
          stillAuthorized:()=>isCurrentOwner?.(principal,write)===true});
        if(investigation&&value.recovery)await reauthorize();
        send(res,200,value);
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_DECISION_UNAVAILABLE'});}
      return true;
    }
    const action=url.pathname.slice(root.length+1);
    if(await authorize(req,res,url))return true;
    if(recoveryOnly)return false;
    if (url.pathname === root+'/shooting-intake.css') {
      if (!intake || !shootingIntake.uploadStore || req.method!=='GET' || url.search) return false;
      const content=readFileSync(new URL('../public/studio-shooting-intake.css',import.meta.url));
      res.writeHead(200,{'Content-Type':'text/css; charset=utf-8','Cache-Control':'no-store'});
      res.end(content);return true;
    }
    if (url.pathname === root+'/shooting-entry' || url.pathname === root+'/shooting-entry.js') {
      if (!intake || !shootingIntake.uploadStore || req.method!=='GET' || url.search) return false;
      const js=url.pathname.endsWith('.js');
      const content=readFileSync(new URL('../public/studio-shooting-entry.'+(js?'js':'html'),import.meta.url));
      res.writeHead(200,{'Content-Type':js?'text/javascript; charset=utf-8':'text/html; charset=utf-8',
        'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      res.end(content);return true;
    }
    if (url.pathname === root+'/shooting-application' || url.pathname === root+'/shooting-intake.js') {
      if (!intake || !shootingIntake.uploadStore || req.method !== 'GET' || url.search) return false;
      try {
        needSession(req);
        const page = url.pathname.endsWith('/shooting-application');
        const file = page ? 'studio-shooting-intake.html' : 'studio-shooting-intake.js';
        const contents=readFileSync(new URL('../public/'+file,import.meta.url));
        res.writeHead(200, {'Content-Type':page?'text/html; charset=utf-8':'text/javascript; charset=utf-8',
          'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        res.end(contents);
      } catch (e) { send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_UNAVAILABLE'}); }
      return true;
    }
    if (url.pathname === root+'/shooting-intake/uploads') {
      if (!intake || !shootingIntake.uploadStore) return false;
      try {
        if (req.method !== 'POST' || url.searchParams.size !== 2 || !url.searchParams.has('id') || !url.searchParams.has('kind')) throw fail(404,'NOT_FOUND');
        if (req.headers.origin !== origin) throw fail(403,'STUDIO_ORIGIN_REQUIRED');
        const identity = needSession(req), intakeId = url.searchParams.get('id'), kind = url.searchParams.get('kind');
        if(!uuid.test(intakeId || '') || !['image','attachment'].includes(kind)) throw fail(400,'STUDIO_SHOOTING_INVALID');
        const max=kind==='image'?12*1024*1024:20*1024*1024;
        if(Number(req.headers['content-length'])>max)throw fail(413,'STUDIO_SHOOTING_UPLOAD_SIZE');
        const chunks=[];let size=0;
        for await(const chunk of req){
          size+=chunk.length;if(size>max)throw fail(413,'STUDIO_SHOOTING_UPLOAD_SIZE');chunks.push(chunk);
        }
        let originalName;
        try{originalName=decodeURIComponent(req.headers['x-file-name']||'');}catch{throw fail(400,'STUDIO_SHOOTING_INVALID');}
        const contentType=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        needSession(req,identity.subject);
        send(res,201,intake.upload(identity.subject,intakeId,{kind,originalName,contentType,buffer:Buffer.concat(chunks)}));
      }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_UPLOAD_UNAVAILABLE'});}
      return true;
    }
    if (url.pathname === root+'/shooting-intake') {
      if (!intake) return false;
      try {
        if (req.method === 'GET' && url.searchParams.size === 1 && url.searchParams.has('id')) {
          const {subject} = needSession(req);
          const receipt=intake.get(subject,url.searchParams.get('id'));
          const business=shootingReview ? shootingReview.status(receipt.id) : null;
          const delivery=shootingDelivery ? shootingDelivery.view(subject,receipt.id) : null;
          send(res,200,{...receipt,...business,...(delivery?.state&&{delivery})});
        } else if (req.method === 'POST' && !url.search) {
          if (req.headers.origin !== origin) throw fail(403,'STUDIO_ORIGIN_REQUIRED');
          const identity = needSession(req);
          const input = await json(req,16*1024);
          needSession(req,identity.subject);
          send(res,202,intake.submit(identity.subject,input));
        } else throw fail(404,'NOT_FOUND');
      } catch (e) {
        send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_SHOOTING_UNAVAILABLE'});
      }
      return true;
    }
    if(!url.pathname.startsWith(root+'/')||!['colleague','redeem','matter','matters'].includes(action))return false;
    try{
      if(req.method==='GET'&&action==='colleague'&&!url.search){
        try{const value=needSession(req);send(res,200,{ok:true,verified:true,label:value.label});}
        catch{send(res,200,{ok:true,verified:false});}
        return true;
      }
      if(req.method==='GET'&&action==='matters'){
        const {subject}=needSession(req),q=url.searchParams,before=q.get('before');
        if(q.size!==(before===null?0:1)||before!==null&&!uuid.test(before))throw fail(400,'STUDIO_INPUT_INVALID');
        const cursor=before===null?null:db.prepare('SELECT created,id FROM studio_matter WHERE subject=? AND id=?').get(subject,before);
        if(before!==null&&!cursor)throw fail(404,'STUDIO_MATTER_NOT_FOUND');
        const rows=cursor
          ?db.prepare('SELECT id,payload FROM studio_matter WHERE subject=? AND (created,id)<(?,?) ORDER BY created DESC,id DESC LIMIT 21').all(subject,cursor.created,cursor.id)
          :db.prepare('SELECT id,payload FROM studio_matter WHERE subject=? ORDER BY created DESC,id DESC LIMIT 21').all(subject);
        const items=rows.slice(0,20).map(row=>{
          const {kind,startsAt,duration,urgency}=JSON.parse(row.payload);
          return {id:row.id,kind,startsAt,duration,urgency};
        });
        send(res,200,{ok:true,items,next:rows.length>20?items.at(-1).id:null});return true;
      }
      if(req.method==='GET'&&action==='matter'){
        const identity=needSession(req),requestId=url.searchParams.get('id');
        const q=url.searchParams, card=q.get('view')==='card';
        if(q.getAll('id').length!==1||q.size!==(card?2:1)||!uuid.test(requestId||''))throw fail(400,'STUDIO_INPUT_INVALID');
        const row=db.prepare('SELECT payload FROM studio_matter WHERE id=? AND subject=?').get(requestId,identity.subject);
        if(!row)throw fail(404,'STUDIO_MATTER_NOT_FOUND');
        const receipt=await status(requestId,agent);needSession(req,identity.subject);
        if(!card){send(res,200,receipt);return true;}
        // The status card does not need order details, reason, private advice or Core metadata.
        const {kind,startsAt,duration,urgency}=JSON.parse(row.payload);
        // An identity-scoped intake row proves JSO received it, even when Core cannot confirm its own state.
        const state=receipt.state==='delivery_unknown'?'intake_recorded':receipt.state;
        send(res,200,{...receipt,state,request:{kind,startsAt,duration,urgency}});return true;
      }
      if(req.method!=='POST'||url.search||!['redeem','matter'].includes(action))throw fail(404,'NOT_FOUND');
      if(req.headers.origin!==origin)throw fail(403,'STUDIO_ORIGIN_REQUIRED');
      const b=await json(req);
      if(action==='redeem'){
        if(!exact(b,'code')||typeof b.code!=='string'||!tokenPattern.test(b.code))throw fail(400,'STUDIO_INVITE_INVALID');
        const session=token(), inviteHash=digest(b.code);
        const label=tx(()=>{
          const row=db.prepare(`SELECT c.* FROM studio_invite i JOIN studio_collaborator c ON i.subject=c.subject
            WHERE i.hash=? AND i.expires>? AND c.revoked=0`).get(inviteHash,clock());
          if(!row)throw fail(401,'STUDIO_INVITE_UNAVAILABLE');
          db.prepare('DELETE FROM studio_invite WHERE hash=?').run(inviteHash);
          db.prepare('DELETE FROM studio_session WHERE hash=? OR expires<=?').run(cookie(req),clock());
          db.prepare('INSERT INTO studio_session VALUES(?,?,?)').run(digest(session),row.subject,clock()+7*24*hour);
          return row.label;
        });
        send(res,200,{ok:true,verified:true,label},{'Set-Cookie':cookieName+'='+session+'; HttpOnly; SameSite=Strict; Path='+root+'; Max-Age=604800'+
          (site.protocol==='https:'?'; Secure':'')});return true;
      }
      const identity=needSession(req),matter=validate(b),frozen=JSON.stringify(matter);
      if(!validOrder(identity.subject,matter.orderId))throw fail(404,'STUDIO_ORDER_NOT_AVAILABLE');
      if(Date.parse(matter.startsAt)<clock()||Date.parse(matter.startsAt)>clock()+32*24*hour){
        // After a timeout an already accepted item is still recoverable by its original receipt.
        if(!db.prepare('SELECT 1 FROM studio_matter WHERE id=? AND subject=?').get(b.requestId,identity.subject))throw fail(400,'STUDIO_DATE_RANGE');
      }
      const created=tx(()=>{
        const prior=db.prepare('SELECT subject,payload FROM studio_matter WHERE id=?').get(b.requestId);
        if(prior){
          if(prior.subject!==identity.subject)throw fail(404,'STUDIO_MATTER_NOT_FOUND');
          if(prior.payload!==frozen)throw fail(409,'STUDIO_CONFIRMATION_CHANGED');
          return false;
        }
        db.prepare('INSERT INTO studio_matter VALUES(?,?,?,?,?)').run(b.requestId,identity.subject,frozen,identity.label,clock());return true;
      });
      if(created){
        try{await core.submit(b.requestId);}catch{/* only the original Core receipt can resolve delivery */}
      }
      const receipt=await status(b.requestId,agent);
      try{needSession(req,identity.subject);}catch{throw fail(401,'STUDIO_RECEIPT_REAUTH');}
      send(res,202,receipt);
    }catch(e){send(res,e.status||503,{ok:false,code:e.status?e.code:'STUDIO_COORDINATION_UNAVAILABLE'});}
    return true;
  }
  if(recoveryOnly)return {handle,recoveryOnly:true,decisionsEnabled:true,close(){investigation?.close();db.close();}};
  return {handle,issueVerifiedInvite,revoke,...(shootingDelivery&&{sendShootingDelivery:shootingDelivery.sendNext,agentDelivery:Object.freeze({
    confirmedPaths:shootingDelivery.confirmedPaths,recordConfirmedPath:shootingDelivery.recordConfirmedPath,
    recordReceipt:shootingDelivery.recordReceipt
  })}),decisionsEnabled:Boolean(decisions),close(){investigation?.close();db.close();}};
}

export function createStudioCoordinationCoreClient({origin,credential,storageId}) {
  const url=new URL(origin);
  if(url.origin!==origin||!(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1')||!trustedKey.test(credential||'')||!id.test(storageId||''))throw Error('STUDIO_CORE_BINDING_REQUIRED');
  async function command(action,requestId,extra){
    const res=await fetch(origin+'/internal/core/studio-coordination/'+action,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(action==='investigate'?14500:4000),headers:{authorization:'Bearer '+credential,'content-type':'application/json',
        'x-vcp-core-storage-id':storageId},body:JSON.stringify({requestId,...extra})});
    if(!res.ok){
      if(action==='investigate'&&res.status===409){
        const reason=await res.json().catch(()=>null);
        if(reason?.code==='INVESTIGATION_BUDGET_EXHAUSTED')
          throw Object.assign(Error(reason.code),{code:reason.code});
      }
      throw Error('STUDIO_CORE_UNAVAILABLE');
    }
    const result=await res.json();
    return action==='investigate'?result.investigation:action==='review'?result.review:result.receipt;
  }
  return {submit:id=>command('submit',id),receipt:id=>command('receipt',id),review:id=>command('review',id),
    investigate:(id,version,grant)=>command('investigate',id,{version,grant})};
}
