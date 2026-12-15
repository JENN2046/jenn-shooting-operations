import { createAgentExactScheduleV1 } from './agent-exact-schedule-v1.mjs';
import { calendarRangeDates, projectCalendarRange } from './agent-calendar-range-v1.mjs';
import { firstSlot } from './deterministic-scheduler-v1.mjs';
import { readAgentBusinessFactsV3 } from './agent-business-facts-v3.mjs';
import { readAgentDailyBriefingV1 } from './agent-daily-briefing-v1.mjs';
import { agentCommandDigest } from './jso-agent-api-v1.mjs';
import { canonicalJsonSchedulingV1, digestCanonicalJsonSchedulingV1 } from './scheduling-contract-v1.mjs';
import { authorizeCapability, validateTrustedPrincipal } from './authorization-v2.mjs';
import { normalizeSchedulingConfig, compileSchedulingCalendarDate } from './scheduling-admin-contract-v2.mjs';

const denied = code => ({ ok: false, code });
function checkedReceipt(row) {
  try {
    const receipt = JSON.parse(row.receipt_json);
    return canonicalJsonSchedulingV1(receipt) === row.receipt_json
      && digestCanonicalJsonSchedulingV1(receipt) === row.receipt_digest ? receipt : null;
  } catch { return null; }
}

function exact(input, keys) {
  return input && Object.getPrototypeOf(input) === Object.prototype
    && Reflect.ownKeys(input).length === keys.length && keys.every(key => {
      const d = Object.getOwnPropertyDescriptor(input, key);
      return d && Object.hasOwn(d, 'value') && d.enumerable;
    });
}
function scoped(principal, ids, capability = 'readSchedule') {
  return validateTrustedPrincipal(principal).ok && Array.isArray(ids) && ids.length > 0
    && new Set(ids).size === ids.length
    && ids.every(resourceId => authorizeCapability({ principal, resourceId, capability }).allowed);
}
function isoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00.000Z'))
    && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}
function readTransaction(db, work) {
  db.exec('BEGIN DEFERRED');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}
const revisions = db => db.prepare('SELECT schedule_revision AS scheduleRevision,projection_revision AS projectionRevision FROM revision_counters WHERE id=1').get() ?? null;
const activeConfig = db => db.prepare(`SELECT v.config_version,v.config_json,v.config_digest,v.calendar_compiler_version
  FROM scheduling_active_config a JOIN scheduling_config_versions v ON v.config_version=a.config_version WHERE a.id=1`).get();
const compileDay = (row,config,resourceId,date) => compileSchedulingCalendarDate({configJson:config, resourceId,date,
  calendarCompilerVersion:row.calendar_compiler_version,timeZoneDataVersion:process.versions.tz});
const businessSchemaReady = db => Boolean(db.prepare(`SELECT 1 FROM schema_migrations
  WHERE version = 11 AND name = 'business_calendar_and_reschedule'`).get());
function validConfig(row) {
  if (!row) return null;
  try {
    const n = normalizeSchedulingConfig(JSON.parse(row.config_json));
    return n.ok && n.configJson === row.config_json && n.configDigest === row.config_digest ? n.config : null;
  } catch { return null; }
}
const decisionSummary = receipt => ({ decisionId: receipt.decisionId, proposalId: receipt.proposalId,
  decisionType: receipt.decisionType, selectedProposalItemIds: receipt.selectedProposalItemIdsJson === null ? null : JSON.parse(receipt.selectedProposalItemIdsJson),
  adoptedItems: receipt.adoptedItemsJson === null ? null : JSON.parse(receipt.adoptedItemsJson), baseScheduleRevision: receipt.baseScheduleRevision,
  resultingScheduleRevision: receipt.resultingScheduleRevision, reasonCode: receipt.reasonCode,
  decidedAt: receipt.decidedAt, decisionCommandDigest: receipt.decisionCommandDigest });
const rescheduleSummary = receipt => ({ operationId: receipt.operationId, scheduleItemId: receipt.after?.scheduleItemId,
  resourceId: receipt.after?.resourceId, before: receipt.before, after: receipt.after,
  scheduleRevision: receipt.scheduleRevision, projectionRevision: receipt.projectionRevision,
  commandDigest: receipt.commandDigest, notificationStatus: receipt.notificationStatus });

