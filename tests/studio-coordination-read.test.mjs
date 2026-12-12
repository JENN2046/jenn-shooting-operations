import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeWritableSchema} from '../src/sqlite-schema-v2.mjs';
import {readStudioAvailability} from '../src/studio-coordination-read.mjs';
import {seedStudioCalendar} from './support/studio-closed-fixture.mjs';
import { createHttpApp } from '../src/http-app.mjs';
import { createSchedulingV2Application } from '../src/server.mjs';
import { createTrustedPrincipal } from '../src/authorization-v2.mjs';
import { parseStudioQuestion } from '../public/studio-coordination.js';
import { publicFixture } from './support/public-board-fixture.mjs';

const date='2026-10-12';
test('short questions keep the selected day and collect only missing duration',()=>{
 const first=parseStudioQuestion('明天下午能插一组吗？','2026-10-11');
 assert.deepEqual(first,{date,band:'afternoon',duration:undefined});
 assert.deepEqual(parseStudioQuestion('四十五分钟','2026-10-11',first),{date,band:'afternoon',duration:45});
 assert.equal(parseStudioQuestion('半小时','2026-10-11',first).duration,30);
});

test('board date is only a fallback; explicit dates and supported durations win',()=>{
 const today='2026-10-12',defaults={date:'2026-10-16',duration:60};
 assert.deepEqual(parseStudioQuestion('45 分钟能拍吗？',today,defaults),{date:'2026-10-16',band:'any',duration:45});
 assert.equal(parseStudioQuestion('明天',today,defaults).date,'2026-10-13');
 assert.deepEqual(parseStudioQuestion('明晚一小时半',today,defaults),{date:'2026-10-13',band:'evening',duration:90});
 assert.equal(parseStudioQuestion('下星期五',today,defaults).date,'2026-10-23');
 for(const explicit of ['2026-10-14','2026/10/14','2026年10月14日','10月14号','周三']){
  assert.deepEqual(parseStudioQuestion(explicit+' 上午一个半小时能拍吗？',today,defaults),
    {date:'2026-10-14',band:'morning',duration:90},explicit);
 }
 for(const phrase of ['一个半小时','一小时半','1.5 小时','1小时30分钟','1个半小时','一个小时三十分钟']){
  assert.equal(parseStudioQuestion(phrase,today,defaults).duration,90,phrase);
 }
 for(const phrase of ['30–45 分钟','1.25 小时','一刻钟','半天','1小时15秒','一小时或一小时半','最多一个小时']){
  assert.equal(parseStudioQuestion(phrase,today,defaults).duration,null,phrase);
 }
 for(const phrase of ['2026-02-31','下周末','下周','月底','周四或周五','三天后','16号']){
  assert.equal(parseStudioQuestion(phrase,today,defaults).date,null,phrase);
 }
});

test('read-only Board Agent checks real buffers, scopes shift impact, and changes no schedule or receipt',async()=>{
 const fixture=await publicFixture(); const server=fixture.server.server;
 const store=fixture.server.store, db=store.db;
 let now=Date.parse(date+'T07:30:00+08:00');
 const trusted=createTrustedPrincipal({subjectId:'fixture-Jenn',role:'administrator',resourceIds:['Jenn']}).principal;
 const scheduling=createSchedulingV2Application({store,authenticate:req=>req.headers.authorization==='Bearer fixture-owner'?trusted:null,clock:()=>new Date(now)});
 function mount(enabled) {
   server.removeAllListeners('request');
   server.on('request',createHttpApp({store,scheduling,publicBoardEnabled:true,studioCoordinationEnabled:enabled,studioClock:()=>now}));
 }
 mount(false);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const query=(d=date,band='any',duration=20)=>fetch(origin+'/api/v3/studio-coordination/availability?'+new URLSearchParams({date:d,band,duration}));
 const impact=(id,minutes,authorized=false,extra={})=>fetch(origin+'/api/v3/studio-coordination/impact',{
   method:'POST',headers:{'content-type':'application/json',...(authorized&&{authorization:'Bearer fixture-owner'})},
   body:JSON.stringify({scheduleItemId:id,minutes,...extra})
 });
 const rows=()=>db.prepare("SELECT id,planned_start,planned_end,buffer_after_minutes FROM schedule_items WHERE resource_id='Jenn' AND schedule_status<>'cancelled' ORDER BY planned_start").all();
 const count=()=>db.prepare('SELECT COUNT(*) AS count FROM schedule_reschedule_operations').get().count;
 try{
   assert.equal((await query()).status,404);
   assert.equal((await (await fetch(origin+'/api/client-profile')).json()).studioCoordination,undefined);
   mount(true);
   assert.equal((await (await fetch(origin+'/api/client-profile')).json()).studioCoordination,true);
   const before=rows(), sideEffects=count();
   assert.ok(before.length>1);
   assert.equal((await impact(before[1].id,-10)).status,401);
   assert.equal((await impact(before[1].id,-10,true,{resourceId:'OTHER'})).status,400);
   const conflict=await impact(before[1].id,-10,true);
   assert.equal(conflict.status,409);
   assert.equal((await conflict.json()).code,'SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN');
   assert.equal((await query('2026-02-31')).status,400);
   const last=before.at(-1);
   const priorEnd=Date.parse(last.planned_end);
   const occupiedEnd=priorEnd+last.buffer_after_minutes*60_000;
   assert.ok(last.buffer_after_minutes>0);
   now=priorEnd+3*60_000;
   const result=await (await query()).json();
   assert.equal(result.ok,true,JSON.stringify(result));
   assert.ok(result.options.length);
   assert.ok(result.options.every(item=>Date.parse(item.start)>=occupiedEnd));
   assert.ok(result.options.length<=2);
   assert.deepEqual(Object.keys(result).sort(),['bufferMinutes','estimated','ok','options']);
   assert.doesNotMatch(JSON.stringify(result),/synthetic|customer|request|opaque/i);
   now=Date.parse(date+'T07:30:00+08:00');
   const shift=await impact(last.id,70,true);
   const detail=await shift.json();
   assert.equal(shift.status,200,JSON.stringify(detail));
   assert.equal(detail.estimated,true);
   assert.equal(detail.otherSessionsChanged,0);
   assert.deepEqual(rows(),before);
   assert.equal(count(),sideEffects);
 }finally{
   await new Promise(resolve=>server.close(resolve));
   fixture.close();
 }
});

