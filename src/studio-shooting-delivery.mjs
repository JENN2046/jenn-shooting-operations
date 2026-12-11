import {randomUUID} from 'node:crypto';

const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code});};
const key=/^[!-~]{1,256}$/u;
// Accept literal company-share paths, not URLs to arbitrary sites or files to dereference.
function shareParts(path) {
  if(typeof path!=='string'||path.length>1000||/[\u0000-\u001f\u007f?#%]/u.test(path)) return null;
  let bare;
  if(path.startsWith('\\\\')) bare=path.slice(2).replaceAll('\\','/');
  else if(path.startsWith('smb://')) bare=path.slice(6);
  else return null;
  const parts=bare.replace(/\/$/u,'').split('/');
  if(parts.length<2||!parts.every(p=>p&&p===p.trim()&&p!=='.'&&p!=='..'&&!/[:*"<>|@\\]/u.test(p)))return null;
  return parts;
}

export function createStudioShootingDelivery({db,clock=Date.now,writeAdmission,authorizeOwner,reviewStatus,shareRoots,recipientFor}) {
  const roots=shareRoots.map(shareParts);
  if(!roots.length||roots.some(r=>!r))throw Error('STUDIO_DELIVERY_ROOT_REQUIRED');
  if(typeof recipientFor!=='function')throw Error('STUDIO_DELIVERY_RECIPIENT_REQUIRED');
  db.exec(`CREATE TABLE IF NOT EXISTS studio_shooting_delivery (
    id TEXT PRIMARY KEY, intake_id TEXT NOT NULL REFERENCES studio_shooting_intake(id),
    color TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, owner TEXT NOT NULL, confirmed INTEGER NOT NULL,
    notify TEXT NOT NULL CHECK(notify IN ('pending','unknown','accepted')), transport_receipt TEXT,
    UNIQUE(intake_id,color,version)
  ) STRICT;`);
  const active=id=>db.prepare(`SELECT i.*,c.revoked FROM studio_shooting_intake i
    JOIN studio_collaborator c ON c.subject=i.subject WHERE i.id=?`).get(id);
  const rows=id=>db.prepare('SELECT * FROM studio_shooting_delivery WHERE intake_id=? ORDER BY color,version DESC').all(id);
  const allowedPath=path=>{const parts=shareParts(path);return parts&&roots.some(root=>parts.length>root.length&&
    root.every((part,i)=>parts[i]?.toLowerCase()===part.toLowerCase()));};
  function view(subject,id) {
    const application=active(id);
    if(!application||application.subject!==subject||application.revoked)fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    const result=rows(id), latest=new Map();
    for(const row of result)if(!latest.has(row.color))latest.set(row.color,row);
    const variants=JSON.parse(application.payload).variants;
    const state=variants.every(v=>latest.get(v.color)?.notify==='accepted')?'delivered':latest.size?'partially_ready':null;
    return {state,items:result.map(({color,version,path,confirmed,notify})=>({
      color,version,path,confirmedAt:new Date(confirmed).toISOString(),notification:notify
    }))};
  }
  function confirm({owner,stillAuthorized,id,color,version,path,confirmed}) {
    authorizeOwner(owner,stillAuthorized,true);
    const application=active(id), status=reviewStatus(id);
    if(!application||application.revoked||!['approved','scheduled','shooting_completed'].includes(status.state))fail(409,'STUDIO_DELIVERY_ORDER_REQUIRED');
    if(confirmed!==true||!Number.isSafeInteger(version)||version<1||version>999||!allowedPath(path)
      ||!JSON.parse(application.payload).variants.some(row=>row.color===color))fail(400,'STUDIO_DELIVERY_INVALID');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous=db.prepare('SELECT * FROM studio_shooting_delivery WHERE intake_id=? AND color=? AND version=?').get(id,color,version);
      if(previous&&previous.path!==path)fail(409,'STUDIO_DELIVERY_VERSION_CHANGED');
      if(!previous){
        const latest=db.prepare('SELECT max(version) AS v FROM studio_shooting_delivery WHERE intake_id=? AND color=?').get(id,color);
        if(version!==(latest.v??0)+1)fail(409,'STUDIO_DELIVERY_VERSION_OUT_OF_SEQUENCE');
        db.prepare("INSERT INTO studio_shooting_delivery VALUES(?,?,?,?,?,?,?,'pending',NULL)")
          .run(randomUUID(),id,color,version,path,owner.subjectId,clock());
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return view(application.subject,id);
  }
  async function sendNext(sendPrivate) {
    if(writeAdmission()!==true)return {state:'disabled'};
    let row,recipient,hasUnmapped=false;
    // Leave unmapped deliveries pending without blocking other recipients. Breaking the
    // iterator releases the read before the durable claim below.
    const pending=db.prepare(`SELECT d.*,i.subject FROM studio_shooting_delivery d JOIN studio_shooting_intake i ON i.id=d.intake_id
      JOIN studio_collaborator c ON c.subject=i.subject WHERE d.notify='pending' AND c.revoked=0
      AND NOT EXISTS (SELECT 1 FROM studio_shooting_delivery newer WHERE newer.intake_id=d.intake_id
        AND newer.color=d.color AND newer.version>d.version) ORDER BY d.confirmed,d.id`);
    for(const candidate of pending.iterate()){
      const mapped=recipientFor(candidate.subject);
      if(typeof mapped==='string'&&key.test(mapped)){row=candidate;recipient=mapped;break;}
      hasUnmapped=true;
    }
    if(!row)return {state:hasUnmapped?'unverified':'empty'};
    // Fail closed across a crash or transport timeout: no second dispatch of an unknown outcome.
    const claimed=db.prepare("UPDATE studio_shooting_delivery SET notify='unknown' WHERE id=? AND notify='pending'").run(row.id);
    if(claimed.changes!==1)return {state:'busy'};
    try {
      const application=active(row.intake_id);
      if(writeAdmission()!==true||application?.revoked!==0||application.subject!==row.subject||recipientFor(row.subject)!==recipient)
        return {state:'unknown',id:row.id};
      const receipt=await sendPrivate({id:row.id,recipient,text:
        `${JSON.parse(application.payload).sku} ${row.color}成片可领取（第 ${row.version} 版）：\n${row.path}`});
      if(receipt?.state==='accepted'&&typeof receipt.receiptId==='string'&&key.test(receipt.receiptId)){
        db.prepare("UPDATE studio_shooting_delivery SET notify='accepted',transport_receipt=? WHERE id=? AND notify='unknown'")
          .run(receipt.receiptId,row.id);
        return {state:'accepted',id:row.id};
      }
    }catch{/* outcome remains unknown; reconcile from original transport receipt */}
    return {state:'unknown',id:row.id};
  }
  return {confirm,view,sendNext};
}
