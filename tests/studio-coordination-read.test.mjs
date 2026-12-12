import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeWritableSchema} from '../src/sqlite-schema-v2.mjs';
import {readStudioAvailability} from '../src/studio-coordination-read.mjs';
import {seedStudioCalendar} from './support/studio-closed-fixture.mjs';
import { createHttpApp } from '../src/http-app.mjs';
import { createSchedulingV2Application } from '../src/server.mjs';
import { createTrustedPrincipal } from '../src/authorization-v2.mjs';
import { acceptsStudioSplit, parseStudioQuestion, readStudioExactClock, pausesStudioSubject, startsNewStudioSubject, studioExactFollowup, studioNonLookupIntent, studioSubjectTurn } from '../public/studio-coordination.js';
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

test('separates dates, clock times and explicit durations',()=>{
 const today='2026-12-15',defaults={date:'2026-12-15',duration:60};
 for(const dateText of ['2026-12-18','12月18日','2026/12/18']){
  assert.deepEqual(parseStudioQuestion(dateText+' 60分钟',today,defaults),{date:'2026-12-18',band:'any',duration:60});
 }
 assert.equal(parseStudioQuestion('下个星期五拍60分钟',today,defaults).date,'2026-12-25');
 assert.equal(parseStudioQuestion('上个星期五拍60分钟',today,defaults).date,null);
 assert.deepEqual(parseStudioQuestion('明天下午3点30分能拍吗',today),{date:'2026-12-16',band:'afternoon',duration:undefined,exactTime:true});
 assert.deepEqual(parseStudioQuestion('明天15:30拍60分钟',today),{date:'2026-12-16',band:'any',duration:60,exactTime:true});
 assert.deepEqual(parseStudioQuestion('明天下午3点 45分钟',today,{duration:90}),{date:'2026-12-16',band:'afternoon',duration:45,exactTime:true});
});

