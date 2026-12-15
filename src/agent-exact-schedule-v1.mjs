import {createHash} from 'node:crypto';
import { canonicalJsonSchedulingV1 as json, digestCanonicalJsonSchedulingV1 as digest } from './scheduling-contract-v1.mjs';
import {authorizeCapability, validateTrustedPrincipal} from './authorization-v2.mjs';
import {normalizeSchedulingConfig} from './scheduling-admin-contract-v2.mjs';

export const exactScheduleOperation=/^JSO-SCHEDULE:[a-f0-9]{64}$/u;
const keys=['date','requestId','resourceId','timeZone','windowEnd','windowStart'];
const hour = 3600000, day = 24*hour;
const identity=/^[A-Za-z0-9][A-Za-z0-9._:-]{1,159}$/u;
const isDigest=v=>typeof v==='string'&&/^sha256:[a-f0-9]{64}$/u.test(v);
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;
const denied=code=>({ok:false,code});
const goodClock=value=>typeof value==='string'&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value);
const goodDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
export const exactScheduleFields=(input,extra=[])=>input&&Object.getPrototypeOf(input)===Object.prototype&&Object.keys(input).length===keys.length+extra.length&&
    [...keys,...extra].every(k=>Object.hasOwn(input,k))&&['requestId','resourceId'].every(k=>typeof input[k]==='string'&&identity.test(input[k]));
const hasAuthority=(principal,resourceId,capability)=>
  validateTrustedPrincipal(principal).ok&&authorizeCapability({principal,resourceId,capability}).allowed;
export const scopeNote=(permit,bindingId)=>digest({domain:'jso-exact-schedule-owner-v1',owner:permit.ownerId,
  resources:permit.resourceIds.toSorted(),issuer:bindingId});
export const workNote=(permit)=>digest({domain:'jso-exact-schedule-work-v1',workId:permit.workId,intentDigest:permit.intentDigest});
const clockIso=ms=>new Date(ms).toISOString();
const stableId=(spec, actor, workId)=>'JSO-SCHEDULE:'+createHash('sha256')
    .update(json({domain:'jso-exact-schedule-operation-v1',spec,actor,workId})).digest('hex');

