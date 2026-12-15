import {randomUUID,createHash} from 'node:crypto';

const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code});};
const key=/^[!-~]{1,256}$/u;
const recordOnlyPrefix='record-only:';
const hash=value=>createHash('sha256').update(value).digest('hex');
const recordPrefix=scope=>recordOnlyPrefix+hash(JSON.stringify([scope.issuer,scope.ownerId,scope.resourceIds,scope.operationId]))+':';
const deliverable=state=>['approved','scheduled','shooting_completed'].includes(state);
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

export function createStudioShootingDelivery({db,clock=Date.now,writeAdmission,authorizeOwner,reviewStatus,shareRoots,recipientFor,confirmedOwnerId,findFormalOrder}) {
  const roots=shareRoots.map(shareParts);
  if(!roots.length||roots.some(r=>!r))throw Error('STUDIO_DELIVERY_ROOT_REQUIRED');
  if(typeof recipientFor!=='function')throw Error('STUDIO_DELIVERY_RECIPIENT_REQUIRED');
  db.exec(`CREATE TABLE IF NOT EXISTS studio_shooting_delivery (
    id TEXT PRIMARY KEY, intake_id TEXT NOT NULL REFERENCES studio_shooting_intake(id),
    color TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, owner TEXT NOT NULL, confirmed INTEGER NOT NULL,
    notify TEXT NOT NULL CHECK(notify IN ('pending','unknown','accepted')), transport_receipt TEXT,
    UNIQUE(intake_id,color,version)
  ) STRICT;
  -- Only the private intake DB gets this journal. The original claim stays
  -- fenced as unknown on crash, on rollback to an older build, or absent proof.
  CREATE TABLE IF NOT EXISTS studio_shooting_unsent (
    retry_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES studio_shooting_delivery(id),
    failed_at INTEGER NOT NULL, retried_at INTEGER, retried_by TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS studio_shooting_unsent_open
    ON studio_shooting_unsent(delivery_id) WHERE retried_at IS NULL;`);
  const active=id=>db.prepare(`SELECT i.*,c.revoked FROM studio_shooting_intake i
    JOIN studio_collaborator c ON c.subject=i.subject WHERE i.id=?`).get(id);
  const rows=db.prepare(`SELECT d.*,u.retry_id FROM studio_shooting_delivery d
    LEFT JOIN studio_shooting_unsent u ON d.id=u.delivery_id AND u.retried_at IS NULL
    WHERE d.intake_id=? ORDER BY d.color,d.version DESC`);
  const current=db.prepare('SELECT max(version) AS v FROM studio_shooting_delivery WHERE intake_id=? AND color=?');
  const allowedPath=path=>{const parts=shareParts(path);return parts&&roots.some(root=>parts.length>root.length&&
    root.every((part,i)=>parts[i]?.toLowerCase()===part.toLowerCase()));};
  function summary(id,state,ownerOnly=false,includeRecordOnly=true) {
    const latest=new Set(),items=[];
    for(const row of rows.iterate(id)){
      if(!includeRecordOnly&&row.id.startsWith(recordOnlyPrefix))continue;
      const {color,version,path,notify,confirmed,retry_id}=row;
      const outdated=latest.has(color);
      if(ownerOnly&&outdated)continue;
      latest.add(color);
      let notification=row.id.startsWith(recordOnlyPrefix)?'not_requested':notify;
      if(notify==='unknown'&&retry_id)notification='not_sent';
      if(notification==='pending'||notification==='not_sent'){
        if(!deliverable(state))notification='withheld';
        else if(outdated)notification='superseded';
      }
      items.push({color,version,path,confirmedAt:new Date(confirmed).toISOString(),notification,
        ...(ownerOnly&&notification==='not_sent'&&{retryId:retry_id})});
    }
    return items;
  }
  function view(subject,id) {
    const application=active(id);
    if(!application||application.subject!==subject||application.revoked)fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    const items=summary(id,reviewStatus(id).state,false,false), latest=new Map();
    for(const row of items)if(!latest.has(row.color))latest.set(row.color,row);
    const variants=JSON.parse(application.payload).variants;
    const visible=items.filter(item=>item.notification!=='withheld');
    const state=variants.every(v=>latest.get(v.color)?.notification==='accepted')?'delivered':visible.length?'partially_ready':null;
    return {state,items:visible};
  }
  function ownerItems({owner,stillAuthorized},items){
    authorizeOwner(owner,stillAuthorized,false);
    return items.map(item=>({...item,deliveries:summary(item.id,item.state,true)}));
  }
  function confirm({owner,stillAuthorized,id,color,version,path,confirmed,retryId}) {
    authorizeOwner(owner,stillAuthorized,true);
    const application=active(id), status=reviewStatus(id);
    if(!application||application.revoked||!deliverable(status.state))fail(409,'STUDIO_DELIVERY_ORDER_REQUIRED');
    if(confirmed!==true||!Number.isSafeInteger(version)||version<1||version>999||!allowedPath(path)
      ||!JSON.parse(application.payload).variants.some(row=>row.color===color))fail(400,'STUDIO_DELIVERY_INVALID');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous=db.prepare('SELECT * FROM studio_shooting_delivery WHERE intake_id=? AND color=? AND version=?').get(id,color,version);
      if(previous&&previous.path!==path)fail(409,'STUDIO_DELIVERY_VERSION_CHANGED');
      if(retryId!==undefined){
        // Never turn an ordinary duplicate confirmation into a second attempt.
        // A fresh, one-use owner decision is required for each proven non-send.
        if(typeof retryId!=='string'||previous?.notify!=='unknown'||current.get(id,color).v!==version||
          db.prepare(`UPDATE studio_shooting_unsent SET retried_at=?,retried_by=?
            WHERE delivery_id=? AND retry_id=? AND retried_at IS NULL`)
            .run(clock(),owner.subjectId,previous.id,retryId).changes!==1)
          fail(409,'STUDIO_DELIVERY_RETRY_NOT_APPLICABLE');
        db.prepare("UPDATE studio_shooting_delivery SET notify='pending' WHERE id=?").run(previous.id);
      }else if(!previous){
        const latest=current.get(id,color);
        if(version!==(latest.v??0)+1)fail(409,'STUDIO_DELIVERY_VERSION_OUT_OF_SEQUENCE');
        db.prepare("INSERT INTO studio_shooting_delivery VALUES(?,?,?,?,?,?,?,'pending',NULL)")
          .run(randomUUID(),id,color,version,path,owner.subjectId,clock());
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return view(application.subject,id);
  }
  function linked(orderId) {
    const formal=findFormalOrder?.(orderId);
    if(!formal)return null;
    const application=active(formal.intakeId);
    const status=reviewStatus(formal.intakeId);
    if(!application||application.revoked||status.orderId!==orderId)return null;
    const payload=JSON.parse(application.payload);
    // The original intake AND the canonical order agree; never infer color
    // from a filename, note, same SKU on another order, or caller.
    if(payload.sku!==formal.sku || !Array.isArray(payload.variants)||!payload.variants.length)return null;
    return {application,status,payload,formal};
  }
  function confirmedPaths(orderId) {
    const target=linked(orderId);
    if(!target)return {state:'not_tracked_for_order'};
    const items=summary(target.formal.intakeId,target.status.state);
    return {state:items.length?'paths_recorded':'not_recorded',sku:target.formal.sku,
      colors:target.payload.variants.map(v=>v.color),items,shareAccess:'not_verified'};
  }
  function recordReceipt(scope, readExact=false) {
    const prefix=recordPrefix(scope);
    const matches=db.prepare('SELECT * FROM studio_shooting_delivery WHERE id LIKE ? LIMIT 2').all(prefix+'%');
    if(matches.length>1)fail(409,'STUDIO_DELIVERY_RECEIPT_UNVERIFIED');
    const row=matches[0];
    if(!row)return {ok:true,state:'not_observed'};
    const orderId=findFormalOrder?.(null,row.intake_id)?.orderId;
    const target=orderId&&linked(orderId);
    if(!target||row.owner!==confirmedOwnerId||row.notify!=='unknown'||row.transport_receipt!==null)
      fail(409,'STUDIO_DELIVERY_RECEIPT_UNVERIFIED');
    const receipt={orderId,sku:target.formal.sku,color:row.color,version:row.version,path:row.path};
    if(readExact&&row.id!==prefix+hash(JSON.stringify([scope.workId,scope.intentDigest,receipt])))
      fail(409,'IDEMPOTENCY_KEY_REUSE');
    return {ok:true,state:'registered',operationId:scope.operationId,receipt:{...receipt,
      confirmedBy:row.owner,confirmedAt:new Date(row.confirmed).toISOString(),
      notification:'not_requested',shareAccess:'not_verified'}};
  }
  function recordConfirmedPath({scope,command}) {
    // Private runtime port only. The HTTP verifier supplies the exact, signed
    // Kaka operation AFTER Core's trusted human confirmation. Owner identity
    // is this existing studio runtime's owner binding, never a caller value.
    if(writeAdmission()!==true)fail(503,'WRITE_ADMISSION_DISABLED');
    if(typeof confirmedOwnerId!=='string'||!confirmedOwnerId||!findFormalOrder)fail(404,'STUDIO_DELIVERY_UNAVAILABLE');
    const target=linked(command.orderId);
    if(!target)fail(409,'STUDIO_DELIVERY_ORDER_LINK_REQUIRED');
    if(target.status.state!=='shooting_completed')fail(409,'STUDIO_DELIVERY_SHOOTING_NOT_COMPLETED');
    if(command.sku!==target.formal.sku||!target.payload.variants.some(v=>v.color===command.color)||
      !Number.isSafeInteger(command.version)||command.version<1||command.version>999||!allowedPath(command.path))
      fail(422,'STUDIO_DELIVERY_INVALID');
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior=recordReceipt(scope,true);
      if(prior.state==='registered'){db.exec('COMMIT');return prior;}
      const latest=current.get(target.formal.intakeId,command.color).v??0;
      if(command.version!==latest+1)fail(409,'STUDIO_DELIVERY_VERSION_OUT_OF_SEQUENCE');
      const {orderId,sku,color,version,path}=command;
      const id=recordPrefix(scope)+hash(JSON.stringify([scope.workId,scope.intentDigest,{orderId,sku,color,version,path}]));
      // Never enter the legacy sender's pending queue. Unknown is the
      // old-schema non-dispatchable storage sentinel; record-only IDs project
      // the actual state, "notification not requested". There is no bearer,
      // URL visit, read/write of the path, or network delivery at this point.
      db.prepare("INSERT INTO studio_shooting_delivery VALUES(?,?,?,?,?,?,?,'unknown',NULL)")
        .run(id,target.formal.intakeId,color,version,path,confirmedOwnerId,clock());
      const result=recordReceipt(scope,true);
      db.exec('COMMIT');
      return result;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }

  async function sendNext(sendPrivate) {
    if(writeAdmission()!==true)return {state:'disabled'};
    let row,recipient,hasUnmapped=false;
    // Leave unmapped deliveries pending without blocking other recipients. Breaking the
    // iterator releases the read before the durable claim below.
    const pending=db.prepare(`SELECT d.*,i.subject,i.payload FROM studio_shooting_delivery d JOIN studio_shooting_intake i ON i.id=d.intake_id
      JOIN studio_collaborator c ON c.subject=i.subject WHERE d.notify='pending' AND c.revoked=0
      AND NOT EXISTS (SELECT 1 FROM studio_shooting_delivery newer WHERE newer.intake_id=d.intake_id
        AND newer.color=d.color AND newer.version>d.version) ORDER BY d.confirmed,d.id`);
    for(const candidate of pending.iterate()){
      if(!deliverable(reviewStatus(candidate.intake_id).state))continue;
      const mapped=recipientFor(candidate.subject);
      if(typeof mapped==='string'&&key.test(mapped)){row=candidate;recipient=mapped;break;}
      hasUnmapped=true;
    }
    if(!row)return {state:hasUnmapped?'unverified':'empty'};
    // Fail closed across a crash or transport timeout: no second dispatch of an unknown outcome.
    const claimed=db.prepare("UPDATE studio_shooting_delivery SET notify='unknown' WHERE id=? AND notify='pending'").run(row.id);
    if(claimed.changes!==1)return {state:'busy'};
    try {
      const canDispatch=()=>{
        const application=active(row.intake_id);
        return writeAdmission()===true&&application?.revoked===0&&application.subject===row.subject&&
          recipientFor(row.subject)===recipient&&current.get(row.intake_id,row.color).v===row.version&&
          deliverable(reviewStatus(row.intake_id).state);
      };
      const receipt=canDispatch()?await sendPrivate({id:row.id,recipient,text:
        `${JSON.parse(row.payload).sku} ${row.color}成片可领取（第 ${row.version} 版）：\n${row.path}`},
        canDispatch):{state:'not_sent'};
      if(receipt?.state==='not_sent'){
        db.prepare('INSERT INTO studio_shooting_unsent(retry_id,delivery_id,failed_at) VALUES(?,?,?)')
          .run(randomUUID(),row.id,clock());
        return {state:'not_sent',id:row.id};
      }
      if(receipt?.state==='accepted'&&typeof receipt.receiptId==='string'&&key.test(receipt.receiptId)){
        db.prepare("UPDATE studio_shooting_delivery SET notify='accepted',transport_receipt=? WHERE id=? AND notify='unknown'")
          .run(receipt.receiptId,row.id);
        return {state:'accepted',id:row.id};
      }
    }catch{/* outcome remains unknown; reconcile from original transport receipt */}
    return {state:'unknown',id:row.id};
  }
  return {confirm,view,sendNext,ownerItems,confirmedPaths,recordConfirmedPath,recordReceipt};
}