test('a full new day and duration use working windows unless the visitor specifies a band',()=>{
 const today='2026-10-12',previous={date:'2026-10-14',band:'morning',duration:90};
 const ask=s=>parseStudioQuestion(s,today,previous);
 assert.deepEqual(ask('10月13日需要180分钟来拍这张单'),{date:'2026-10-13',band:'any',duration:180});
 assert.equal(ask('10月13日上午拍180分钟').band,'morning');
 assert.equal(ask('那明天呢').band,'morning');
 assert.equal(ask('那换成180分钟呢').band,'morning');
});
test('explicit subject changes cannot carry another order’s day, duration, band or clock',()=>{
 const today='2026-10-12', prior={date:'2026-10-13',band:'afternoon',duration:180,startsAt:'2026-10-13T06:00:00.000Z',allowSplit:true};
 assert.deepEqual(parseStudioQuestion('另外一款要90分钟',today,prior),{date:undefined,band:'any',duration:90});
 assert.deepEqual(parseStudioQuestion('那，另一张工单想拍',today,prior),{date:undefined,band:'any',duration:undefined});
 assert.deepEqual(parseStudioQuestion('换个款，黑色这款想拍45分钟',today,prior),{date:undefined,band:'any',duration:45});
 assert.deepEqual(parseStudioQuestion('换一款后天上午拍45分钟',today,prior),{date:'2026-10-14',band:'morning',duration:45});
 for(const words of ['另一个时间呢','另一天','换个时段','这款后天','那后天呢','这张单改90分钟','另外下午查半小时']){
  assert.equal(startsNewStudioSubject(words),false,words);
 }
});
test('new object and pause are separate from ordinary scheduling changes',()=>{
 for(const text of ['换成蓝款，10月15日下午四点开始，拍45分钟','改查黄色产品，拍半小时',
   '接下来切换到冬季帽项目','换个款，黑色这款想拍45分钟','蓝款呢','换成其他产品','再开一张工单','另一款要90分钟'])
   assert.equal(startsNewStudioSubject(text),true,text);
 for(const text of ['再查明天','换到后天','给这一款再查一天','另一个时间呢','哪天拍这个产品','换成下午','改查这款后天','换成下午再拍这款'])
   assert.equal(startsNewStudioSubject(text),false,text);
 for(const text of ['不是这张单，别帮我操作','先放一放','这张工单先停','不聊这张单了','前面那个产品先搁置','不是灰款'])
   assert.equal(pausesStudioSubject(text),true,text);
 for(const text of ['明天下午有空吗','明天下午两点四点，拍完先停','别跨天'])
   assert.equal(pausesStudioSubject(text),false,text);
});
test('only conditions from the explicit new subject clause survive a change of object',()=>{
 const prior={date:'2026-10-13',duration:180,band:'afternoon'};
 for(const text of ['想改成另外一款要90分钟','先不要继续，另外一个工单要90分钟',
   '明天下午那个先放一放，另一个工单要90分钟','明天下午给另外一款找90分钟']){
  assert.equal(studioSubjectTurn(text).newSubject,true,text);
  assert.equal(parseStudioQuestion(text,'2026-10-12',prior).duration,90,text);
 }
 for(const text of ['先不要继续，另外一个工单要90分钟','明天下午那个先放一放，另一个工单要90分钟'])
  assert.deepEqual(parseStudioQuestion(text,'2026-10-12',prior),{date:undefined,duration:90,band:'any'},text);
 assert.equal(studioSubjectTurn('另外一款要90分钟，另一个工单要两小时').ambiguous,true);
 assert.equal(studioSubjectTurn('这款改到后天，换到下午').newSubject,false);
});
test('action words and rechecks are distinguished before availability lookup',()=>{
 for(const [expected,words] of Object.entries({
  approve:'可以，你帮我批了吧',cancel:'取消刚才那张申请',submit:'就这个，帮我提交',
  select:'就用刚才那个',receipt:'帮我查原回执',recheck:'麻烦再核对一下原时段',
 }))assert.equal(studioNonLookupIntent(words),expected,words);
 for(const words of ['我想提交明天下午两点拍三小时的申请','我要递交预约请求','能不能帮我发起拍摄需求'])
  assert.equal(studioNonLookupIntent(words),'submit',words);
 for(const words of ['今天下午三点到七点','另一个产品需要一小时','明天能申请加班吗','哪天有空']){
  assert.equal(studioNonLookupIntent(words),null,words);
 }
});
test('visitor date wording never falls back to the board date on ambiguity',()=>{
 const today='2026-10-12',previous={date:today,band:'morning',duration:90};
 for(const [text,date,band,duration] of [
   ['10 月 14 号 180分钟','2026-10-14','any',180],
   ['10月15号180分钟','2026-10-15','any',180],
   ['１０月１５日 ３ 小时','2026-10-15','any',180],
   ['后天上午一小时','2026-10-14','morning',60]
 ]) assert.deepEqual(parseStudioQuestion(text,today,previous),{date,band,duration},text);
 for(const text of ['10月32号180分钟','10月14号或15号180分钟','10月14日或10月15日180分钟'])
   assert.equal(parseStudioQuestion(text,today,previous).date,null,text);
 for(const text of ['15时30分','下午3点30分','下午3点半']){
   const parsed=parseStudioQuestion('10月14日 '+text,today);
   assert.equal(parsed.duration,undefined,text);
   assert.equal(parsed.exactTime,true,text);
 }
});

test('cross-day permission is affirmative, never inferred from a question or refusal',()=>{
 for(const text of ['允许跨天','可以跨日期','我接受分开两天拍','我想拍480分钟，可以分两天拍。'])
   assert.equal(acceptsStudioSplit(text),true,text);
 for(const text of ['我想拍480分钟','可以跨天吗？','允许跨日期吗','不允许跨天','可以跨天但最好不要','只能当天拍'])
   assert.equal(acceptsStudioSplit(text),false,text);
});

test('exact visitor ranges keep their endpoints and reject ambiguous or conflicting requests',()=>{
 const today='2026-10-12';
 const ranges=[
  ['我想查一下明天下午两点到四点有没有空档',840,120],
  ['明天14:00-16:00',840,120],
  ['明天下午三点半开始，拍45分钟',930,45],
  ['明天上午十一点到下午一点',660,120],
  ['明天14:00到16:00，拍两小时',840,120]
 ];
 for(const [text,start,duration] of ranges)
   assert.deepEqual(readStudioExactClock(text,today),{date:'2026-10-13',start,duration},text);
 for(const text of ['明天两点到四点','明天下午四点到两点','明天14:65到16:00','明天下午两点到四点拍90分钟','明天下午三点左右拍45分钟'])
   assert.equal(readStudioExactClock(text,today),null,text);
});

