import {randomUUID} from 'node:crypto';
import {authorizeCapability,createTrustedPrincipal} from './authorization-v2.mjs';
import {normalizeScheduleRescheduleCommandV1} from './sqlite-schedule-reschedule-store-v1.mjs';

const resourceId='Jenn';
const day=86400000;
const beijingOffset=8*3600000;
const error=(status,code)=>Object.assign(new Error(code),{status,code});
const shape=(obj,...fields)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===fields.length&&fields.every(k=>Object.hasOwn(obj,k));
const orderKey=/^[A-Za-z0-9._:-]{1,120}$/;
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const view=(row,proof)=>({version:row.version,orderId:proof.orderId,before:proof.before,after:proof.after});
const receiptReader=createTrustedPrincipal({subjectId:'studio-receipt-reader',role:'viewer',resourceIds:[resourceId]}).principal;
export const canDecideStudio=principal=>principal?.role==='administrator'&&
  authorizeCapability({principal,capability:'administer',resourceId}).allowed;

export function createStudioDecisionRuntime({db,orders,clock,core,validOrder,investigation,recoveryOnly}) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_decision(version TEXT PRIMARY KEY,matter_id TEXT NOT NULL REFERENCES studio_matter(id),
    actor TEXT NOT NULL, proof TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('preview','superseded','pending','blocked')),
    created INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS studio_decision_by_matter ON studio_decision(matter_id);`);
  const matterById=id=>db.prepare('SELECT * FROM studio_matter WHERE id=?').get(id);
  const latest=id=>db.prepare('SELECT * FROM studio_decision WHERE matter_id=? ORDER BY rowid DESC LIMIT 1').get(id);
  const versionById=(id,version)=>db.prepare('SELECT * FROM studio_decision WHERE matter_id=? AND version=?').get(id,version);
  const activeColleague=row=>db.prepare('SELECT 1 FROM studio_collaborator WHERE subject=? AND revoked=0').get(row.subject);
  function checkMatter(row,body) {
    if(!row||!activeColleague(row)||!validOrder(row.subject,body.orderId))throw error(409,'STUDIO_REQUEST_NO_LONGER_VALID');
  }
  const order=id=>orders.prepare("SELECT id,name FROM requests_v2 WHERE id=? AND request_lifecycle='open'").get(id);
  const sessions=id=>orders.prepare(`SELECT s.id,s.resource_id,s.planned_start,s.planned_end FROM schedule_items s
    JOIN schedule_item_tasks t ON t.schedule_item_id=s.id
    WHERE t.task_id=? AND s.schedule_status<>'cancelled'`).all(id);
  function revisions(){
    return orders.prepare('SELECT schedule_revision AS expectedScheduleRevision,projection_revision AS expectedProjectionRevision FROM revision_counters WHERE id=1').get();
  }
  function activeDigest(){
    return orders.prepare(`SELECT c.config_digest FROM scheduling_active_config a
      JOIN scheduling_config_versions c ON c.config_version=a.config_version WHERE a.id=1`).get()?.config_digest;
  }
  function allowedRecovery(row,principal){
    const decision=latest(row.id);
    if(decision?.state!=='pending'||decision.actor!==principal.subjectId||!activeColleague(row))return false;
    const proof=JSON.parse(decision.proof);
    return Boolean(proof.orderId&&validOrder(row.subject,proof.orderId));
  }
  async function preparedAdvice(id) {
    try{
      const record=await core.review(id);
      return record?.state==='completed'&&typeof record.advice==='string'&&record.advice.trim()?record.advice.slice(0,6000):null;
    }catch{return null;}
  }
  function readResult(id,agent,verified) {
    const row=latest(id);
    if(row?.state==='blocked')return {state:'needs_repreview'};
    if(row?.state!=='pending')return null;
    const p=JSON.parse(row.proof);
    let result;
    try{result=agent.readReceipt({principal:receiptReader,command:{operationId:p.operationId}});}catch{return {state:'decision_unknown'};}
    if(!result?.ok||!result.receipt)return {state:'decision_unknown'};
    const r=result.receipt;
    if(p.kind==='move'){
      const digest=normalizeScheduleRescheduleCommandV1(p.command).commandDigest;
      if(investigation&&!orders.prepare(`SELECT 1 FROM schedule_reschedule_operations
        WHERE operation_id=? AND actor_id=? AND command_digest=? AND schedule_item_id=? AND resource_id=?
        AND EXISTS(SELECT 1 FROM json_each(receipt_json,'$.requestIds') WHERE value=?)`)
        .get(p.operationId,row.actor,digest,p.command.scheduleItemId,resourceId,p.orderId))return {state:'decision_unknown'};
      if(result.kind!=='reschedule'||r.operationId!==p.operationId||r.resourceId!==resourceId||r.commandDigest!==digest||
        r.scheduleItemId!==p.command.scheduleItemId||r.after?.plannedStart!==p.after.start||r.after?.plannedEnd!==p.after.end)return {state:'decision_unknown'};
    }else{
      const d=p.command.decision;
      if(result.kind!=='proposalDecision'||r.decisionId!==p.operationId||r.proposalId!==d.proposalId||r.decisionType!==d.decisionType||
        r.adoptedItems?.length!==1||r.adoptedItems[0].proposalItemId!==d.selectedProposalItemIds[0])return {state:'decision_unknown'};
    }
    if(verified){
      verified.itemId=p.kind==='move'?r.scheduleItemId:r.adoptedItems[0].scheduleItemId;
      verified.revision=p.kind==='move'?r.scheduleRevision:r.resultingScheduleRevision;
    }
    return {state:'applied',decision:{start:p.after.start,end:p.after.end}};
  }
  function investigationContext({row,body,principal,agent,stillAuthorized,reauthorize},version){
    const saved=latest(row.id);
    const guard=()=>{
      const live=latest(row.id);
      if(!stillAuthorized()||!canDecideStudio(principal)||!saved||saved.state!=='pending'||
        saved.actor!==principal.subjectId||saved.version!==version||live?.version!==version||
        live.actor!==saved.actor||live.state!=='pending'||live.proof!==saved.proof||
        matterById(row.id)?.payload!==row.payload)throw error(403,'STUDIO_INVESTIGATION_FORBIDDEN');
      checkMatter(row,body);
      if(recoveryOnly&&!allowedRecovery(row,principal))throw error(403,'STUDIO_INVESTIGATION_FORBIDDEN');
    };
    guard();
    const p=JSON.parse(saved.proof);
    if(p.operationId!=='STUDIO-C-'+version||p.kind!==body.kind||body.orderId&&body.orderId!==p.orderId||
      (p.kind==='move'?p.command.operationId:p.command.decision.decisionId)!==p.operationId)
      throw error(409,'STUDIO_PREVIEW_CHANGED');
    function goal(itemId,view){
      if(!order(p.orderId))return 'unknown';
      const rows=sessions(p.orderId);
      if(rows.length!==1)return 'unknown';
      const s=rows[0];
      if(s.resource_id!==resourceId)return 'unknown';
      if(view)view.currentWindow={start:s.planned_start,end:s.planned_end};
      return (!itemId||s.id===itemId)&&s.planned_start===p.after.start&&s.planned_end===p.after.end?'matches':'changed';
    }
    function snapshot(){
      const verified={};
      const result=readResult(row.id,agent,verified);
      const operation=result?.state==='applied'?'verified':'unknown';
      const view={operation};
      view.goal=goal(verified.itemId||p.command.scheduleItemId,view);
      return {...result,recovery:view};
    }
    const original={};
    // A newer, independently verified move can explain a difference. It
    // cannot prove that the original operation ran when its receipt is absent.
    function trace(){
      if(!original.itemId||!Number.isSafeInteger(original.revision))return 'unconfirmed';
      const later=orders.prepare(`SELECT operation_id FROM schedule_reschedule_operations
        WHERE schedule_item_id=? AND resource_id=? ORDER BY rowid DESC LIMIT 1`).get(original.itemId,resourceId);
      if(!later||later.operation_id===p.operationId)return 'unconfirmed';
      try{
        const result=agent.readReceipt({principal:receiptReader,command:{operationId:later.operation_id}});
        const r=result?.receipt;
        if(result?.ok&&result.kind==='reschedule'&&r?.operationId===later.operation_id&&
          r.scheduleItemId===original.itemId&&r.resourceId===resourceId&&r.scheduleRevision>original.revision)
          return 'later_change';
      }catch{}
      return 'unconfirmed';
    }
    return {version,requestId:row.id,guard,snapshot,reauthorize,
      revision:()=>revisions()?.expectedScheduleRevision,
      inspect:action=>action==='CURRENT'?goal(p.command.scheduleItemId):action==='TRACE'?trace():
        readResult(row.id,agent,original)?.state==='applied'?'verified':'unknown'};
  }
  async function reconcile(args,version){
    const ctx=investigationContext(args,version);
    await investigation.run(ctx);
    await ctx.reauthorize();
    ctx.guard();
    return {ok:true,...investigation.report(ctx)};
  }
  function previewMatter({row,body,principal,agent,input,stillAuthorized}){
    if(!shape(input,'orderId','startsAt')||typeof input.orderId!=='string'||!orderKey.test(input.orderId)||
      !time(input.startsAt)||Date.parse(input.startsAt)<=clock()||Date.parse(input.startsAt)>clock()+32*day)
      throw error(400,'STUDIO_DECISION_INPUT_INVALID');
    checkMatter(row,body);
    if(!stillAuthorized())throw error(403,'STUDIO_OWNER_REQUIRED');
    if(latest(row.id)?.state==='pending')throw error(409,'STUDIO_RECONCILE_FIRST');
    if(body.orderId&&input.orderId!==body.orderId||!order(input.orderId))throw error(409,'STUDIO_ORDER_NOT_READY');
    const existing=sessions(input.orderId);
    const version=randomUUID(),operationId='STUDIO-C-'+version, current=revisions();
    let proof;
    if(body.kind==='move'){
      if(existing.length!==1||existing[0].resource_id!==resourceId)throw error(409,'STUDIO_ORDER_NEEDS_ONE_SESSION');
      const s=existing[0], duration=Date.parse(s.planned_end)-Date.parse(s.planned_start);
      const configDigest=activeDigest();
      if(!configDigest||!current||!Number.isFinite(duration)||duration<=0)throw error(409,'STUDIO_ORDER_NOT_READY');
      const result=agent.proposeReschedule({principal,command:{operationId,scheduleItemId:s.id,resourceId,
        plannedStart:input.startsAt,plannedEnd:new Date(Date.parse(input.startsAt)+duration).toISOString(),configDigest,...current}});
      if(!result.ok)throw error(409,result.code);
      proof={kind:'move',orderId:input.orderId,operationId,current,command:result.command,
        before:{start:result.before.plannedStart,end:result.before.plannedEnd},
        after:{start:result.after.plannedStart,end:result.after.plannedEnd,bufferMinutes:result.after.bufferAfterMinutes}};
    }else{
      if(existing.length||!current)throw error(409,'STUDIO_ORDER_ALREADY_SCHEDULED');
      const endOfDay=(Math.floor((Date.parse(input.startsAt)+beijingOffset)/day)+1)*day-beijingOffset;
      const found=agent.generateProposal({principal,command:{operationId:'STUDIO-P-'+version,resourceScope:[resourceId],
        planningWindowStart:input.startsAt,planningWindowEnd:new Date(endOfDay).toISOString()}});
      if(!found.ok)throw error(409,found.code);
      const p=found.preview;
      const selected=p.proposedItems.filter(item=>item.requestId===input.orderId&&item.resourceId===resourceId);
      if(selected.length!==1)throw error(409,'STUDIO_ORDER_NO_SAFE_SLOT');
      const s=selected[0];
      if(p.baseScheduleRevision!==current.expectedScheduleRevision)throw error(409,'STUDIO_PREVIEW_CHANGED');
      proof={kind:'insert',orderId:input.orderId,operationId,current,before:null,
        after:{start:s.plannedStart,end:s.plannedEnd,bufferMinutes:s.bufferAfterMinutes},
        command:{generationCommand:p.generationCommand,expectedPreview:Object.fromEntries(
          ['inputDigest','resultDigest','baseScheduleRevision','configVersion','configDigest'].map(k=>[k,p[k]])),
          decision:{decisionId:operationId,proposalId:p.proposalId,decisionType:p.proposedItems.length===1?'accept':'partiallyAccept',
            selectedProposalItemIds:[s.proposalItemId],decisionNote:null,reasonCode:null}}};
    }
    db.exec('BEGIN IMMEDIATE');
    try{
      // One visible decision candidate per matter. A sent confirmation cannot be replaced.
      if(latest(row.id)?.state==='pending')throw error(409,'STUDIO_RECONCILE_FIRST');
      db.prepare("UPDATE studio_decision SET state='superseded' WHERE matter_id=? AND state='preview'").run(row.id);
      db.prepare("INSERT INTO studio_decision VALUES(?,?,?,?,'preview',?)").run(version,row.id,principal.subjectId,JSON.stringify(proof),clock());
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return {ok:true,state:'preview',preview:view({version},proof)};
  }
  function confirmMatter(args) {
    const {row,body,principal,agent,input,stillAuthorized}=args;
    if(!shape(input,'version','confirmed')||typeof input.version!=='string'||input.confirmed!==true)throw error(400,'STUDIO_CONFIRMATION_REQUIRED');
    const version=versionById(row.id,input.version);
    if(!version||latest(row.id)?.version!==version.version||version.actor!==principal.subjectId||
      !['preview','pending'].includes(version.state))throw error(409,'STUDIO_PREVIEW_CHANGED');
    if(version.state==='pending')return {ok:true,...readResult(row.id,agent)};
    checkMatter(row,body);
    if(!stillAuthorized())throw error(403,'STUDIO_OWNER_REQUIRED');
    const p=JSON.parse(version.proof),current=revisions();
    if(!current||Object.keys(p.current).some(key=>p.current[key]!==current[key])){
      db.prepare("UPDATE studio_decision SET state='blocked' WHERE version=? AND state='preview'").run(version.version);
      throw error(409,'STUDIO_PREVIEW_CHANGED');
    }
    // Reserve the original id before invoking JSO. If the call has an uncertain result,
    // never call it again: only read the original, integrity-checked business receipt.
    if(db.prepare("UPDATE studio_decision SET state='pending' WHERE version=? AND state='preview'").run(version.version).changes!==1){
      const admitted=latest(row.id);
      if(admitted?.version!==version.version||admitted.state!=='pending')throw error(409,'STUDIO_PREVIEW_CHANGED');
      return {ok:true,...readResult(row.id,agent)};
    }
    let result;
    try{
      const executionGuard=()=>stillAuthorized()&&Boolean(activeColleague(row))&&validOrder(row.subject,body.orderId);
      result=p.kind==='move'?agent.reschedule({principal,command:p.command,executionGuard})
        :agent.adoptProposal({principal,command:p.command,executionGuard});
    }catch{
      return investigation?reconcile(args,version.version):{ok:true,...readResult(row.id,agent)};
    }
    if(investigation&&typeof result?.ok!=='boolean')return reconcile(args,version.version);
    if(!result.ok){
      db.prepare("UPDATE studio_decision SET state='blocked' WHERE version=? AND state='pending'").run(version.version);
      throw error(409,result.code);
    }
    const receipt=readResult(row.id,agent);
    if(investigation&&receipt?.state==='decision_unknown')return reconcile(args,version.version);
    return {ok:true,...receipt};
  }
  return {
    readResult,
    async owner({action,id,input,principal,agent,stillAuthorized,reauthorize}) {
      if(!canDecideStudio(principal))throw error(403,'STUDIO_OWNER_REQUIRED');
      if(!agent||typeof core.review!=='function')throw error(503,'STUDIO_DECISION_UNAVAILABLE');
      if(action==='queue')return {ok:true,matters:db.prepare(`SELECT m.id,m.payload,m.submitted_as,m.subject FROM studio_matter m
        ORDER BY m.created DESC,m.rowid DESC LIMIT 25`).all()
        .filter(m=>!recoveryOnly||allowedRecovery(m,principal)).map(m=>{
        const {kind,startsAt,urgency}=JSON.parse(m.payload);
        return {id:m.id,submitter:m.submitted_as,kind,startsAt,urgency,...readResult(m.id,agent)};
      })};
      const row=matterById(id);
      if(!row||recoveryOnly&&!allowedRecovery(row,principal))throw error(404,'STUDIO_MATTER_NOT_FOUND');
      const body=JSON.parse(row.payload),args={row,body,principal,agent,input,stillAuthorized,reauthorize};
      if(action==='confirm')return confirmMatter(args);
      if(action==='reconcile'&&investigation){
        if(!shape(input,'version')||typeof input.version!=='string')throw error(400,'STUDIO_DECISION_INPUT_INVALID');
        return reconcile(args,input.version);
      }
      if(action==='preview'){
        if(!await preparedAdvice(id))throw error(409,'STUDIO_KAKA_NOT_READY');
        return previewMatter(args);
      }
      const advice=recoveryOnly?null:await preparedAdvice(id),saved=latest(id);
      if(!stillAuthorized())throw error(403,'STUDIO_OWNER_REQUIRED');
      const mine=investigation&&saved?.state==='pending'&&saved.actor===principal.subjectId;
      const current=mine?investigation.report(investigationContext(args,saved.version)):readResult(id,agent);
      return {ok:true,matter:{id,submitter:row.submitted_as,...body},advice,
        ...(investigation&&{recoveryEnabled:true}),
        ...(mine&&(current.recovery.waiting||recoveryOnly&&!current.recovery.order&&current.recovery.status!=='exhausted')&&{resumeVersion:saved.version}),
        ...(saved?.state==='preview'&&{preview:view(saved,JSON.parse(saved.proof))}),...current};
    }
  };
}
