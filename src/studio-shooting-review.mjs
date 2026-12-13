import {validateTrustedPrincipal} from './authorization-v2.mjs';
import {validateV3Submission} from './contract-validator.mjs';

const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code});};
const operation=id=>'coffer-intake:'+id;
const typedId=id=>typeof id==='string'&&idPattern.test(id);

export function createStudioShootingReview({db,orders,writeAdmission,ownerSubjectId,clock=Date.now}){
  if(typeof ownerSubjectId!=='string'||!ownerSubjectId.trim()||ownerSubjectId.length>160)
    throw Error('STUDIO_SHOOTING_OWNER_BINDING_REQUIRED');
  db.exec(`CREATE TABLE IF NOT EXISTS studio_shooting_owner_attempt (
    intake_id TEXT PRIMARY KEY REFERENCES studio_shooting_intake(id),
    owner TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','rejected')), created INTEGER NOT NULL
  ) STRICT;`);
  const find=id=>typedId(id)&&db.prepare(`SELECT i.*, c.label, c.revoked FROM studio_shooting_intake i
    JOIN studio_collaborator c ON c.subject=i.subject WHERE i.id=?`).get(id);
  function authenticOwner(owner){
    const resources=orders.prepare('SELECT resource_id FROM scheduling_resources').all();
    return validateTrustedPrincipal(owner).ok && owner.role==='administrator' && owner.subjectId===ownerSubjectId && resources.length>0
      && resources.every(({resource_id})=>owner.resourceIds.includes(resource_id));
  }
  function authorize(owner,stillAuthorized,write){
    if(!authenticOwner(owner)||stillAuthorized?.(owner,write)!==true)fail(403,'STUDIO_OWNER_REQUIRED');
    if(write&&writeAdmission()!==true)fail(503,'WRITE_ADMISSION_DISABLED');
  }
  function status(id) {
    const prior=db.prepare('SELECT state,owner FROM studio_shooting_owner_attempt WHERE intake_id=?').get(id);
    if(!prior)return {state:'received'};
    const receipt=orders.prepare(`SELECT r.id, r.request_lifecycle, o.response_json FROM requests_v2 r
      JOIN operations o ON o.operation_id=r.source_operation_id
      WHERE r.source_operation_id=? AND o.kind='business.order.create.v3'`).get(operation(id));
    const proof=receipt&&JSON.parse(receipt.response_json);
    if(!receipt||proof?.ok!==true||proof?.requestId!==receipt.id||proof?.actor!==prior.owner)
      return {state:prior.state==='rejected'?'review_required':'review_unknown'};
    // The production run can be fulfilled before any files are delivered.
    if(receipt.request_lifecycle==='fulfilled')return {state:'shooting_completed',orderId:receipt.id};
    if(receipt.request_lifecycle!=='open')return {state:'order_closed',orderId:receipt.id};
    const sessions=orders.prepare(`SELECT s.planned_start AS startsAt,s.planned_end AS endsAt FROM schedule_items s
      JOIN schedule_item_tasks t ON t.schedule_item_id=s.id WHERE t.task_id=? AND s.schedule_status<>'cancelled'
      ORDER BY s.planned_start`).all(receipt.id);
    return {state:sessions.length?'scheduled':'approved',orderId:receipt.id,sessions};
  }
  function ownerView(row){
    return {id:row.id,submittedBy:row.label,request:JSON.parse(row.payload),...status(row.id)};
  }
  function list({owner,stillAuthorized,cursor=null}) {
    authorize(owner,stillAuthorized,false);
    const match=typeof cursor==='string'&&/^(\d{1,16}):([a-f0-9-]{36})$/u.exec(cursor);
    if(cursor!==null&&(!match||!Number.isSafeInteger(Number(match[1]))||!typedId(match[2])))
      fail(400,'STUDIO_SHOOTING_CURSOR_INVALID');
    const rows=db.prepare(`SELECT i.*, c.label FROM studio_shooting_intake i JOIN studio_collaborator c
      ON c.subject=i.subject WHERE c.revoked=0 ${match?'AND (i.created,i.id)<(?,?)':''}
      ORDER BY i.created DESC,i.id DESC LIMIT 31`).all(...(match?[Number(match[1]),match[2]]:[]));
    const page=rows.slice(0,30), tail=page.at(-1);
    return {items:page.map(ownerView),nextCursor:rows.length>30?`${tail.created}:${tail.id}`:null};
  }
  function attachment({id,attachmentId,owner,stillAuthorized,read}){
    authorize(owner,stillAuthorized,false);
    const row=find(id);
    if(!row||row.revoked||!JSON.parse(row.payload).attachmentIds.includes(attachmentId)||typeof read!=='function')
      fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    return read({attachmentId,operationId:operation(id)})??fail(404,'STUDIO_SHOOTING_NOT_FOUND');
  }
  async function approve({id,owner,stillAuthorized,input,createOrder}) {
    authorize(owner,stillAuthorized,true);
    const row=find(id);
    if(!row||row.revoked)fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    const already=status(id);
    const retry=already.state==='review_required'&&input?.retryRejected===true;
    if(!retry&&already.state!=='received')return already;
    if(!retry&&input?.retryRejected===true)fail(409,'STUDIO_SHOOTING_RETRY_NOT_APPLICABLE');
    if(!input||input.confirmed!==true||!Number.isSafeInteger(input.expectedScheduleRevision)
      ||!Number.isSafeInteger(input.expectedProjectionRevision)||typeof createOrder!=='function'
      ||!input.submission||typeof input.submission!=='object'||Array.isArray(input.submission))fail(400,'STUDIO_SHOOTING_APPROVAL_INVALID');
    const {sku,desiredDate,attachmentIds}=JSON.parse(row.payload);
    const submission={...input.submission,operationId:operation(id),sku,desiredDate,
      requestedBy:row.label,uploadIds:attachmentIds};
    if(!validateV3Submission(submission).ok)fail(400,'STUDIO_SHOOTING_APPROVAL_INVALID');
    // No transaction is held across the native JSO write. Persist the dispatch fence first.
    const acquired=(retry
      ? db.prepare("UPDATE studio_shooting_owner_attempt SET state='pending', created=? WHERE intake_id=? AND owner=? AND state='rejected'")
        .run(clock(),id,owner.subjectId)
      : db.prepare("INSERT INTO studio_shooting_owner_attempt VALUES(?,?,'pending',?) ON CONFLICT(intake_id) DO NOTHING")
        .run(id,owner.subjectId,clock())).changes===1;
    if(!acquired)return status(id);
    const command={submission,expectedScheduleRevision:input.expectedScheduleRevision,expectedProjectionRevision:input.expectedProjectionRevision};
    try {
      authorize(owner,stillAuthorized,true);
      if(!find(id)||find(id).revoked)fail(404,'STUDIO_SHOOTING_NOT_FOUND');
      const result=await createOrder({principal:owner,command});
      if(result?.ok===false && ['INVALID_REQUEST','INVALID_UPLOAD_REFERENCE','SCHEDULING_REVISION_CONFLICT','FORBIDDEN',
        'SCHEDULING_QUIESCENCE_HELD','WRITE_ADMISSION_DISABLED','BUSINESS_SCHEMA12_REQUIRED'].includes(result.code))
        db.prepare("UPDATE studio_shooting_owner_attempt SET state='rejected' WHERE intake_id=?").run(id);
    }catch{/* Don't replay: the existing V3 receipt, not an exception, resolves the result. */}
    return status(id);
  }
  return {status,list,approve,authorize,attachment};
}