test('an exact date-only follow-up changes only the date and ambiguity requires confirmation',()=>{
 const today='2026-10-12', previous={startsAt:'2026-10-13T06:00:00.000Z',duration:180};
 const candidate={date:'2026-10-14',start:840,duration:180};
 for(const text of ['后天呢','那后天呢？','换到10月14号','后天'])
   assert.deepEqual(studioExactFollowup(text,today,previous),{candidate,confirm:false},text);
 assert.deepEqual(studioExactFollowup('后天呢',today,previous,true),{candidate,confirm:true});
 assert.deepEqual(studioExactFollowup('后天还有别的空档吗',today,previous),{candidate,confirm:true});
 assert.deepEqual(studioExactFollowup('后天或大后天呢',today,previous),{candidate:null,confirm:true});
 assert.equal(studioExactFollowup('后天上午呢',today,previous),undefined);
 assert.equal(studioExactFollowup('后天拍90分钟',today,previous),undefined);
 assert.equal(studioExactFollowup('后天呢',today,{duration:180}),undefined);
});

test('read-only Board Agent checks real buffers, scopes shift impact, and changes no schedule or receipt',async()=>{
 const fixture=await publicFixture(); const server=fixture.server.server;
 const store=fixture.server.store, db=store.db;
 let now=Date.parse(date+'T07:30:00+08:00');
 const trusted=createTrustedPrincipal({subjectId:'fixture-Jenn',role:'administrator',resourceIds:['Jenn']}).principal;
 const scheduling=createSchedulingV2Application({store,authenticate:req=>req.headers.authorization==='Bearer fixture-owner'?trusted:null,clock:()=>new Date(now)});
 function mount(enabled,studioCapBufferAtBlockEnd=false,studioOvertimePreview=false) {
   server.removeAllListeners('request');
   server.on('request',createHttpApp({store,scheduling,publicBoardEnabled:true,studioCoordinationEnabled:enabled,studioCapBufferAtBlockEnd,studioOvertimePreview,studioClock:()=>now}));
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
 const range=(duration,split,additional={})=>fetch(origin+'/api/v3/studio-coordination/availability-range?'+new URLSearchParams({band:'any',duration,split,...additional}));
 const count=()=>db.prepare('SELECT COUNT(*) AS count FROM schedule_reschedule_operations').get().count;
 try{
   assert.equal((await query()).status,404);
   assert.equal((await range(480,1)).status,404);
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
   const exact=(start,duration,day='2026-10-13')=>fetch(origin+'/api/v3/studio-coordination/availability?'+
     new URLSearchParams({date:day,band:'any',duration,startsAt:start}));
   const exactResponse=await exact('2026-10-13T06:00:00.000Z',120);
   assert.equal(exactResponse.status,200);
   const exactSlot=(await exactResponse.json()).requestedSlot;
   assert.deepEqual(exactSlot,{start:'2026-10-13T06:00:00.000Z',end:'2026-10-13T08:00:00.000Z',
     feasibility:'feasible',bufferMinutes:20,reservedUntil:'2026-10-13T08:20:00.000Z'});
   const overflow=await exact('2026-10-13T08:00:00.000Z',120);
   assert.equal((await overflow.json()).requestedSlot.feasibility,'infeasible');
   assert.equal((await exact('2026-10-12T06:00:00.000Z',120)).status,400);
   assert.equal((await exact('2026-10-13T14:00:00',120)).status,400);
   const one=await (await range(60,0)).json();
   assert.equal(one.kind,'continuous');
   assert.equal((await (await range(480,0)).json()).kind,'unavailable');
   assert.equal((await range(480,0,{from:'2026-10-14'})).status,400);
   assert.equal((await range(480,'yes')).status,400);
   for(const args of [{},{from:'2026-10-14'}]){
    const response=await range(480,1,args), split=await response.json();
    assert.equal(response.status,200,JSON.stringify(split));
    assert.equal(split.kind,'split',JSON.stringify(split));
    assert.equal(split.segments.reduce((sum,x)=>sum+x.shootingMinutes,0),480);
    assert.equal(new Set(split.segments.map(x=>x.start.slice(0,10))).size,split.segments.length);
    if(args.from) assert.match(split.segments[0].start,/^2026-10-14T/);
    for(const part of split.segments){
      assert.equal(Date.parse(part.end)-Date.parse(part.start),part.shootingMinutes*60_000);
      assert.equal(Date.parse(part.reservedUntil)-Date.parse(part.end),part.bufferMinutes*60_000);
    }
   }
   const shift=await impact(last.id,70,true);
   const detail=await shift.json();
   assert.equal(shift.status,200,JSON.stringify(detail));
   assert.equal(detail.estimated,true);
   assert.equal(detail.otherSessionsChanged,0);
   mount(true,true);
   for(const [stamp,duration,buffer,status] of [
     ['02:00',90,20,'feasible'], // 10:00–11:30
     ['02:00',110,10,'feasible'], // 10:00–11:50
     ['02:00',120,0,'feasible'], // 10:00–12:00
     ['06:30',210,0,'feasible'], // 14:30–18:00
     ['06:30',215,20,'infeasible'], // 14:30–18:05
     ['03:00',180,20,'infeasible'] // crosses lunch
   ]){
     const r=await exact('2026-10-13T'+stamp+':00.000Z',duration);
     assert.equal(r.status,200);
     const {requestedSlot:s}=await r.json();
     assert.equal(s.feasibility,status,JSON.stringify(s));
     assert.equal(s.bufferMinutes,buffer);
     assert.equal(Date.parse(s.reservedUntil)-Date.parse(s.end),buffer*60_000);
   }
   const conflicts=await exact('2026-10-12T02:20:00.000Z',20,'2026-10-12');
   assert.equal((await conflicts.json()).requestedSlot.feasibility,'infeasible');
   const cappedSplit=await (await range(480,1)).json();
   assert.equal(cappedSplit.kind,'split');
   assert.equal(cappedSplit.segments.reduce((sum,x)=>sum+x.shootingMinutes,0),480);
   assert.ok(cappedSplit.segments.some(x=>x.bufferMinutes===0));
   const overtime=(time='07:00',duration=240,day=date)=>fetch(origin+'/api/v3/studio-coordination/availability-overtime?'+
     new URLSearchParams({date:day,duration,startsAt:day+'T'+time+':00.000Z'}));
   assert.equal((await overtime()).status,404);
   mount(true,true,true);
   const over=await overtime("07:30",210);
   assert.equal(over.status,200);
   assert.deepEqual(await over.json(),{ok:true,date,start:'2026-10-12T07:30:00.000Z',end:'2026-10-12T11:00:00.000Z',
     kind:'owner_approval_required',normalEnd:'2026-10-12T10:00:00.000Z',overtimeMinutes:60});
   assert.equal((await (await overtime('07:00',240)).json()).kind,'conflict');
   assert.equal((await (await overtime('07:00',180)).json()).kind,'not_overtime');
   assert.equal((await (await overtime('07:00',240,'2026-10-13')).json()).kind,'owner_approval_required');
   const autoConflict=await (await exact('2026-10-12T07:00:00.000Z',240,date)).json();
   assert.equal(autoConflict.requestedSlot.feasibility,'infeasible');
   assert.equal(autoConflict.overtime.kind,'conflict');
   assert.equal(autoConflict.overtime.startBlockedUntil,'2026-10-12T07:10:00.000Z');
   assert.equal(autoConflict.overtime.overtimeMinutes,60);
   const autoClear=await (await exact('2026-10-13T07:00:00.000Z',240)).json();
   assert.equal(autoClear.requestedSlot.feasibility,'infeasible');
   assert.equal(autoClear.overtime.kind,'owner_approval_required');
   assert.equal(autoClear.overtime.overtimeMinutes,60);
   const normalSlot=await (await exact('2026-10-13T07:00:00.000Z',180)).json();
   assert.equal(normalSlot.requestedSlot.feasibility,'feasible');
   assert.equal(Object.hasOwn(normalSlot,'overtime'),false);
   now=Date.parse(date+'T15:05:00+08:00');
   assert.equal((await (await overtime()).json()).kind,'start_passed');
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
