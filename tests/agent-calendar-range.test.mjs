import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support/agent-order-intake-fixture.mjs';
import { scheduleOrders } from './support/first-launch-v3-fixture.mjs';
import { digestCanonicalJsonSchedulingV1 as digest } from '../src/scheduling-contract-v1.mjs';
import { projectCalendarRange } from '../src/agent-calendar-range-v1.mjs';

const calendarNow='2026-10-11T17:00:00Z'; // Monday 01:00 Beijing; server's UTC day is still Sunday.
const current=(f,extra={})=>({resourceId:f.resourceId,mode:'day',date:'今天',timeZone:'Asia/Shanghai',...extra});
const read=(f,command,options={})=>f.call(options.body,{path:f.endpoint+'/preview_calendar?query='+encodeURIComponent(JSON.stringify(command)),
  headers:options.headers,claim:{purpose:'jso-calendar-preview-v1',operationId:'calendar-range',intentDigest:digest(command),...options.claim}});
const dayView=result=>result.body.days?.[0]?.segments.map(({kind,start,end})=>[kind,start,end]);
const utc=(hhmm,date='2026-10-12')=>new Date(Date.parse(date+'T'+hhmm+':00+08:00')).toISOString();
const tables=['operations','requests_v2','schedule_items','revision_counters','production_runs','notification_outbox','uploads'];
const snapshot=f=>tables.map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());

test('signed calendar reports complete day, inclusive range and a Monday-to-Sunday week with no business writes',async t=>{
  const f=await fixture(t,undefined,{calendarNow});
  await f.provision({capabilities:['calendar']});
  const planned=await scheduleOrders(f,2);
  const before=snapshot(f), calls=f.calls();
  const r=await read(f,current(f));
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.observedAt,'2026-10-11T17:00:00.000Z');
  assert.equal(r.body.snapshotOnly,true);
  assert.deepEqual(dayView(r),[
    ['off_hours',utc('00:00'),utc('09:00')],['booked',utc('09:00'),utc('09:30')],['buffer',utc('09:30'),utc('09:50')],
    ['booked',utc('09:50'),utc('10:20')],['buffer',utc('10:20'),utc('10:40')],['free',utc('10:40'),utc('12:00')],
    ['break',utc('12:00'),utc('13:30')],['free',utc('13:30'),utc('18:00')],['off_hours',utc('18:00'),utc('00:00','2026-10-13')]
  ]);
  assert.deepEqual(Object.keys(r.body.days[0]).sort(),['date','segments']);
  assert.ok(r.body.days[0].segments.every(row=>Object.keys(row).sort().join(',')==='end,kind,start'));
  assert.ok(!planned.some(row=>JSON.stringify(r.body).includes(row.id)));
  assert.ok(!JSON.stringify(r.body).includes('Synthetic requester'));
  const w=await read(f,current(f,{mode:'week',date:'本周',timeZone:'北京时间'}));
  assert.deepEqual(w.body.days?.map(d=>d.date),['2026-10-12','2026-10-13','2026-10-14','2026-10-15','2026-10-16','2026-10-17','2026-10-18']);
  assert.equal(w.body.startDate,'2026-10-12');
  assert.equal(w.body.endDate,'2026-10-18');
  assert.deepEqual(w.body.days.at(-1).segments.map(x=>x.kind),['off_hours']);
  const anchor=await read(f,current(f,{mode:'week',date:'2026-10-18'}));
  assert.deepEqual(anchor,w);
  assert.equal((await read(f,current(f,{mode:'week',date:'下周'}))).body.startDate,'2026-10-19');
  const range=await read(f,{resourceId:f.resourceId,mode:'range',startDate:'2026-10-17',endDate:'2026-10-19',timeZone:'+08:00'});
  assert.deepEqual(range.body.days?.map(d=>d.date),['2026-10-17','2026-10-18','2026-10-19']);
  assert.deepEqual(snapshot(f),before);
  assert.deepEqual(f.calls(),{posts:calls.posts,gets:calls.gets+5});
});