export function createAgentExactScheduleV1({db,proposalStore,writeAdmissionControl,clock}) {
  function preview(principal, spec, workId) {
    if(!exactScheduleFields(spec))return denied('INVALID_REQUEST');
    if(!hasAuthority(principal,spec.resourceId,'readSchedule'))return denied('FORBIDDEN');
    if(!['Asia/Shanghai','北京时间','+08:00'].includes(spec.timeZone))return denied('UNSUPPORTED_TIME_ZONE');
    if(!goodDate(spec.date)||!goodClock(spec.windowStart)||!goodClock(spec.windowEnd)||spec.windowStart>=spec.windowEnd)
      return denied('INVALID_EXACT_SCHEDULE_SLOT');
    // No relative-day/default, no cross-day, no changes to order duration.
    const time=clock().getTime();
    const start=Date.parse(`${spec.date}T${spec.windowStart}:00+08:00`), end=Date.parse(`${spec.date}T${spec.windowEnd}:00+08:00`);
    if(start<=time||end-start<5*60000||end-start>480*60000||start>=time+32*day)
      return denied('INVALID_EXACT_SCHEDULE_SLOT');
    const active=db.prepare(`SELECT v.config_json,v.config_digest FROM scheduling_active_config a
      JOIN scheduling_config_versions v ON v.config_version=a.config_version WHERE a.id=1`).get();
    if(!active)return denied('SCHEDULING_CONFIG_NOT_ACTIVE');
    const admitted=normalizeSchedulingConfig(JSON.parse(active.config_json));
    if(!admitted.ok||admitted.configDigest!==active.config_digest||admitted.config.businessTimeZone!=='Asia/Shanghai'||
      admitted.config.schemaVersion!==3||admitted.config.externalNotifications!=='disabled')return denied('EXACT_SCHEDULE_LOCAL_ONLY_REQUIRED');
    const max=Math.max(...admitted.config.bufferRules.map(rule=>rule.bufferAfterMinutes),0);
    const localDayStart=Date.parse(spec.date+'T00:00:00+08:00');
    const operationId=stableId(spec,principal.subjectId,workId);
    const generation={operationId:operationId+':proposal',planningWindowStart:clockIso(start),
      planningWindowEnd:clockIso(Math.min(end+max*60000,localDayStart+day)),resourceScope:[spec.resourceId]};
    const result=proposalStore.preview(generation,principal.subjectId,{exact:spec});
    if(!result.ok)return result;
    const p=result.preview,item=p.proposedItems[0];
    if(p.configDigest!==active.config_digest)return denied('SCHEDULING_PREVIEW_CHANGED');
    if(p.proposedItems.length!==1||item.requestId!==spec.requestId||item.resourceId!==spec.resourceId||
      item.plannedStart!==clockIso(start)||item.plannedEnd!==clockIso(end))
      return denied('EXACT_SCHEDULE_UNAVAILABLE');
    const expectedPreview={inputDigest:p.inputDigest,resultDigest:p.resultDigest,baseScheduleRevision:p.baseScheduleRevision,
      configVersion:p.configVersion,configDigest:p.configDigest};
    const previewDigest=digest({domain:'jso-exact-schedule-preview-v1',spec,operationId,expectedPreview,
      projectionRevision:p.projectionRevision,proposalItemId:item.proposalItemId,bufferAfterMinutes:item.bufferAfterMinutes});
    return {ok:true,proposalId:p.proposalId,proposalItemId:item.proposalItemId,generation,expectedPreview,
      view:{...spec,operationId,previewDigest,expectedScheduleRevision:p.baseScheduleRevision,
        expectedProjectionRevision:p.projectionRevision,bufferAfterMinutes:item.bufferAfterMinutes,
        plannedStart:item.plannedStart,plannedEnd:item.plannedEnd}};
  }
  const receiptLookup=({operationId,principal,note,matchNote})=>{
    const row=db.prepare('SELECT receipt_json,receipt_digest FROM scheduling_proposal_decisions WHERE decision_id=?').get(operationId);
    if(!row)return {ok:true,state:'not_observed'};
    const r=JSON.parse(row.receipt_json);
    const noteMatches=matchNote?r.decisionNote===note:typeof r.decisionNote==='string'&&r.decisionNote.startsWith(note+':');
    if(json(r)!==row.receipt_json||digest(r)!==row.receipt_digest||r.decisionId!==operationId||
      r.decisionType!=='accept'||r.decidedBy!==principal.subjectId||!noteMatches)
      return denied('RECEIPT_SCOPE_MISMATCH');
    const selected=JSON.parse(r.adoptedItemsJson);
    if(!Array.isArray(selected)||selected.length!==1)return denied('RECEIPT_READBACK_UNVERIFIED');
    const item=db.prepare(`SELECT s.id AS scheduleItemId,s.resource_id AS resourceId,b.task_id AS requestId,
      s.planned_start AS currentStart,s.planned_end AS currentEnd,s.buffer_after_minutes AS currentBufferAfterMinutes,s.schedule_status AS currentScheduleState
      FROM schedule_items s JOIN schedule_item_tasks b ON s.id=b.schedule_item_id WHERE s.id=? AND s.source_ref=?`).all(selected[0].scheduleItemId,r.proposalId);
    const proposal=proposalStore.read(r.proposalId);
    if(item.length!==1||!hasAuthority(principal,item[0].resourceId,'readSchedule')||!proposal.ok)
      return denied('RECEIPT_READBACK_UNVERIFIED');
    const items=JSON.parse(proposal.proposal.proposedItemsJson);
    if(items.length!==1||items[0].proposalItemId!==selected[0].proposalItemId||items[0].requestId!==item[0].requestId||
        items[0].resourceId!==item[0].resourceId)return denied('RECEIPT_READBACK_UNVERIFIED');
    const {plannedStart,plannedEnd,bufferAfterMinutes}=items[0];
    return {ok:true,state:'scheduled',operationId,receipt:{...item[0],plannedStart,plannedEnd,bufferAfterMinutes,
      scheduleRevision:r.resultingScheduleRevision,decidedAt:r.decidedAt}};
  };
  return Object.freeze({
    prepare({principal,command,workId}){
      const p=preview(principal,command,workId);
      return p.ok?{ok:true,state:'exact_preview',requiresOwnerConfirmation:true,preview:p.view}:p;
    },
    commit({principal,command,workId,note,executionGuard}){
      if(!exactScheduleFields(command,['operationId','previewDigest','expectedScheduleRevision','expectedProjectionRevision','bufferAfterMinutes'])||
        !exactScheduleOperation.test(command.operationId)||!isDigest(command.previewDigest)||
        !['expectedScheduleRevision','expectedProjectionRevision','bufferAfterMinutes'].every(k=>nonnegative(command[k])))
        return denied('INVALID_REQUEST');
      if(!hasAuthority(principal,command.resourceId,'modifySchedule'))return denied('FORBIDDEN');
      const prior=receiptLookup({operationId:command.operationId,principal,note,matchNote:true});
      if(!prior.ok||prior.state!=='not_observed')return prior;
      if(writeAdmissionControl.isDisabled())return denied('WRITE_ADMISSION_DISABLED');
      const {operationId,previewDigest,expectedScheduleRevision,expectedProjectionRevision,bufferAfterMinutes,...spec}=command;
      const p=preview(principal,spec,workId);
      if(!p.ok)return p;
      if(['operationId','previewDigest','expectedScheduleRevision','expectedProjectionRevision','bufferAfterMinutes'].some(k=>command[k]!==p.view[k]))
        return denied('SCHEDULING_PREVIEW_CHANGED');
      const result=proposalStore.adoptPreview({
        generationCommand:p.generation,expectedPreview:p.expectedPreview,
        decision:{decisionId:operationId,proposalId:p.proposalId,decisionType:'accept',selectedProposalItemIds:[p.proposalItemId],
          decisionNote:note,reasonCode:null}
      },principal,{exact:{...p.view,projectionRevision:expectedProjectionRevision},
        executionGuard:()=>!writeAdmissionControl.isDisabled()&&executionGuard()&&!writeAdmissionControl.isDisabled()});
      if(!result.ok)return result;
      const confirmed=receiptLookup({operationId,principal,note,matchNote:true});
      // The database has committed. An unreadable receipt is still an
      // uncertain delivery; never return it as a pre-write rejection.
      if(!confirmed.ok||confirmed.state!=='scheduled')throw Error('EXACT_SCHEDULE_RECEIPT_UNVERIFIED');
      return confirmed;
    },
    receipt:receiptLookup,
  });
}
