// Read-only projection. These intervals describe a snapshot, not a reservable
// slot: use the formal exact/find preview to assess a shoot and its own buffer.
const day = 86_400_000, minute = 60_000, offset = 8 * 60 * minute;
const iso = ms => new Date(ms).toISOString();
const localDate = ms => iso(ms + offset).slice(0, 10);
const localDay = date => Date.parse(date + 'T00:00:00+08:00');
const dateIsValid = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(date) &&
  Number.isFinite(localDay(date)) && localDate(localDay(date)) === date;
const denied = code => ({ ok: false, code });

export function calendarRangeDates(command, now) {
  if (!['Asia/Shanghai','北京时间','+08:00'].includes(command.timeZone)) return denied('UNSUPPORTED_TIME_ZONE');
  const today = localDay(localDate(now));
  const dayOffset = ['今天','明天','后天'].indexOf(command.date);
  const weekOffset = ['本周','下周'].indexOf(command.date);
  let first, last;
  if (command.mode === 'day') {
    if (dayOffset < 0 && !dateIsValid(command.date)) return denied('UNSUPPORTED_DATE');
    first = last = dayOffset >= 0 ? today + dayOffset * day : localDay(command.date);
  } else if (command.mode === 'week') {
    if (weekOffset < 0 && dayOffset < 0 && !dateIsValid(command.date)) return denied('UNSUPPORTED_DATE');
    const anchor = weekOffset >= 0 ? today + weekOffset * 7 * day :
      dayOffset >= 0 ? today + dayOffset * day : localDay(command.date);
    const weekday = new Date(anchor + offset).getUTCDay();
    first = anchor - ((weekday + 6) % 7) * day;
    last = first + 6 * day;
  } else {
    if (!dateIsValid(command.startDate) || !dateIsValid(command.endDate)) return denied('UNSUPPORTED_DATE');
    first = localDay(command.startDate);
    last = localDay(command.endDate);
  }
  if (last < first || last - first > 6 * day || first < today - 31 * day || last > today + 31 * day)
    return denied('STUDIO_DATE_RANGE');
  return {ok:true,first,last,startDate:localDate(first),endDate:localDate(last)};
}

export function projectCalendarRange({db, resourceId, range, compile}) {
  const {first,last}=range, upper=last+day;
  const occupied=[];
  // Use the same noncancelled and unresolved population as exact/find. No
  // request, upload, customer, product or delivery fields enter this response.
  const rows=db.prepare(`SELECT resource_resolution_status resolution,planned_start start,planned_end end,
    buffer_after_minutes buffer,schedule_status status FROM schedule_items WHERE schedule_status<>'cancelled'
    AND (resource_id=? OR resource_resolution_status='unresolved')`).all(resourceId);
  for (const row of rows) {
    const from=Date.parse(row.start), end=Date.parse(row.end);
    if (!Number.isFinite(from)||!Number.isFinite(end)||end<=from) return denied('STUDIO_AVAILABILITY_UNKNOWN');
    const valid=Number.isSafeInteger(row.buffer)&&row.buffer>=0&&row.buffer<=1440;
    const until=end+(valid?row.buffer*minute:day);
    if (until<=first||from>=upper) continue;
    if (row.resolution!=='resolved'||!valid) return denied('STUDIO_AVAILABILITY_UNKNOWN');
    if(row.status==='draft') occupied.push([from,until,'held']);
    else {
      occupied.push([from,end,'booked']);
      if (until>end) occupied.push([end,until,'buffer']);
    }
  }
  const days=[];
  for (let start=first;start<=last;start+=day) {
    const date=localDate(start), end=start+day;
    const compiled=compile(date);
    if (!compiled.ok) return compiled;
    const windows=compiled.windows.map(w=>[Math.max(start,Date.parse(w.start)),Math.min(end,Date.parse(w.end))]);
    if (windows.some(([a,b])=>!Number.isFinite(a)||!Number.isFinite(b)||a>=b)) return denied('STUDIO_AVAILABILITY_UNKNOWN');
    const events=new Map([[start,{}],[end,{}]]);
    const add=(at,kind,delta)=>{
      const entry=events.get(at)??{};
      entry[kind]=(entry[kind]??0)+delta;
      events.set(at,entry);
    };
    const clip=(from,to,kind)=>{
      const a=Math.max(start,from), b=Math.min(end,to);
      if (a<b) { add(a,kind,1);add(b,kind,-1); }
    };
    for (const [a,b] of windows) clip(a,b,'work');
    for (const [a,b,kind] of occupied) clip(a,b,kind);
    const workStart=windows.length?Math.min(...windows.map(([a])=>a)):end;
    const workEnd=windows.length?Math.max(...windows.map(([,b])=>b)):start;
    const marks=[...events.keys()].sort((a,b)=>a-b);
    const active={work:0,booked:0,buffer:0,held:0};
    const segments=[];
    for (let i=0;i<marks.length-1;i++) {
      const a=marks[i], b=marks[i+1];
      for(const [kind,delta] of Object.entries(events.get(a))) active[kind]+=delta;
      const kind=active.booked?'booked':active.buffer?'buffer':active.held?'held':active.work?'free':
        a>=workStart&&b<=workEnd?'break':'off_hours';
      const previous=segments.at(-1);
      if(previous?.kind===kind) previous.end=iso(b);
      else segments.push({kind,start:iso(a),end:iso(b)});
    }
    days.push({date,segments});
  }
  return {ok:true,days};
}