/** Local injected facade. Authentication and exact write grants belong to its trusted adapter.
 * No user/model supplied role, approval reference or prompt can create that authority.
 */
export function createAgentSchedulingServiceV1({ db, proposalStore, application, writeAdmissionControl, clock = () => new Date() } = {}) {
  if (!db || typeof proposalStore?.preview !== 'function' || typeof proposalStore?.adoptPreview !== 'function'
    || typeof application?.reschedule !== 'function' || typeof writeAdmissionControl?.isDisabled !== 'function') {
    throw new TypeError('trusted database, proposal store, application and write-admission control required');
  }
  const exactSchedule=createAgentExactScheduleV1({db,proposalStore,writeAdmissionControl,clock});
  return Object.freeze({
    exactSchedule,
    previewShift({principal, command}) {
      if (!exact(command,['operationId','scheduleItemId','resourceId','minutes','expectedScheduleRevision','expectedProjectionRevision'])) return denied('INVALID_REQUEST');
      if (!scoped(principal,[command.resourceId])) return denied('FORBIDDEN');
      if (!Number.isSafeInteger(command.minutes) || command.minutes===0 || Math.abs(command.minutes)>1440) return denied('SHIFT_MINUTES_INVALID');
      const row=db.prepare('SELECT planned_start,planned_end,resource_id FROM schedule_items WHERE id=?').get(command.scheduleItemId);
      if (!row || row.resource_id!==command.resourceId) return denied('SCHEDULE_ITEM_NOT_FOUND');
      const configRow=activeConfig(db),config=validConfig(configRow);
      if (!config || config.businessTimeZone!=='Asia/Shanghai') return denied('SCHEDULING_CONFIG_INVALID');
      const start=new Date(Date.parse(row.planned_start)+command.minutes*60000).toISOString();
      const end=new Date(Date.parse(row.planned_end)+command.minutes*60000).toISOString();
      const day=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
      if(day(start)!==day(row.planned_start)||day(end)!==day(row.planned_end))return denied('SHIFT_MUST_REMAIN_SAME_DAY');
      const {minutes,...ids}=command;
      const result=this.proposeReschedule({principal,command:{...ids,plannedStart:start,plannedEnd:end,configDigest:configRow.config_digest}});
      return result.ok ? {...result,impact:{movedScheduleItemIds:[command.scheduleItemId],minutes,otherSessionsChanged:0,notifications:'none'}} : result;
    },
    proposeReschedule({ principal, command }) {
      if (!scoped(principal, [command?.resourceId])) return denied('FORBIDDEN');
      if (typeof application.previewReschedule !== 'function') return denied('PREVIEW_UNAVAILABLE');
      const result = application.previewReschedule({ principal, command });
      return result.ok ? { ...result, commandDigest: agentCommandDigest('reschedule', result.command), requiresOwnerConfirmation: true } : result;
    },
    readState({ principal, command }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!exact(command, ['resourceScope'])) return denied('INVALID_REQUEST');
      if (!scoped(principal, command.resourceScope)) return denied('FORBIDDEN');
      return readTransaction(db, () => {
        const row = activeConfig(db), config = validConfig(row);
        if (row && !config) return denied('SCHEDULING_CONFIG_INVALID');
        const resources = db.prepare('SELECT resource_id AS resourceId,v1_display_place AS displayName,status FROM scheduling_resources ORDER BY resource_id').all()
          .filter(r => command.resourceScope.includes(r.resourceId));
        const sessions = db.prepare(`SELECT id AS scheduleItemId,resource_id AS resourceId,planned_start AS plannedStart,planned_end AS plannedEnd,
          buffer_after_minutes AS bufferAfterMinutes,schedule_status AS status,lock_status AS lockStatus
          FROM schedule_items ORDER BY planned_start,id`).all().filter(r => command.resourceScope.includes(r.resourceId));
        const state = { ok: true, revisions: revisions(db), resources, sessions,
          ...readAgentBusinessFactsV3(db, command.resourceScope),
          activeConfig: row ? { configVersion: row.config_version, configDigest: row.config_digest, businessTimeZone: config.businessTimeZone } : null,
          writeAdmission: writeAdmissionControl.isDisabled() ? 'disabled' : 'enabled' };
        // Schema11 callers keep their original response. The Schema12 addition
        // is read-only, in this same authorized transaction and exact request scope.
        if (state.businessSchemaVersion === 12) {
          try {
            state.dailyBriefing = readAgentDailyBriefingV1({ db, state, resourceScope: command.resourceScope,
              configRow: row, config, observedAt: clock().toISOString() });
          } catch {
            state.dailyBriefing = { ok: false, code: 'DAILY_BRIEFING_UNAVAILABLE' };
          }
        }
        return state;
      });
    },
    previewCalendar({ principal, command }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!exact(command, ['resourceId', 'startDate', 'endDate']) || !isoDate(command.startDate) || !isoDate(command.endDate)) return denied('INVALID_REQUEST');
      if (!scoped(principal, [command.resourceId])) return denied('FORBIDDEN');
      const first = Date.parse(command.startDate), last = Date.parse(command.endDate);
      if (last < first || (last - first) / 86400000 + 1 > 366) return denied('SCHEDULING_PLANNING_RANGE_UNSUPPORTED');
      return readTransaction(db, () => {
        const row = activeConfig(db), config = validConfig(row);
        if (!row) return denied('SCHEDULING_CONFIG_NOT_ACTIVE');
        if (!config) return denied('SCHEDULING_CONFIG_INVALID');
        const days = [];
        for (let day = first; day <= last; day += 86400000) {
          const date = new Date(day).toISOString().slice(0, 10);
          const result = compileDay(row,config,command.resourceId,date);
          if (!result.ok) return result;
          days.push({date,source:result.source,windows:result.windows,resultDigest:result.resultDigest});
        }
        return {ok:true,resourceId:command.resourceId,businessTimeZone:config.businessTimeZone,configVersion:row.config_version,configDigest:row.config_digest,days};
      });
    },
    readCalendarRange({ principal, command }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!['day','week','range'].includes(command?.mode) || !exact(command,
        ['resourceId','timeZone','mode',...(command.mode==='range'?['startDate','endDate']:['date'])]))
        return denied('INVALID_REQUEST');
      if (!scoped(principal,[command.resourceId])) return denied('FORBIDDEN');
      const readAt=clock().getTime();
      const range=calendarRangeDates(command,readAt);
      if (!range.ok) return range;
      return readTransaction(db,()=>{
        const row=activeConfig(db), config=validConfig(row);
        if (!config) return denied('SCHEDULING_CONFIG_INVALID');
        if (config.businessTimeZone!=='Asia/Shanghai') return denied('UNSUPPORTED_TIME_ZONE');
        if (!db.prepare("SELECT 1 FROM scheduling_resources WHERE resource_id=? AND status='active'").get(command.resourceId))
          return denied('RESOURCE_INACTIVE_OR_UNKNOWN');
        const result=projectCalendarRange({db,resourceId:command.resourceId,range,
          compile:date=>compileDay(row,config,command.resourceId,date)});
        if (!result.ok) return result;
        return {ok:true,resourceId:command.resourceId,businessTimeZone:config.businessTimeZone,mode:command.mode,
          startDate:range.startDate,endDate:range.endDate,observedAt:new Date(readAt).toISOString(),
          snapshotOnly:true,revisions:revisions(db),configVersion:row.config_version,days:result.days};
      });
    },
    previewRequestedWindow({ principal, command, capAtBlockEnd = false }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!exact(command, ['resourceId','date','timeZone','windowStart','windowEnd','durationMinutes','mode']) ||
        !['exact','find'].includes(command.mode) || !Number.isSafeInteger(command.durationMinutes) ||
        command.durationMinutes < 5 || command.durationMinutes > 480) return denied('INVALID_REQUEST');
      if (!scoped(principal, [command.resourceId])) return denied('FORBIDDEN');
      const fixedDay = 86400000, minute = 60000;
      const hm = value=>typeof value==='string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value);
      if (!hm(command.windowStart) || !hm(command.windowEnd) || command.windowStart>=command.windowEnd)
        return denied('INVALID_TIME_WINDOW');
      const relative = ['今天','明天','后天'].indexOf(command.date);
      if (relative===-1 && !isoDate(command.date)) return denied('UNSUPPORTED_DATE');
      return readTransaction(db, () => {
        const row=activeConfig(db), config=validConfig(row);
        if(!config)return denied('SCHEDULING_CONFIG_INVALID');
        // Do not silently translate a user-supplied external zone or a
        // studio timezone whose locale/offset semantics are not supported.
        if(config.businessTimeZone!=='Asia/Shanghai'||!['Asia/Shanghai','北京时间','+08:00'].includes(command.timeZone))
          return denied('UNSUPPORTED_TIME_ZONE');
        const now=clock().getTime();
        const today=new Date(now+8*60*minute).toISOString().slice(0,10);
        const date=relative===-1?command.date:new Date(Date.parse(today)+relative*fixedDay).toISOString().slice(0,10);
        if(date<today||Date.parse(date)>Date.parse(today)+31*fixedDay)return denied('STUDIO_DATE_RANGE');
        const begin=Date.parse(date+'T'+command.windowStart+':00+08:00');
        const end=Date.parse(date+'T'+command.windowEnd+':00+08:00');
        const duration=command.durationMinutes*minute;
        if(command.mode==='exact'&&end-begin!==duration || command.mode==='find'&&end-begin<duration)
          return denied('WINDOW_DURATION_MISMATCH');
        if(!db.prepare("SELECT 1 FROM scheduling_resources WHERE resource_id=? AND status='active'").get(command.resourceId))
          return denied('RESOURCE_INACTIVE_OR_UNKNOWN');
        const calendar=compileDay(row,config,command.resourceId,date);
        if(!calendar.ok)return calendar;
        if(!config.bufferRules.length)return denied('BUFFER_RULE_MISSING');
        // No order category was asked for. Use the same conservative maximum
        // as JSO's public read-only availability, not a guessed order rule.
        const buffer=Math.max(...config.bufferRules.map(rule=>rule.bufferAfterMinutes))*minute;
        const busy=[];
        for(const item of db.prepare(`SELECT resource_resolution_status resolution, planned_start start, planned_end end,
            buffer_after_minutes buffer FROM schedule_items
            WHERE schedule_status<>'cancelled' AND (resource_id=? OR resource_resolution_status='unresolved')`).all(command.resourceId)){
          const from=Date.parse(item.start), to=Date.parse(item.end);
          if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return denied('STUDIO_AVAILABILITY_UNKNOWN');
          const valid=Number.isSafeInteger(item.buffer)&&item.buffer>=0&&item.buffer<=1440;
          const until=to+(valid?item.buffer*minute:fixedDay);
          if(until<=begin||from>=end+buffer)continue;
          if(item.resolution!=='resolved'||!valid)return denied('STUDIO_AVAILABILITY_UNKNOWN');
          busy.push({start:from,end:until});
        }
        busy.sort((a,b)=>a.start-b.start||a.end-b.end);
        const snapshot={ok:true,resourceId:command.resourceId,date,businessTimeZone:config.businessTimeZone,
          requested:{mode:command.mode,windowStart:command.windowStart,windowEnd:command.windowEnd,durationMinutes:command.durationMinutes},
          revisions:revisions(db),configVersion:row.config_version,estimated:true,bufferPolicy:'configured-conservative'};
        const candidateStart=command.mode==='exact'?begin:Math.max(begin,Math.ceil(now/(5*minute))*5*minute);
        for(const window of calendar.windows){
          if(candidateStart<now) break;
          const slot=firstSlot(window,busy,duration,buffer,candidateStart,Date.parse(window.end),capAtBlockEnd);
          // The query bounds the shoot, not the hidden studio buffer. Buffer
          // still has to fit the actual work block and avoid occupied time.
          if(slot===null || slot+duration>end || command.mode==='exact'&&slot!==begin)continue;
          const finish=slot+duration;
          const reservedUntil=capAtBlockEnd?Math.min(finish+buffer,Date.parse(window.end)):finish+buffer;
          return {...snapshot,feasible:true,slot:{start:new Date(slot).toISOString(), end:new Date(finish).toISOString(),
            reservedUntil:new Date(reservedUntil).toISOString(),bufferMinutes:(reservedUntil-finish)/minute}};
        }
        return {...snapshot,feasible:false,slot:null};
      });
    },
    previewRescheduleSuggestion({principal,command}) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      const keys=['operationId','resourceId','scheduleItemId'];
      const shifting=Object.hasOwn(command??{},'shiftMinutes');
      if(!exact(command,[...keys,...(shifting?['shiftMinutes']:['date','windowStart','windowEnd','timeZone'])]))
        return denied('INVALID_REQUEST');
      if(!scoped(principal,[command.resourceId]))return denied('FORBIDDEN');
      const rev=revisions(db),active=activeConfig(db),cfg=validConfig(active);
      if(!rev||!cfg)return denied('SCHEDULING_CONFIG_INVALID');
      const {operationId,scheduleItemId,resourceId}=command;
      const base={operationId,scheduleItemId,resourceId,
        expectedScheduleRevision:rev.scheduleRevision,expectedProjectionRevision:rev.projectionRevision};
      let result;
      if(shifting)result=this.previewShift({principal,command:{...base,minutes:command.shiftMinutes}});
      else{
        const hhmm=value=>typeof value==='string'&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value);
        if(cfg.businessTimeZone!=='Asia/Shanghai'||!['Asia/Shanghai','北京时间','+08:00'].includes(command.timeZone))
          return denied('UNSUPPORTED_TIME_ZONE');
        if(!isoDate(command.date)||!hhmm(command.windowStart)||!hhmm(command.windowEnd)||command.windowStart>=command.windowEnd)
          return denied('INVALID_TIME_WINDOW');
        const start=new Date(command.date+'T'+command.windowStart+':00+08:00');
        const end=new Date(command.date+'T'+command.windowEnd+':00+08:00');
        const original=db.prepare('SELECT planned_start,planned_end FROM schedule_items WHERE id=? AND resource_id=?').get(scheduleItemId,resourceId);
        if(!original)return denied('SCHEDULE_ITEM_NOT_FOUND');
        if(end.getTime()-start.getTime()!==Date.parse(original.planned_end)-Date.parse(original.planned_start))
          return denied('RESCHEDULE_DURATION_MISMATCH');
        result=this.proposeReschedule({principal,command:{...base,plannedStart:start.toISOString(),plannedEnd:end.toISOString(),configDigest:active.config_digest}});
      }
      if(!result.ok)return result;
      if(![result.before,result.after].every(value=>Number.isSafeInteger(value?.bufferAfterMinutes)&&value.bufferAfterMinutes>=0))
        return denied('RESCHEDULE_BUFFER_UNKNOWN');
      const shape=value=>({start:value.plannedStart,end:value.plannedEnd,bufferMinutes:value.bufferAfterMinutes,
        reservedUntil:new Date(Date.parse(value.plannedEnd)+value.bufferAfterMinutes*60000).toISOString()});
      return {ok:true,proposed:true,applied:false,scheduleItemId,resourceId,businessTimeZone:cfg.businessTimeZone,
        before:shape(result.before),after:shape(result.after),revisions:rev,configVersion:active.config_version};
    },
    readShootingProgress({principal,command}) {
      if(!businessSchemaReady(db)||!exact(command,['requestId'])||typeof command.requestId!=='string')return denied('INVALID_REQUEST');
      const scope=principal?.resourceIds;
      if(!scoped(principal,scope))return denied('FORBIDDEN');
      const query=()=>{
        const {orders,progress}=readAgentBusinessFactsV3(db,scope,command.requestId);
        const row=orders?.[0];
        if(!row)return denied('ORDER_NOT_FOUND_OR_FORBIDDEN');
        const sessions=progress.map(s=>{
          const session=db.prepare(`SELECT id,resource_id AS resourceId,schedule_status AS status,planned_start AS start,
            planned_end AS end,buffer_after_minutes AS bufferMinutes FROM schedule_items WHERE id=?`).get(s.scheduleItemId);
          const own=s.runs.filter(r=>{
            const run=db.prepare('SELECT scope,task_id FROM production_runs WHERE id=?').get(r.id);
            return run?.scope==='block'||run?.task_id===row.id;
          });
          return {...session,runs:own};
        });
        const active=sessions.some(s=>s.status!=='cancelled'&&s.runs.some(r=>['shooting','blocked'].includes(r.status)));
        return {ok:true,requestId:row.id,shooting:{lifecycle:row.lifecycle,
          state:row.lifecycle==='fulfilled'?'shooting_completed':row.lifecycle!=='open'?'order_closed':
            active?'shooting_in_progress':sessions.some(s=>s.status!=='cancelled')?'scheduled':'unscheduled',sessions}};
      };
      return db.isTransaction?query():readTransaction(db,query);
    },
    generateProposal({ principal, command }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!scoped(principal, command?.resourceScope)) return denied('FORBIDDEN');
      return proposalStore.preview(command, principal.subjectId);
    },
    adoptProposal({ principal, command, executionGuard = () => true }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!scoped(principal, command?.generationCommand?.resourceScope, 'modifySchedule')) return denied('FORBIDDEN');
      if (writeAdmissionControl.isDisabled()) return denied('WRITE_ADMISSION_DISABLED');
      const result = proposalStore.adoptPreview(command, principal, { executionGuard: () => !writeAdmissionControl.isDisabled() && executionGuard() === true && !writeAdmissionControl.isDisabled() });
      return result.ok ? {ok:true,receipt:decisionSummary(result.receipt),exactReplay:result.exactReplay} : result;
    },
    reschedule({ principal, command, executionGuard = () => true }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!scoped(principal, [command?.resourceId], 'modifySchedule')) return denied('FORBIDDEN');
      if (writeAdmissionControl.isDisabled()) return denied('WRITE_ADMISSION_DISABLED');
      const result = application.reschedule({principal,command,executionGuard: () => !writeAdmissionControl.isDisabled() && executionGuard() === true && !writeAdmissionControl.isDisabled()});
      return result.ok ? {ok:true,receipt:rescheduleSummary(result.receipt),exactReplay:result.exactReplay} : result;
    },
    readReceipt({ principal, command }) {
      if (!businessSchemaReady(db)) return denied('BUSINESS_SCHEMA11_REQUIRED');
      if (!exact(command, ['operationId']) || typeof command.operationId !== 'string' || !command.operationId.length || command.operationId.length > 160) return denied('INVALID_REQUEST');
      if (!validateTrustedPrincipal(principal).ok) return denied('FORBIDDEN');
      return readTransaction(db, () => {
        const invalid = () => denied('AGENT_RECEIPT_INTEGRITY_FAILED');
        const checkedProposal = proposalId => {
          try { const found = proposalStore.read(proposalId); return found.ok ? found : null; }
          catch { return null; }
        };
        const moved = db.prepare('SELECT resource_id,receipt_json,receipt_digest FROM schedule_reschedule_operations WHERE operation_id=?').get(command.operationId);
        if (moved) {
          const receipt = checkedReceipt(moved);
          if (!receipt || receipt.operationId !== command.operationId
            || receipt.before?.resourceId !== moved.resource_id || receipt.after?.resourceId !== moved.resource_id) return invalid();
          return scoped(principal,[moved.resource_id]) ? {ok:true,kind:'reschedule',receipt:rescheduleSummary(receipt),receiptDigest:moved.receipt_digest} : denied('FORBIDDEN');
        }
        const decision = db.prepare('SELECT proposal_id,receipt_json,receipt_digest FROM scheduling_proposal_decisions WHERE decision_id=?').get(command.operationId);
        if (decision) {
          const found = checkedProposal(decision.proposal_id), receipt = checkedReceipt(decision);
          if (!found || !receipt || receipt.proposalId !== found.proposal.proposalId || receipt.decisionId !== command.operationId) return invalid();
          if (!scoped(principal,found.proposal.resourceScope)) return denied('FORBIDDEN');
          try { return {ok:true,kind:'proposalDecision',receipt:decisionSummary(receipt),resourceScope:[...found.proposal.resourceScope],receiptDigest:decision.receipt_digest}; }
          catch { return invalid(); }
        }
        const generated = db.prepare('SELECT proposal_id FROM scheduling_proposals WHERE generation_operation_id=?').get(command.operationId);
        if (generated) {
          const found = checkedProposal(generated.proposal_id);
          if (!found || found.proposal.generationOperationId !== command.operationId) return invalid();
          const proposal = found.proposal;
          return scoped(principal,proposal.resourceScope) ? {ok:true,kind:'proposalGeneration',receipt:{operationId:command.operationId,proposalId:proposal.proposalId,status:found.lifecycle.status,inputDigest:proposal.inputDigest,resultDigest:proposal.resultDigest,configDigest:proposal.configDigest,baseScheduleRevision:proposal.baseScheduleRevision}} : denied('FORBIDDEN');
        }
        return denied('OPERATION_NOT_FOUND');
      });
    },
  });
}
