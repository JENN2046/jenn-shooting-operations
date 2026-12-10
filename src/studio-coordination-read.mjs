import { compileSchedulingCalendarDate, normalizeSchedulingConfig } from './scheduling-admin-contract-v2.mjs';
import { firstSlot } from './deterministic-scheduler-v1.mjs';

const minute=60_000;
const day=86_400_000;
const bands={any:[0,24],morning:[0,12],afternoon:[12,18],evening:[18,24]};
const checkDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().slice(0,10)===s;
const fail=code=>({ok:false,code});
const instant=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const orderResource='Jenn'; // same fixed public resource as the existing Board

/** A feasibility projection, not a booking. Only times and the conservative buffer leave this view. */
export function readStudioAvailability(db,{date,band,duration,startsAt},now) {
  if(!checkDate(date)||!Object.hasOwn(bands,band)||!Number.isSafeInteger(duration)||duration<5||duration>480)return fail('STUDIO_INPUT_INVALID');
  const startDay=Date.parse(date+'T00:00:00+08:00');
  if(startDay+day<=now||startDay>now+31*day)return fail('STUDIO_DATE_RANGE');
  if(startsAt!==undefined&&(!instant(startsAt)||!Number.isFinite(now)))return fail('STUDIO_INPUT_INVALID');
  const requestedStart=startsAt===undefined?null:Date.parse(startsAt);
  if(requestedStart!==null&&(requestedStart<startDay||requestedStart>=startDay+day))return fail('STUDIO_INPUT_INVALID');
  const durationMs=duration*minute;
  const requested=startsAt===undefined?null:{start:startsAt,end:new Date(requestedStart+durationMs).toISOString()};
  const unavailable=()=>({...fail('STUDIO_AVAILABILITY_UNKNOWN'),...(requested&&{
    requestedSlot:{...requested,bufferMinutes:null,reservedUntil:null,feasibility:'unknown'}
  })});
  const [begin,end]=bands[band].map(h=>startDay+h*60*minute);
  const earliest=Math.max(begin,Math.ceil(now/(5*minute))*5*minute);
  const eligible=requested!==null&&requestedStart>=Math.max(begin,now)&&requestedStart<end;
  // Alternatives use a five-minute current-time floor. An exact request can start sooner.
  const scanStart=eligible?Math.min(earliest,requestedStart):earliest;
  db.exec('BEGIN DEFERRED');
  try {
    const row=db.prepare(`SELECT v.config_json, v.config_digest, v.calendar_compiler_version
      FROM scheduling_active_config a JOIN scheduling_config_versions v ON a.config_version=v.config_version WHERE a.id=1`).get();
    if(!row)return unavailable();
    const result=normalizeSchedulingConfig(JSON.parse(row.config_json));
    if(!result.ok||result.configDigest!==row.config_digest||result.config.businessTimeZone!=='Asia/Shanghai')return unavailable();
    const config=result.config;
    const windows=compileSchedulingCalendarDate({configJson:config,resourceId:orderResource,date,
      calendarCompilerVersion:row.calendar_compiler_version,timeZoneDataVersion:process.versions.tz});
    if(!windows.ok||!config.bufferRules.length)return unavailable();
    // No inferred order type from an anonymous question. Reserve enough time for any configured type.
    const buffer=Math.max(...config.bufferRules.map(rule=>rule.bufferAfterMinutes));
    const bufferMs=buffer*minute;
    const occupied=db.prepare(`SELECT resource_resolution_status AS resolution, planned_start AS startsAt,
        planned_end AS endsAt, buffer_after_minutes AS buffer
      FROM schedule_items WHERE schedule_status <> 'cancelled'
      AND (resource_id=? OR resource_resolution_status='unresolved')`).all(orderResource);
    const busy=[];
    for(const s of occupied){
      if(!instant(s.startsAt)||!instant(s.endsAt)||s.startsAt>=s.endsAt)return unavailable();
      const from=Date.parse(s.startsAt), stop=Date.parse(s.endsAt);
      if(from>=end)continue;
      const validBuffer=Number.isSafeInteger(s.buffer)&&s.buffer>=0;
      if(s.resolution!=='resolved'||!validBuffer){
        // A prior day's unresolved occupancy can still overlap via its stored
        // buffer, or via the schedule_items bound of 1440 minutes if unknown.
        const possibleEnd=stop+(validBuffer?s.buffer*minute:day);
        if(stop>=startDay||(eligible&&possibleEnd>requestedStart&&from<requestedStart+durationMs+bufferMs))
          return unavailable();
        continue;
      }
      const to=stop+s.buffer*minute;
      if(to>scanStart)busy.push({start:from,end:to});
    }
    busy.sort((a,b)=>a.start-b.start||a.end-b.end);
    const options=[];
    let cursor=earliest;
    for(const w of windows.windows){
      while(options.length<2){
        const start=firstSlot(w,busy,durationMs,bufferMs,cursor,end);
        if(start===null)break;
        const finish=start+durationMs;
        options.push({start:new Date(start).toISOString(),end:new Date(finish).toISOString()});
        cursor=finish+bufferMs;
      }
    }
    const requestedSlot=requested&&{
      ...requested,bufferMinutes:buffer,reservedUntil:new Date(requestedStart+durationMs+bufferMs).toISOString(),
      feasibility:eligible&&windows.windows.some(w=>firstSlot(w,busy,durationMs,bufferMs,requestedStart,end)===requestedStart)
        ?'feasible':'infeasible'
    };
    return {ok:true,options,bufferMinutes:buffer,estimated:true,...(requestedSlot&&{requestedSlot})};
  } catch { return unavailable(); }
  finally { db.exec('ROLLBACK'); }
}
