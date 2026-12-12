import { compileSchedulingCalendarDate, normalizeSchedulingConfig } from './scheduling-admin-contract-v2.mjs';
import { firstSlot } from './deterministic-scheduler-v1.mjs';

const minute=60_000;
const day=86_400_000;
const bands={any:[0,24],morning:[0,12],afternoon:[12,18],evening:[18,24]};
const checkDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().slice(0,10)===s;
const fail=code=>({ok:false,code});
const instant=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const orderResource='Jenn'; // same fixed public resource as the existing Board

const roundNow=now=>Math.ceil(now/(5*minute))*5*minute;
const iso=ms=>new Date(ms).toISOString();
const dayInBeijing=instant=>iso(instant+8*60*minute).slice(0,10);
const validLookup=(band,duration)=>Object.hasOwn(bands,band)&&Number.isSafeInteger(duration)&&duration>=5&&duration<=480;
const unknown=()=>fail('STUDIO_AVAILABILITY_UNKNOWN');

function readCalendarSnapshot(db) {
  const row=db.prepare(`SELECT v.config_json, v.config_digest, v.calendar_compiler_version
      FROM scheduling_active_config a JOIN scheduling_config_versions v ON a.config_version=v.config_version WHERE a.id=1`).get();
  if(!row)return null;
  const result=normalizeSchedulingConfig(JSON.parse(row.config_json));
  if(!result.ok||result.configDigest!==row.config_digest||result.config.businessTimeZone!=='Asia/Shanghai'||!result.config.bufferRules.length)return null;
  const occupied=db.prepare(`SELECT resource_resolution_status AS resolution, planned_start AS startsAt,
        planned_end AS endsAt, buffer_after_minutes AS buffer
      FROM schedule_items WHERE schedule_status <> 'cancelled'
      AND (resource_id=? OR resource_resolution_status='unresolved')`).all(orderResource);
  if(occupied.some(s=>!instant(s.startsAt)||!instant(s.endsAt)||s.startsAt>=s.endsAt))return null;
  const buffer=Math.max(...result.config.bufferRules.map(rule=>rule.bufferAfterMinutes));
  return {config:result.config,version:row.calendar_compiler_version,occupied,buffer,bufferMs:buffer*minute};
}

function dayAvailability(snapshot,{date,band,now,requestedStart=null,durationMs,strictOverlap=false}) {
  const {config,version,occupied,bufferMs}=snapshot;
  const startDay=Date.parse(date+'T00:00:00+08:00');
  const [begin,end]=bands[band].map(h=>startDay+h*60*minute);
  const earliest=Math.max(begin,roundNow(now));
  const eligible=requestedStart!==null&&requestedStart>=Math.max(begin,now)&&requestedStart<end;
  // Alternatives use a five-minute current-time floor. An exact request can start sooner.
  const scanStart=eligible?Math.min(earliest,requestedStart):earliest;
  const compiled=compileSchedulingCalendarDate({configJson:config,resourceId:orderResource,date,
    calendarCompilerVersion:version,timeZoneDataVersion:process.versions.tz});
  if(!compiled.ok)return null;
  const windows=compiled.windows.filter(w=>Date.parse(w.end)>scanStart&&Date.parse(w.start)<end);
  const busy=[];
  for(const s of occupied){
    const from=Date.parse(s.startsAt), stop=Date.parse(s.endsAt);
    if(from>=end)continue;
    const validBuffer=Number.isSafeInteger(s.buffer)&&s.buffer>=0;
    if(s.resolution!=='resolved'||!validBuffer){
      // Unresolved occupancy may overlap via its stored buffer, or via the
      // schedule_items bound of 1440 minutes if the buffer is unknown.
      const possibleEnd=stop+(validBuffer?s.buffer*minute:day);
      if(strictOverlap?windows.some(w=>from<Math.min(end,Date.parse(w.end))&&possibleEnd>Math.max(scanStart,Date.parse(w.start)))
        :stop>=startDay||(eligible&&possibleEnd>requestedStart&&from<requestedStart+durationMs+bufferMs))return null;
      continue;
    }
    const to=stop+s.buffer*minute;
    if(to>scanStart)busy.push({start:from,end:to});
  }
  busy.sort((a,b)=>a.start-b.start||a.end-b.end);
  return {earliest,eligible,end,windows,busy};
}