test('exact requests reuse the active calendar, occupied intervals and buffers without writing', t=>{
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 initializeWritableSchema(db);
 seedStudioCalendar(db,date);
 const time=(clock,day=date)=>new Date(day+'T'+clock+':00+08:00').toISOString();
 const input={date,band:'any',duration:60};
 const now=Date.parse(time('07:30'));
 const requested=(clock,at=now)=>readStudioAvailability(db,{...input,startsAt:time(clock)},at);
 const project=(clock,at)=>requested(clock,at).requestedSlot;
 const before=readStudioAvailability(db,input,now);
 assert.deepEqual(before,{ok:true,options:[
   {start:time('09:00'),end:time('10:00')},{start:time('10:20'),end:time('11:20')}
 ],bufferMinutes:20,estimated:true});
 assert.deepEqual(requested('13:30'),{...before,requestedSlot:{
   start:time('13:30'),end:time('14:30'),bufferMinutes:20,reservedUntil:time('14:50'),feasibility:'feasible'
 }});
 assert.equal(project('16:40').feasibility,'feasible'); // Buffer ends at 18:00 exactly.
 assert.equal(project('16:41').feasibility,'infeasible');
 assert.equal(project('12:15').feasibility,'infeasible');
 assert.equal(project('13:30',Date.parse(time('13:31'))).feasibility,'infeasible');
 assert.equal(project('13:32',Date.parse(time('13:31'))).feasibility,'feasible');
 assert.deepEqual(readStudioAvailability(db,{...input,startsAt:time('13:30')},Date.parse(time('00:00','2026-10-13'))),
   {ok:false,code:'STUDIO_DATE_RANGE'});
 assert.deepEqual(readStudioAvailability(db,{...input,startsAt:time('13:30','2026-10-13')},now),
   {ok:false,code:'STUDIO_INPUT_INVALID'});

 const put=db.prepare(`INSERT INTO schedule_items
   (id,source_ordinal,resource_id,resource_resolution_status,planned_start,planned_end,buffer_after_minutes,
    buffer_source,schedule_status,schedule_status_provenance,lock_status_provenance,note,allocation_mode,source,imported_at)
   VALUES ('synthetic-occupancy',0,?,?,?,?,?,'synthetic','confirmed','domain_command','legacy_unknown','','single','human',?)`);
 const occupied=(start,end,buffer,resource='Jenn')=>{
   db.exec('DELETE FROM schedule_items');
   put.run(resource,resource===null?'unresolved':'resolved',start,end,buffer,time('07:00'));
 };
 occupied(time('14:00'),time('15:00'),0);
 assert.equal(project('13:30').feasibility,'infeasible');
 occupied(time('14:35'),time('15:00'),0);
 assert.equal(project('13:30').feasibility,'infeasible'); // Only the requested buffer overlaps.
 occupied(time('13:00'),time('13:20'),14);
 assert.equal(project('13:32',Date.parse(time('13:31'))).feasibility,'infeasible'); // Before the rounded next candidate.
 occupied(time('15:00'),time('15:30'),null);
 assert.deepEqual(project('13:30'),{start:time('13:30'),end:time('14:30'),bufferMinutes:null,reservedUntil:null,feasibility:'unknown'});
 occupied(time('21:00','2026-10-11'),time('23:00','2026-10-11'),960,null);
 assert.equal(project('13:30').feasibility,'unknown');
 assert.deepEqual(readStudioAvailability(db,input,now),before);
 occupied('invalid',time('15:30'),20);
 assert.equal(project('13:30').feasibility,'unknown');

 const snapshot=()=>['schedule_items','requests_v2','schedule_reschedule_operations'].map(table=>
   db.prepare('SELECT * FROM '+table).all());
 const facts=snapshot(),changes=db.prepare('SELECT total_changes() n').get().n;
 requested('13:30');
 assert.deepEqual(snapshot(),facts);
 assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
});
