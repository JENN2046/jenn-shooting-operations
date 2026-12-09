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
export function readStudioAvailability(db,{date,band,duration},now) {
  if(!checkDate(date)||!Object.hasOwn(bands,band)||!Number.isSafeInteger(duration)||duration<5||duration>480)return fail('STUDIO_INPUT_INVALID');
  const startDay=Date.parse(date+'T00:00:00+08:00');
  if(startDay+day<=now||startDay>now+31*day)return fail('STUDIO_DATE_RANGE');
  const [begin,end]=bands[band].map(h=>startDay+h*60*minute);
  const earliest=Math.max(begin,Math.ceil(now/(5*minute))*5*minute);
  db.exec('BEGIN DEFERRED');
  try {
    const row=db.prepare(`SELECT v.config_json, v.config_digest, v.calendar_compiler_version
      FROM scheduling_active_config a JOIN scheduling_config_versions v ON a.config_version=v.config_version WHERE a.id=1`).get();
    if(!row)return fail('STUDIO_AVAILABILITY_UNKNOWN');
    const result=normalizeSchedulingConfig(JSON.parse(row.config_json));
    if(!result.ok||result.configDigest!==row.config_digest||result.config.businessTimeZone!=='Asia/Shanghai')return fail('STUDIO_AVAILABILITY_UNKNOWN');
    const config=result.config;
    const windows=compileSchedulingCalendarDate({configJson:config,resourceId:orderResource,date,
      calendarCompilerVersion:row.calendar_compiler_version,timeZoneDataVersion:process.versions.tz});
    if(!windows.ok||!config.bufferRules.length)return fail('STUDIO_AVAILABILITY_UNKNOWN');
    // No inferred order type from an anonymous question. Reserve enough time for any configured type.
    const buffer=Math.max(...config.bufferRules.map(rule=>rule.bufferAfterMinutes));
    const occupied=db.prepare(`SELECT resource_resolution_status AS resolution, planned_start AS startsAt,
        planned_end AS endsAt, buffer_after_minutes AS buffer
      FROM schedule_items WHERE schedule_status <> 'cancelled'
      AND (resource_id=? OR resource_resolution_status='unresolved')`).all(orderResource);
    const busy=[];
    for(const s of occupied){
      if(!instant(s.startsAt)||!instant(s.endsAt)||s.startsAt>=s.endsAt)return fail('STUDIO_AVAILABILITY_UNKNOWN');
      const from=Date.parse(s.startsAt), stop=Date.parse(s.endsAt);
      if(from>=end)continue;
      if(s.resolution!=='resolved'||!Number.isSafeInteger(s.buffer)||s.buffer<0){
        // Unknown buffer cannot be treated as open on a relevant day/window.
        if(stop>=startDay)return fail('STUDIO_AVAILABILITY_UNKNOWN');
        continue;
      }
      const to=stop+s.buffer*minute;
      if(to>earliest)busy.push({start:from,end:to});
    }
    busy.sort((a,b)=>a.start-b.start||a.end-b.end);
    const options=[];
    let cursor=earliest;
    for(const w of windows.windows){
      while(options.length<2){
        const start=firstSlot(w,busy,duration*minute,buffer*minute,cursor,end);
        if(start===null)break;
        const finish=start+duration*minute;
        options.push({start:new Date(start).toISOString(),end:new Date(finish).toISOString()});
        cursor=finish+buffer*minute;
      }
    }
    return {ok:true,options,bufferMinutes:buffer,estimated:true};
  } catch { return fail('STUDIO_AVAILABILITY_UNKNOWN'); }
  finally { db.exec('ROLLBACK'); }
}