const reserveUntil=(end,bufferMs,windowEnd=Infinity)=>Math.max(end,Math.min(end+bufferMs,windowEnd));

function slots({earliest,end,windows,busy},durationMs,bufferMs,capAtBlockEnd){
  const options=[];
  let cursor=earliest;
  for(const w of windows){
    while(options.length<2){
      const start=firstSlot(w,busy,durationMs,bufferMs,cursor,end,capAtBlockEnd);
      if(start===null)break;
      const finish=start+durationMs;
      cursor=reserveUntil(finish,bufferMs,capAtBlockEnd?Date.parse(w.end):Infinity);
      options.push({start:iso(start),end:iso(finish),...(capAtBlockEnd&&{bufferMinutes:(cursor-finish)/minute})});
    }
  }
  return options;
}

/** A feasibility projection, not a booking. Only times and the conservative buffer leave this view. */
export function readStudioAvailability(db,{date,band,duration,startsAt},now,{capAtBlockEnd=false,explainOvertime=false}={}) {
  if(!checkDate(date)||!validLookup(band,duration)||!Number.isFinite(now))return fail('STUDIO_INPUT_INVALID');
  const startDay=Date.parse(date+'T00:00:00+08:00');
  if(startDay+day<=now||startDay>now+31*day)return fail('STUDIO_DATE_RANGE');
  if(startsAt!==undefined&&!instant(startsAt))return fail('STUDIO_INPUT_INVALID');
  const requestedStart=startsAt===undefined?null:Date.parse(startsAt);
  if(requestedStart!==null&&(requestedStart<startDay||requestedStart>=startDay+day))return fail('STUDIO_INPUT_INVALID');
  const durationMs=duration*minute;
  const requested=startsAt===undefined?null:{start:startsAt,end:iso(requestedStart+durationMs)};
  const unavailable=()=>({...unknown(),...(requested&&{
    requestedSlot:{...requested,bufferMinutes:null,reservedUntil:null,feasibility:'unknown'}
  })});
  db.exec('BEGIN DEFERRED');
  try {
    const snapshot=readCalendarSnapshot(db);
    const plan=snapshot&&dayAvailability(snapshot,{date,band,now,requestedStart,durationMs});
    if(!plan)return unavailable();
    const {buffer,bufferMs}=snapshot, {eligible,windows,busy,end}=plan;
    const options=slots(plan,durationMs,bufferMs,capAtBlockEnd);
    let requestedSlot;
    if(requested){
      const fit=eligible&&windows.find(w=>firstSlot(w,busy,durationMs,bufferMs,requestedStart,end,capAtBlockEnd)===requestedStart);
      const finish=requestedStart+durationMs;
      const until=reserveUntil(finish,bufferMs,capAtBlockEnd&&fit?Date.parse(fit.end):Infinity);
      requestedSlot={...requested,bufferMinutes:(until-finish)/minute,reservedUntil:iso(until),
        feasibility:fit?'feasible':'infeasible'};
    }
    const overtime=explainOvertime&&requestedSlot?.feasibility==='infeasible'
      ? evaluateOvertime(snapshot,date,requestedStart,requestedStart+durationMs,now):null;
    return {ok:true,options,bufferMinutes:buffer,estimated:true,...(requestedSlot&&{requestedSlot}),
      ...(overtime&&overtime.kind!=='not_overtime'&&overtime.kind!=='no_work_block'&&{overtime})};
  } catch { return unavailable(); }
  finally { db.exec('ROLLBACK'); }
}