test('range cannot broaden calendar authority, modify the signed query or guess date/timezone',async t=>{
  const f=await fixture(t,undefined,{calendarNow});
  await f.provision({capabilities:['create']});
  assert.equal((await read(f,current(f))).status,403);
  await f.provision({capabilities:['calendar']});
  const before=snapshot(f);
  assert.equal((await read(f,current(f),{claim:{ownerId:'some-other-owner'}})).status,403);
  assert.equal((await read(f,current(f,{resourceId:'OTHER-RESOURCE'}))).status,403);
  assert.equal((await read(f,current(f),{headers:{'x-forwarded-for':'127.0.0.1'}})).status,403);
  assert.equal((await read(f,current(f),{claim:{intentDigest:digest(current(f,{date:'明天'}))}})).body.code,'INTENT_CHANGED');
  assert.equal((await read(f,current(f),{body:{resourceId:f.resourceId}})).status,403);
  assert.equal((await read(f,current(f,{timeZone:'America/Vancouver'}))).body.code,'UNSUPPORTED_TIME_ZONE');
  assert.equal((await read(f,current(f,{date:'2026-02-30'}))).body.code,'UNSUPPORTED_DATE');
  assert.equal((await read(f,current(f,{date:'随便哪天'}))).body.code,'UNSUPPORTED_DATE');
  assert.equal((await read(f,current(f,{date:{toString:null}}))).body.code,'UNSUPPORTED_DATE');
  assert.equal((await read(f,current(f,{date:'2026-12-22'}))).body.code,'STUDIO_DATE_RANGE');
  const range={resourceId:f.resourceId,mode:'range',startDate:'2026-10-12',endDate:'2026-10-19',timeZone:'Asia/Shanghai'};
  assert.equal((await read(f,range)).body.code,'STUDIO_DATE_RANGE');
  assert.equal((await read(f,{...range,endDate:'2026-10-11'})).body.code,'STUDIO_DATE_RANGE');
  assert.equal((await read(f,current(f,{operationId:'not-a-write'}))).body.code,'INVALID_REQUEST');
  const prior={resourceId:f.resourceId,date:'今天',timeZone:'Asia/Shanghai',windowStart:'14:00',windowEnd:'15:30',durationMinutes:90,mode:'exact'};
  const exact=await read(f,prior,{claim:{operationId:'calendar-preview'}});
  assert.equal(exact.body.feasible,true);
  assert.equal((await read(f,{...prior,mode:'find'},{claim:{operationId:'calendar-preview'}})).body.feasible,true);
  assert.deepEqual(snapshot(f),before);
});

test('unchecked occupancy never becomes free; overlapping shooting and midnight crossings are partitioned',()=>{
  const first=Date.parse(utc('00:00')), last=first+86400000;
  const event=(start,end,buffer=20,resolution='resolved',status='confirmed')=>({start,end,buffer,resolution,status});
  const project=rows=>projectCalendarRange({db:{prepare(){return {all(){return rows;}};}},resourceId:'fixture',range:{first,last},compile:date=>({
    ok:true,windows:[{start:utc('09:00',date),end:utc('12:00',date)},{start:utc('13:30',date),end:utc('18:00',date)}]
  })});
  const a=[event(utc('23:00','2026-10-11'),utc('00:15')),event(utc('09:00'),utc('09:30')),event(utc('09:40'),utc('10:00'))];
  const result=project(a);
  assert.deepEqual(result.days[0].segments.slice(0,7).map(({kind,start,end})=>[kind,start,end]),[
    ['booked',utc('00:00'),utc('00:15')],['buffer',utc('00:15'),utc('00:35')],['off_hours',utc('00:35'),utc('09:00')],
    ['booked',utc('09:00'),utc('09:30')],['buffer',utc('09:30'),utc('09:40')],['booked',utc('09:40'),utc('10:00')],['buffer',utc('10:00'),utc('10:20')]
  ]);
  assert.equal(project([...a,event(utc('11:00'),utc('11:30'),20,'unresolved')]).code,'STUDIO_AVAILABILITY_UNKNOWN');
  assert.equal(project([...a,event(utc('11:00'),utc('11:30'),null)]).code,'STUDIO_AVAILABILITY_UNKNOWN');
  assert.equal(project([...a,event(utc('11:00'),utc('11:30'),20,'unresolved')]).days,undefined);
  assert.deepEqual(project([...a,event(utc('09:00','2026-10-10'),utc('10:00','2026-10-10'),20,'unresolved')]),result);
});

test('legacy draft is a temporary hold, cancelled sessions do not occupy the calendar',async t=>{
  const f=await fixture(t,undefined,{calendarNow});
  await f.provision({capabilities:['calendar']});
  const rows=await scheduleOrders(f,2);
  const update=f.db.prepare('UPDATE schedule_items SET schedule_status=? WHERE id=?');
  update.run('draft',rows[0].id);
  update.run('cancelled',rows[1].id);
  const before=snapshot(f);
  const r=await read(f,current(f));
  assert.equal(r.status,200);
  assert.deepEqual(dayView(r),[
    ['off_hours',utc('00:00'),utc('09:00')],['held',utc('09:00'),utc('09:50')],['free',utc('09:50'),utc('12:00')],
    ['break',utc('12:00'),utc('13:30')],['free',utc('13:30'),utc('18:00')],['off_hours',utc('18:00'),utc('00:00','2026-10-13')]
  ]);
  assert.deepEqual(snapshot(f),before);
});