// The best contiguous piece for a day. Binary-search the same slot oracle used
// for continuous booking; each fit includes the entire configured buffer.
function longestSegment({earliest,end,windows,busy},duration,bufferMs,capAtBlockEnd){
  const find=n=>{
    let best=null;
    for(const w of windows){
      const at=firstSlot(w,busy,n*minute,bufferMs,earliest,end,capAtBlockEnd);
      if(at!==null&&(best===null||at<best.start))best={start:at,workBlockEnd:capAtBlockEnd?Date.parse(w.end):Infinity};
    }
    return best;
  };
  let low=5,high=duration,result=null;
  while(low<=high){
    const n=Math.floor((low+high)/2),start=find(n);
    if(start===null)high=n-1;
    else{result={...start,minutes:n};low=n+1;}
  }
  return result;
}

// One contiguous shooting block per day. Prefer fewer days, then earlier
// completion date; stable ties choose earlier starts. Honor an explicit first day.
function splitSegments(candidates,total,bufferMinutes,fixedFirst){
  const byCapacity=(a,b)=>b.minutes-a.minutes||a.start-b.start;
  const fixed=fixedFirst?candidates[0]:null, available=fixed?candidates.slice(1):candidates;
  const enough=list=>list.reduce((sum,entry)=>sum+entry.minutes,0)+(fixed?.minutes??0)>=total;
  const largest=[...available].sort(byCapacity);
  let count=1;
  while(count<=largest.length&&!enough(largest.slice(0,count)))count++;
  if(count>largest.length)return [];
  if(!fixed&&count<2)return []; // A one-day fit should have returned as continuous.
  let selected;
  for(let end=count;end<=available.length;end++){
    const best=available.slice(0,end).sort(byCapacity).slice(0,count);
    if(enough(best)){selected=(fixed?[fixed,...best]:best).sort((a,b)=>a.start-b.start);break;}
  }
  if(!selected||selected.length*5>total)return [];
  let remaining=total;
  const segments=selected.map(({start,minutes,workBlockEnd},i)=>{
    const shootingMinutes=Math.min(minutes,remaining-5*(selected.length-i-1));
    const end=start+shootingMinutes*minute;
    remaining-=shootingMinutes;
    const until=reserveUntil(end,bufferMinutes*minute,workBlockEnd);
    return {start:iso(start),end:iso(end),reservedUntil:iso(until),shootingMinutes,bufferMinutes:(until-end)/minute};
  });
  return remaining===0?segments:[];
}

/** Read-only, one snapshot for all days. With an explicit start day, the first
 * block must be on that date; permission to split does not change the start date. */
export function readStudioAvailabilityRange(db,{band,duration,allowSplit=false,from},now,{capAtBlockEnd=false}={}){
  if(!validLookup(band,duration)||typeof allowSplit!=='boolean'||!Number.isFinite(now)
    ||(from!==undefined&&(!allowSplit||!checkDate(from))))return fail('STUDIO_INPUT_INVALID');
  const begin=Date.parse((from??dayInBeijing(now))+'T00:00:00+08:00');
  const horizon=Date.parse(dayInBeijing(now)+'T00:00:00+08:00')+31*day;
  if(begin+day<=now||begin>horizon)return fail('STUDIO_DATE_RANGE');
  const scope={searchedFrom:dayInBeijing(begin),searchedThrough:dayInBeijing(horizon)};
  db.exec('BEGIN DEFERRED');
  try{
    const snapshot=readCalendarSnapshot(db);
    if(!snapshot)return unknown();
    const payload={ok:true,...scope,bufferMinutes:snapshot.buffer,estimated:true};
    const candidates=[];
    for(let d=begin;d<=horizon;d+=day){
      const date=dayInBeijing(d);
      const plan=dayAvailability(snapshot,{date,band,now,strictOverlap:true});
      if(!plan)return unknown();
      if(from===undefined||d===begin){
        const options=slots(plan,duration*minute,snapshot.bufferMs,capAtBlockEnd);
        if(options.length)return {...payload,kind:'continuous',date,options};
      }
      if(allowSplit){
        const candidate=longestSegment(plan,duration,snapshot.bufferMs,capAtBlockEnd);
        if(candidate)candidates.push(candidate);
        else if(from&&d===begin)return {...payload,kind:'unavailable'};
      }
    }
    if(allowSplit){
      const segments=splitSegments(candidates,duration,snapshot.buffer,from!==undefined);
      if(segments.length&&(!from||dayInBeijing(Date.parse(segments[0].start))===from))
        return {...payload,kind:'split',shootingMinutes:duration,segments};
    }
    return {...payload,kind:'unavailable'};
  }catch{return unknown();}
  finally{db.exec('ROLLBACK');}
}

// Evaluate the original time; this never authorizes or changes a work window.
function evaluateOvertime(snapshot,date,start,finish,now){
  const result={ok:true,date,start:iso(start),end:iso(finish)};
  const compiled=compileSchedulingCalendarDate({configJson:snapshot.config,resourceId:orderResource,date,
    calendarCompilerVersion:snapshot.version,timeZoneDataVersion:process.versions.tz});
  if(!compiled.ok)return null;
  const block=compiled.windows.at(-1);
  if(!block)return {...result,kind:'no_work_block'};
  const close=Date.parse(block.end);
  if(finish<=close)return {...result,kind:'not_overtime'};
  const localStart=Date.parse(date+'T00:00:00+08:00');
  const details={...result,normalEnd:iso(close),overtimeMinutes:(finish-Math.max(start,close))/minute};
  if(start<now)return {...details,kind:'start_passed'};
  if(finish>=localStart+day)return {...details,kind:'crosses_midnight'};
  if(start<Date.parse(block.start))return {...details,kind:'crosses_work_blocks'};
  const protectedUntil=Math.min(finish+snapshot.bufferMs,localStart+day);
  const intervals=[];
  for(const row of snapshot.occupied){
    const valid=Number.isSafeInteger(row.buffer)&&row.buffer>=0;
    const from=Date.parse(row.startsAt), until=Date.parse(row.endsAt)+(valid?row.buffer*minute:day);
    if(from>=protectedUntil||until<=start)continue;
    if(row.resolution!=='resolved'||!valid)return {...details,kind:'unknown'};
    intervals.push({from,until});
  }
  if(intervals.length){
    let blockedUntil=start;
    intervals.sort((a,b)=>a.from-b.from||a.until-b.until);
    for(const item of intervals){
      if(item.from>blockedUntil)break;
      blockedUntil=Math.max(blockedUntil,item.until);
    }
    return {...details,kind:'conflict',...(blockedUntil>start&&{startBlockedUntil:iso(blockedUntil)})};
  }
  return {...details,kind:'owner_approval_required'};
}

export function readStudioOvertimePrecheck(db,{date,startsAt,duration},now){
  if(!checkDate(date)||!instant(startsAt)||!validLookup('any',duration)||!Number.isFinite(now))
    return fail('STUDIO_INPUT_INVALID');
  const start=Date.parse(startsAt),finish=start+duration*minute;
  if(dayInBeijing(start)!==date)return fail('STUDIO_INPUT_INVALID');
  const localDay=Date.parse(date+'T00:00:00+08:00');
  if(localDay+day<=now||localDay>now+31*day)return fail('STUDIO_DATE_RANGE');
  db.exec('BEGIN DEFERRED');
  try{
    const snapshot=readCalendarSnapshot(db);
    if(!snapshot)return unknown();
    const result=evaluateOvertime(snapshot,date,start,finish,now);
    return result&&result.kind!=='unknown'?result:unknown();
  }catch{return unknown();}
  finally{db.exec('ROLLBACK');}
}
