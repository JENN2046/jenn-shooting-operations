/* Daily-workbench integration coverage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dom,managementScript} from './support/manage-synthetic-dom.mjs';
import {studioDayFixture,databaseFacts,studioNow} from './support/studio-day-fixture.mjs';
import {createOrder} from './support/first-launch-v3-fixture.mjs';
import {createApplyRunEvent} from '../src/run-event-use-case-v2.mjs';
import {createSqliteRunEventStore} from '../src/sqlite-run-event-store-v2.mjs';

async function page(f){
 const {ids,document}=dom(),storage=new Map(),posts=[];let loseComplete=false;
 const context=vm.createContext({document,structuredClone,Intl,Date,Number,JSON,Map,Set,Error,AbortController,
  crypto:{randomUUID},sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  fetch:async(path,opt)=>{
   const body=opt.body?JSON.parse(opt.body):undefined;if(body)posts.push({path,body});
   const r=await f.call(path,body,opt.headers.Authorization.slice(7));
   if(loseComplete&&path==='/api/v3/business/run-events'){loseComplete=false;throw Error('Response lost');}
   return {ok:r.status<400,status:r.status,json:async()=>r.body};
  }});
 vm.runInContext(managementScript(),context);
 async function fire(id,event='click'){
  await (typeof id==='string'?ids.get(id):id).fire(event);
  for(let i=0;i<300;i++){await new Promise(resolve=>setImmediate(resolve));if(ids.get('message').textContent!=='正在处理…')return;}
  throw Error('UI did not settle');
 }
 ids.get('token').value='a'.repeat(40);await fire('login','submit');
 return {ids,context,posts,storage,fire,loseNextComplete(){loseComplete=true;}};
}
const text = element => (element.textContent+' '+element.children.map(text).join(' ')).replace(/\s+/g,' ').trim();
const button = (element,label) => element?.children.find(child=>child.tagName==='button'&&child.textContent===label) || element?.children.map(child=>button(child,label)).find(Boolean);

test('shipped /manage first screen shows real daily facts and read-only navigation to original forms',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire}=p;
  const html=readFileSync(new URL('../public/manage.html',import.meta.url),'utf8');
  const panel=id=>html.indexOf('id="'+id+'"');
  assert.ok(panel('daily-panel')<panel('order-panel'));
  assert.ok(panel('order-panel')<panel('durations-panel'));
  assert.ok(panel('proposal-panel')<panel('studio-settings'));
  assert.ok(panel('studio-settings')<panel('calendar-panel'));
  assert.ok(panel('calendar-panel')<panel('saved-record')&&panel('saved-record')<panel('studio-diagnostics'));
  assert.match(html,/<div id="workbench-settings" hidden><div id="studio-settings">/);
  assert.match(html,/<details id="studio-diagnostics"><summary>备份与通知说明<\/summary>/);
  const js=new URL(html.match(/src="([^\"]*manage\.js[^\"]*)"/)[1],'http://localhost');
  const css=new URL(html.match(/href="([^\"]*manage\.css[^\"]*)"/)[1],'http://localhost');
  assert.ok(js.searchParams.get('v'));assert.equal(js.searchParams.get('v'),css.searchParams.get('v'));assert.notEqual(js.searchParams.get('v'),'public-board-20261018-r1');
  assert.notEqual(js.searchParams.get('v'),'studio-day-20261027-r1-1','refresh recovery fix must bypass the previous script cache key');
  assert.equal(ids.get('management-shell').dataset.authenticated,'true');
  assert.match(ids.get('identity').textContent,/Jenn.*可编辑.*北京时间/);
  assert.match(html,/<small id="auto-sync-state" role="status">排班会自动更新。/);
  assert.ok(ids.get('refresh').handlers.click.length);assert.ok(ids.get('logout').handlers.click.length);
  assert.match(html,/<p id="message" role="status" aria-live="polite">/);
  assert.equal(ids.get('daily-panel').hidden,false);
  assert.match(text(ids.get('daily-summary')),/4 今日场次/);assert.match(text(ids.get('daily-summary')),/1 已完成/);
  assert.match(text(ids.get('daily-current')),/拍摄中.*已确认预计结束.*不是实际完成/);
  assert.match(text(ids.get('daily-next')),/待开始.*功能图/);
  assert.equal(ids.get('daily-ready').children.length,2);
  assert.match(text(ids.get('daily-attention')),/计划已结束，但没有实际开拍或完成事实/);
  assert.equal(ids.get('daily-attention').children.length,5);
  assert.equal(ids.get('daily-attention-title').textContent,'待处理 · 5');
  await fire('daily-attention-toggle');
  assert.match(text(ids.get('daily-attention')),/sample ·.*样品尚未核实/);
  for(const [card,label]of [['daily-current','本人现场'],['daily-next','查看并开拍']]){
   const primary=ids.get(card).children.filter(child=>child.className?.includes('daily-primary'));
   assert.equal(primary.length,1);assert.equal(primary[0].textContent,label);
  }
  await fire(button(ids.get('daily-current'),'本人现场'));
  await fire(button(ids.get('daily-next'),'本人现场'));
  await fire(button(ids.get('daily-next'),'查看并开拍'));assert.equal(ids.get('actual-item').value,f.next.id);
  await fire(button(ids.get('daily-current'),'当天动态调整'));assert.equal(ids.get('dynamic-item').value,f.current.id);
  const ready=ids.get('daily-ready').children[0];
  await fire(button(ready,'时长维护'));await fire(button(ready,'Proposal'));await fire(button(ready,'订单维护'));
  assert.match(ids.get('order-edit-state').textContent,/维护：ready/);
  assert.equal(p.posts.length,0,'shortcuts must not dispatch, preview/adopt, or generate proposals');
  assert.equal(databaseFacts(f.server.store.db),before);
  await fire('logout');assert.equal(ids.get('management-shell').dataset.authenticated,'false');assert.equal(ids.get('workspace').hidden,true);
 }finally{f.close();}
});

test('today’s sample and time shortcuts navigate to the exact order, without saving or replacing a draft',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;
  let focused=null;
  for(const form of ids.get('requests').children)form.querySelector=()=>({focus(){focused=form.dataset.requestId;}});
  ids.get('order-sample').focus=()=>{focused='order-sample';};
  await fire('daily-attention-toggle');
  const sample=ids.get('daily-attention').children.find(line=>line.dataset.attentionCode==='SAMPLE_NOT_READY');
  const sampleId=vm.runInContext("state.dailyOperations.attentionQueue.find(i=>i.code==='SAMPLE_NOT_READY').entityId",p.context);
  for(const card of ids.get('daily-ready').children){
   const expected=vm.runInContext('JSON.stringify(state.dailyOperations.readyUnscheduledOrders)',p.context);
   const id=JSON.parse(expected).find(r=>r.name===card.children[0].textContent).id;
   await fire(button(card,'时长维护'));assert.equal(focused,id);
  }
  await fire(button(sample,'核对样品'));assert.equal(focused,'order-sample');
  assert.equal(vm.runInContext('editingOrder',p.context),sampleId);
  ids.get('order-note').value='留着这份草稿';
  await fire(button(ids.get('daily-ready').children[0],'订单维护'));
  assert.equal(ids.get('order-note').value,'留着这份草稿');
  assert.equal(vm.runInContext('editingOrder',p.context),sampleId);
  vm.runInContext("openDailyEntry('duration','request','MISSING-REQUEST',state)",p.context);
  assert.match(ids.get('message').textContent,/未找到该订单/);assert.equal(focused,'order-sample');
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('the ready order shortcut shows proposal context without changing dates, scope, or the existing draft',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;
  assert.equal(ids.get('proposal-context').hidden,true);
  const ready=ids.get('daily-ready').children.find(card=>card.children[0].textContent==='readyOne');
  ids.get('plan-from').value='2026-10-13';ids.get('plan-through').value='2026-10-14';
  vm.runInContext("proposal={proposal:{proposalId:'KEEP-EXISTING-DRAFT'}}",p.context);
  await fire(button(ready,'Proposal'));
  const message=ids.get('proposal-context');
  assert.equal(message.hidden,false);assert.match(message.textContent,/来自订单：readyOne.*按下方日期范围/);
  assert.equal(ids.get('plan-from').value,'2026-10-13');assert.equal(ids.get('plan-through').value,'2026-10-14');
  assert.equal(vm.runInContext('proposal.proposal.proposalId',p.context),'KEEP-EXISTING-DRAFT');
  vm.runInContext("renderDaily({...state,dailyOperations:{...state.dailyOperations,readyUnscheduledOrders:[]}})",p.context);
  assert.match(message.textContent,/已不在可排列表.*已有提案未改/);
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),before);
  await fire('logout');assert.equal(message.hidden,true);
 }finally{f.close();}
});

test('order workbench shows both blockers, confirms the next lane, and locates the exact confirmed session',async()=>{
 const f=await studioDayFixture();try{
  const {result}=await createOrder(f,0,{operationId:'WORKBENCH-TWO-BLOCKERS',sku:'WB-DOUBLE',name:'双缺验收',sampleStatus:'inTransit',desiredDate:'2026-10-12'});
  const p=await page(f),{ids,fire,posts}=p;
  await fire('view-orders');
  const lane=key=>ids.get('order-list').children.find(node=>node.dataset.orderStage===key);
  const order=()=>lane('sample').children.find(node=>node.dataset.orderId===result.requestId);
  assert.match(text(order()),/填写拍摄时长/);
  assert.ok(button(order(),'填写时长'));
  await fire(button(order(),'核对样品'));
  assert.equal(ids.get('order-editor').open,true);assert.equal(ids.get('order-name').value,'双缺验收');
  ids.get('order-sample').value='arrivedVerified';await fire('order-form','submit');
  assert.equal(posts.length,1);assert.equal(posts[0].path,'/api/v3/business/requests/edit');
  assert.match(ids.get('message').textContent,/双缺验收.*下一步：时长待填/);
  assert.ok(lane('duration').children.some(node=>node.dataset.orderId===result.requestId));
  const future=lane('scheduled').children.find(node=>text(node).startsWith('功能图'));
  await fire(button(future,'改期'));
  assert.equal(ids.get('workbench-schedule').hidden,false);
  assert.equal(vm.runInContext('editing.id',p.context),f.next.id);
  assert.equal(posts.length,1);
 }finally{f.close();}
});

test('offline order save leaves inputs in place and creates no HTTP request or pending receipt',async()=>{
 const f=await studioDayFixture();try{
  const {ids,fire,posts,storage,context}=await page(f);
  context.navigator={onLine:false};
  await fire('view-orders');await fire('order-create');
  ids.get('order-name').value='离线草稿';
  await fire('order-form','submit');
  assert.match(ids.get('message').textContent,/离线，未提交/);
  assert.equal(ids.get('order-name').value,'离线草稿');
  assert.equal(storage.get('jso.pending.operation'),undefined);
  assert.deepEqual(posts,[]);
 }finally{f.close();}
});

test('order queue parks a draft and opens only the chosen duration, without implicit writes',async()=>{
 const f=await studioDayFixture();try{
  const {ids,fire,posts,context}=await page(f);
  await fire('view-orders');
  await fire('order-create');
  ids.get('order-name').value='尚未保存';
  await fire('order-form','input');
  await fire('order-back');
  assert.equal(ids.get('order-resume').hidden,false);
  const lane=key=>ids.get('order-list').children.find(node=>node.dataset.orderStage===key);
  await fire(button(lane('duration'),'填写时长'));
  assert.match(ids.get('message').textContent,/先保存或放弃/);
  await fire('order-resume');assert.equal(ids.get('order-name').value,'尚未保存');
  await fire('order-new');
  ids.get('order-stage').value='duration';await fire('order-stage','change');
  assert.deepEqual(ids.get('order-list').children.map(node=>node.dataset.orderStage),['duration']);
  await fire(button(lane('duration'),'填写时长'));
  const shown=ids.get('requests').children.filter(form=>!form.hidden);
  assert.deepEqual(shown.map(form=>form.dataset.requestId),[f.extras.missing]);
  assert.equal(vm.runInContext('orderDraftDirty',context),false);
  assert.equal(posts.length,0);
 }finally{f.close();}
});

test('authenticated management dispatches the exact card ID and keeps the toolbar target-free',async()=>{
 const f=await studioDayFixture();try{
  const p=await page(f),{ids,fire,posts}=p,events=[];
  p.context.CustomEvent=class{constructor(type,{detail}){this.type=type;this.detail=detail;}};
  p.context.window={dispatchEvent:event=>events.push(event)};
  p.context.location={hash:''};
  vm.runInContext('browserSession.enabled=true',p.context);
  await fire(button(ids.get('daily-current'),'本人现场'));
  assert.equal(events.at(-1).type,'jso-field-view');assert.equal(events.at(-1).detail.scheduleItemId,f.current.id);
  await fire('view-manage');
  await fire(button(ids.get('daily-next'),'本人现场'));
  assert.equal(events.at(-1).detail.scheduleItemId,f.next.id);
  await fire('view-manage');const count=events.length;
  vm.runInContext("openDailyEntry('ownerField','scheduleItem','MISSING-SESSION',state)",p.context);
  vm.runInContext("state.sessions.find(s=>s.status==='confirmed').status='cancelled';openDailyEntry('ownerField','scheduleItem',state.sessions.find(s=>s.status==='cancelled').id,state)",p.context);
  assert.equal(events.length,count);assert.equal(ids.get('owner-field').hidden,true);
  await fire('view-field');assert.equal(events.at(-1).detail.active,true);
  assert.equal(Object.hasOwn(events.at(-1).detail,'scheduleItemId'),false);assert.equal(posts.length,0);
 }finally{f.close();}
});

test('order filtering is not a business draft but real edits retain their original revision',async()=>{
 const f=await studioDayFixture();try{
  const p=await page(f),{ids,fire,posts}=p;
  p.context.window={setTimeout:()=>1,clearTimeout(){}};
  const touch=id=>vm.runInContext("{const target=document.querySelector('#"+id+"');target.closest=s=>document.querySelector(s);trackPageDraft({target});}",p.context);
  const advance=async(id,n)=>{const r=(await f.state()).revisions;
   await f.ok('/api/v3/business/requests/'+f.extras.readyOne+'/duration',{operationId:id,requestId:f.extras.readyOne,expectedScheduleRevision:r.scheduleRevision,expectedProjectionRevision:r.projectionRevision,durationMinutes:n});
   const after=databaseFacts(f.server.store.db);
   await vm.runInContext('refreshScheduleAutomatically()',p.context);
   return after;
  };
  ids.get('order-filter').value='静物';await fire('order-filter','change');touch('order-filter');
  assert.equal(vm.runInContext('pageDraftDirty',p.context),false);
  const afterClean=await advance('FILTER-EXTERNAL-DURATION-CLEAN',35);
  const base=vm.runInContext('state.revisions.scheduleRevision',p.context);
  assert.equal(base,(await f.state()).revisions.scheduleRevision);
  await fire(button(ids.get('daily-next'),'查看并开拍'));
  assert.equal(ids.get('actual-item').value,f.next.id);assert.doesNotMatch(ids.get('message').textContent,/原版本/);
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),afterClean);

  ids.get('am-start').value='07:45';touch('am-start');touch('order-filter');
  assert.equal(vm.runInContext('pageDraftDirty',p.context),true);
  const afterDraft=await advance('FILTER-EXTERNAL-DURATION-DRAFT',36);
  await vm.runInContext('refreshScheduleAutomatically()',p.context);
  assert.equal(vm.runInContext('state.revisions.scheduleRevision',p.context),base);
  assert.equal(ids.get('am-start').value,'07:45');
  await fire(button(ids.get('daily-current'),'当天动态调整'));
  assert.match(ids.get('message').textContent,/原版本/);
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),afterDraft);
 }finally{f.close();}
});

test('daily session shortcuts only select the exact eligible session and never submit',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;
  for(const [card,session,mode] of [['daily-current',f.current,'forecast'],['daily-next',f.next,'plan']]){
   ids.get('actual-item-notice').textContent='old warning';
   await fire(button(ids.get(card),'本人现场'));
   assert.equal(ids.get('actual-item').value,session.id);
   assert.equal(ids.get('actual-item-notice').textContent,'');
   await fire(button(ids.get(card),'当天动态调整'));
   assert.equal(ids.get('dynamic-item').value,session.id);
   assert.equal(ids.get('dynamic-mode').value,mode);
  }
  const invoke=(action)=>vm.runInContext("openDailyEntry("+JSON.stringify(action)+",'scheduleItem','MISSING-SESSION',state)",p.context);
  invoke('ownerField');assert.match(ids.get('message').textContent,/不在可登记列表/);
  assert.equal(ids.get('actual-item').value,f.next.id);
  invoke('dayAdjustment');assert.match(ids.get('message').textContent,/不在当天可调整列表/);
  assert.equal(ids.get('dynamic-item').value,f.next.id);
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('attention badges reuse API severity, retain backend ordering, and count only displayed nonduplicate rows',async()=>{
 const f=await studioDayFixture();try{
  const db=f.server.store.db;
  const apply=createApplyRunEvent({store:createSqliteRunEventStore({db,businessTimeZone:'Asia/Shanghai'}),clock:()=>new Date(studioNow),eventTimePolicy:()=>({ok:true}),auditRole:'administrator',notifications:'disabled'});
  assert.equal(apply({eventId:'POLISH-BLOCK',runId:'STUDIO-RUN-2',scheduleItemId:f.current.id,eventType:'block',expectedRunRevision:1,occurredAt:studioNow,deviceId:'SYNTHETIC-STUDIO',actorId:'Jenn',reasonCode:'sampleWaiting',note:null}).ok,true);
  const original=(await f.state()).dailyOperations,before=databaseFacts(db),p=await page(f);
  const expected=original.attentionQueue.filter(item=>item.code!=='UNSCHEDULED_READY');
  const check=rows=>{
   assert.deepEqual(p.ids.get('daily-attention').children.map(line=>line.dataset.attentionCode),rows.map(item=>item.code));
   assert.equal(p.ids.get('daily-attention-title').textContent,`待处理 · ${rows.length}`);
   for(const [line,item]of p.ids.get('daily-attention').children.map((line,i)=>[line,rows[i]])){
    assert.equal(line.children[0].textContent,({critical:'阻塞',warning:'需核对',info:'提醒'})[item.severity]);
   }
  };
  check(expected.slice(0,5));await p.fire('daily-attention-toggle');check(expected);
  assert.match(text(p.ids.get('daily-attention')),/阻塞/);assert.match(text(p.ids.get('daily-attention')),/需核对/);assert.match(text(p.ids.get('daily-attention')),/提醒/);
  assert.equal(p.ids.get('daily-ready').children.length,original.readyUnscheduledOrders.length);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(state.dailyOperations)',p.context)),original);
  await p.fire('daily-attention-toggle');check(expected.slice(0,5));
  vm.runInContext('renderDaily({...state,dailyOperations:{...state.dailyOperations,attentionQueue:[]}})',p.context);
  assert.equal(p.ids.get('daily-attention-title').textContent,'待处理 · 0');assert.equal(p.ids.get('daily-attention').children.length,0);assert.equal(p.ids.get('daily-attention-empty').hidden,false);
  assert.equal(p.posts.length,0);assert.equal(databaseFacts(db),before);
 }finally{f.close();}
});

test('both list expansions survive same-snapshot reads, remain local, and cannot bypass pending reconciliation',async()=>{
 const f=await studioDayFixture();try{
  for(let i=0;i<4;i++){
   const {result}=await createOrder(f,0,{operationId:'POLISH-READY-'+i,sku:'POLISH-'+i,name:'Extra ready '+i});
   const r=(await f.state()).revisions;await f.ok(`/api/v3/business/requests/${result.requestId}/duration`,{operationId:'POLISH-DURATION-'+i,requestId:result.requestId,expectedScheduleRevision:r.scheduleRevision,expectedProjectionRevision:r.projectionRevision,durationMinutes:30});
  }
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire}=p;
  for(const kind of ['attention','ready']){assert.equal(ids.get('daily-'+kind).children.length,5);await fire('daily-'+kind+'-toggle');assert.equal(ids.get('daily-'+kind+'-toggle').ariaExpanded,'true');}
  const counts=['attention','ready'].map(kind=>ids.get('daily-'+kind).children.length);
  p.context.window={setTimeout:()=>1,clearTimeout(){}};
  for(let i=0;i<3;i++)await vm.runInContext('refreshScheduleAutomatically()',p.context);
  for(const [i,kind]of ['attention','ready'].entries()){
   assert.equal(ids.get('daily-'+kind).children.length,counts[i]);assert.equal(ids.get('daily-'+kind+'-toggle').textContent,'收起');assert.equal(ids.get('daily-'+kind+'-toggle').ariaExpanded,'true');
  }
  await fire('refresh');assert.equal(ids.get('daily-ready').children.length,counts[1]);
  vm.runInContext("savePending({id:'UNRESOLVED',path:'/api/v3/business/run-events',body:{}});say('响应无法确认，请核对原操作结果。')",p.context);
  assert.equal(ids.get('unknown').hidden,false);assert.match(ids.get('message').textContent,/无法确认/);
  assert.equal(ids.get('reconcile').disabled,false);
  const actual=ids.get('actual-item').value;
  const primary=button(ids.get('daily-next'),'查看并开拍');assert.equal(primary.disabled,true);
  await fire(primary);assert.equal(ids.get('actual-item').value,actual);assert.match(ids.get('message').textContent,/核对当前管理操作/);
  await fire('daily-ready-toggle');assert.equal(ids.get('daily-ready').children.length,counts[1]);
  assert.equal(ids.get('unknown').hidden,false);assert.equal(p.posts.length,0);assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('daily entry preserves the original completion operation and reconciliation after a lost response',async()=>{
 const f=await studioDayFixture();try{
  const p=await page(f),{ids,fire,posts,storage}=p;
  await fire(button(ids.get('daily-current'),'查看实际执行'));assert.equal(ids.get('actual-item').value,f.current.id);
  p.loseNextComplete();await fire('actual-complete');assert.equal(posts.length,1);
  assert.equal(posts[0].path,'/api/v3/business/run-events');assert.equal(posts[0].body.eventType,'complete');assert.equal(posts[0].body.expectedRunRevision,1);
  const pending=JSON.parse(storage.get('jso.pending.operation'));assert.equal(pending.body.eventId,posts[0].body.eventId);
  const events=f.server.store.db.prepare('SELECT COUNT(*) AS n FROM production_events').get().n;
  await fire(button(ids.get('daily-current'),'查看实际执行'));assert.equal(posts.length,1);
  await fire('reconcile');assert.match(ids.get('message').textContent,/已找到原操作回执/);
  assert.equal(storage.has('jso.pending.operation'),false);assert.equal(posts.length,1);
  assert.equal(f.server.store.db.prepare('SELECT COUNT(*) AS n FROM production_events').get().n,events);
  assert.match(text(ids.get('daily-summary')),/2 已完成/);
 }finally{f.close();}
});

test('daily clock refreshes without a revision change and stale daily shortcuts never rebase a draft',async()=>{
 const f=await studioDayFixture();try{
  const p=await page(f);p.context.window={setTimeout:()=>1,clearTimeout(){}};
  const revision=vm.runInContext('state.revisions.scheduleRevision',p.context);
  f.setTime('2026-10-12T02:20:00.000Z');
  await vm.runInContext('refreshScheduleAutomatically()',p.context);
  assert.match(text(p.ids.get('daily-current')),/已过 30 分钟/);
  vm.runInContext("pageDraftDirty=true;document.querySelector('#am-start').value='07:45'",p.context);
  const r=(await f.state()).revisions;
  await f.ok(`/api/v3/business/requests/${f.extras.readyOne}/duration`,{operationId:'EXTERNAL-DURATION',requestId:f.extras.readyOne,expectedScheduleRevision:r.scheduleRevision,expectedProjectionRevision:r.projectionRevision,durationMinutes:35});
  await vm.runInContext('refreshScheduleAutomatically()',p.context);
  // Repeated identical newer replies must not acquire the old draft's identity.
  await vm.runInContext('refreshScheduleAutomatically()',p.context);
  await vm.runInContext('refreshScheduleAutomatically()',p.context);
  assert.equal(p.ids.get('am-start').value,'07:45');assert.equal(vm.runInContext('state.revisions.scheduleRevision',p.context),revision);
  await p.fire(button(p.ids.get('daily-next'),'查看并开拍'));
  assert.match(p.ids.get('message').textContent,/原版本/);assert.equal(p.posts.length,0);
 }finally{f.close();}
});

test('request-level risk opens its unique bound reschedule form and never guesses among multiple sessions',async()=>{
 const f=await studioDayFixture();try{
  f.setTime('2026-10-13T00:00:00.000Z');const before=databaseFacts(f.server.store.db);
  const p=await page(f),{ids,fire,posts}=p;
  // Binding checks apply to every backend item, including rows after the local
  // five-row slice; request IDs need not put this order on the first page.
  if(!ids.get('daily-attention-toggle').hidden)await fire('daily-attention-toggle');
  const risk=()=>ids.get('daily-attention').children.find(line=>text(line).includes('功能图')&&button(line,'改期'));
  assert.ok(risk());await fire(button(risk(),'改期'));
  assert.equal(ids.get('reschedule-form').hidden,false);assert.equal(vm.runInContext('editing.id',p.context),f.next.id);
  await fire('cancel-edit');
  vm.runInContext(`{const bound=state.sessions.find(s=>s.id===${JSON.stringify(f.next.id)});state.sessions.push(
   {...bound,id:'SYNTHETIC-EXTRA-SESSION',plannedStart:'2026-10-13T08:00:00.000Z',plannedEnd:'2026-10-13T08:30:00.000Z'},
   {...bound,id:'SYNTHETIC-LOCKED-SESSION',lockStatus:'locked'});
   const issue=state.dailyOperations.attentionQueue.find(i=>i.code==='DESIRED_DATE_AT_RISK'&&i.entityId===bound.requestIds[0]);
   issue.sourceFacts.scheduleItemIds.push('SYNTHETIC-EXTRA-SESSION','SYNTHETIC-LOCKED-SESSION');renderDaily(state);}`,p.context);
  await fire(button(risk(),'改期'));assert.equal(ids.get('reschedule-form').hidden,true);
  assert.match(ids.get('message').textContent,/多个绑定场次.*明确选择/);
  const list=ids.get('reschedule-choice-list');assert.equal(list.children.length,3);
  assert.equal(list.children.filter(li=>button(li,'选这场')).length,2);
  assert.match(text(list),/不能改期/);
  const choice=()=>button(list.children.find(li=>li.textContent.includes('2026-10-13')), '选这场');
  assert.ok(choice());
  vm.runInContext('pageDraftDirty=true',p.context);await fire(choice());
  assert.match(ids.get('message').textContent,/未保存/);assert.equal(ids.get('reschedule-form').hidden,true);
  vm.runInContext("pageDraftDirty=false;state.sessions.find(s=>s.id==='SYNTHETIC-EXTRA-SESSION').lockStatus='locked'",p.context);
  await fire(choice());assert.match(ids.get('message').textContent,/场次已变化/);assert.equal(ids.get('reschedule-form').hidden,true);
  vm.runInContext("state.sessions.find(s=>s.id==='SYNTHETIC-EXTRA-SESSION').lockStatus='unlocked'",p.context);
  await fire(button(risk(),'改期'));await fire(choice());
  assert.equal(ids.get('reschedule-choices').hidden,true);assert.equal(ids.get('reschedule-form').hidden,false);
  assert.equal(vm.runInContext('editing.id',p.context),'SYNTHETIC-EXTRA-SESSION');
  assert.equal(ids.get('shoot-date').value,'2026-10-13');assert.equal(posts.length,0);
  assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('Shanghai midnight adopts a clean snapshot but preserves an actual draft across repeated polls',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db);
  for(const draft of [false,true]){
   f.setTime('2026-10-12T15:59:00.000Z');const p=await page(f);p.context.window={setTimeout:()=>1,clearTimeout(){}};
   if(draft)vm.runInContext("pageDraftDirty=true;document.querySelector('#am-start').value='07:45'",p.context);
   f.setTime('2026-10-12T16:01:00.000Z');
   for(let i=0;i<3;i++)await vm.runInContext('refreshScheduleAutomatically()',p.context);
   assert.match(p.ids.get('daily-date').textContent,/2026-10-13/);
   assert.equal(vm.runInContext('state.businessToday',p.context),draft?'2026-10-12':'2026-10-13');
   assert.equal(p.ids.get('plan-from').value,draft?'2026-10-12':'2026-10-13');
   await p.fire(button(p.ids.get('daily-ready').children[0],'Proposal'));
   if(draft){assert.equal(p.ids.get('am-start').value,'07:45');assert.match(p.ids.get('message').textContent,/原版本/);}
   else assert.doesNotMatch(p.ids.get('message').textContent,/原版本/);
   assert.equal(p.posts.length,0);
  }
  assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('live insertion only opens intake and never clears an existing order draft',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;let focused=0;
  ids.get('order-name').focus=()=>focused++;
  assert.equal(ids.get('daily-insert').hidden,false);
  await fire('daily-insert');assert.equal(focused,1);assert.match(ids.get('message').textContent,/不会直接插入/);
  ids.get('order-name').value='尚未保存的登记';
  vm.runInContext('pageDraftDirty=true',p.context);
  await fire('daily-insert');assert.equal(focused,1);assert.equal(ids.get('order-name').value,'尚未保存的登记');
  assert.match(ids.get('message').textContent,/草稿/);
  assert.equal(posts.length,0);assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('cross-day reschedule checks the exact input without writes, denies foreign scopes, and requires a fresh explicit confirmation',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;
  await fire(button(ids.get('daily-next'),'改期'));
  const confirm=ids.get('reschedule-confirm');
  const select=(date)=>{ids.get('shoot-date').value=date;ids.get('shoot-start').value='09:30';ids.get('shoot-end').value='10:00';};
  select('2026-10-18');
  await fire('reschedule-form','input');assert.equal(confirm.disabled,true);
  await fire('reschedule-form','submit');assert.equal(posts.length,1);
  assert.match(posts[0].path,/reschedule\/preview$/);assert.match(ids.get('message').textContent,/不在该日工作时段/);
  assert.equal(confirm.disabled,true);assert.equal(databaseFacts(f.server.store.db),before);
  select('2026-10-13');await fire('reschedule-form','input');await fire('reschedule-form','submit');
  assert.equal(posts.length,2);assert.equal(confirm.disabled,false);
  assert.match(ids.get('reschedule-preview-text').textContent,/2026-10-13 09:30.*缓冲.*尚未保存/);
   assert.deepEqual(ids.get('reschedule-preview-cards').children.map(card=>card.children[0].textContent),['原安排','拟改为','拍后缓冲']);
   assert.ok(ids.get('sessions').children.some(card=>card.dataset.selected==='true'));
  const {path,body}=posts[1];assert.equal((await f.call(path,body,'b'.repeat(40))).status,403);
  const mismatch=await f.call(path,{...body,scheduleItemId:'DIFFERENT-SESSION'});
  assert.equal(mismatch.status,400);assert.equal(mismatch.body.code,'PATH_COMMAND_MISMATCH');
  const stale=await f.call(path,{...body,expectedScheduleRevision:body.expectedScheduleRevision+1});
  assert.equal(stale.status,409);assert.equal(stale.body.code,'SCHEDULING_REVISION_CONFLICT');
  assert.equal(databaseFacts(f.server.store.db),before);
  ids.get('shoot-start').value='09:40';await fire('reschedule-form','input');
  assert.equal(confirm.disabled,true);await fire('reschedule-confirm');assert.equal(posts.length,2);
  await fire('reschedule-form','submit');assert.equal(confirm.disabled,false);assert.equal(posts.length,3);
  await fire('reschedule-confirm');assert.equal(posts.length,4);
  assert.match(posts[3].path,/reschedule$/);assert.equal(posts[3].body.plannedStart,'2026-10-13T01:40:00.000Z');
  assert.notEqual(posts[3].body.operationId,posts[2].body.operationId);
  const after=await f.state();assert.equal(after.sessions.find(s=>s.id===f.next.id).plannedStart,posts[3].body.plannedStart);
  assert.equal(after.revisions.scheduleRevision,body.expectedScheduleRevision+1);
  await fire('reschedule-confirm');assert.equal(posts.length,4);
 }finally{f.close();}
});

test('today overflow navigates to the exact original reschedule row and preserves the uncommittable preview',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db),p=await page(f),{ids,fire,posts}=p;
  await fire('cancel-edit'); // The synthetic DOM does not model the initial HTML hidden attribute.
  await fire(button(ids.get('daily-current'),'当天动态调整'));
  ids.get('dynamic-end').value='17:50';await fire('dynamic-form','submit');
  assert.equal(posts.length,1);assert.match(posts[0].path,/day-adjustment\/preview$/);
  assert.equal(ids.get('dynamic-confirm').disabled,true);assert.equal(ids.get('dynamic-next-steps').hidden,false);
  const rowForNext=ids.get('sessions').children.find(row=>row.dataset.scheduleItemId===f.next.id);
  let focused=false;rowForNext.querySelector=()=>({focus:()=>{focused=true;}});
  const target=ids.get('dynamic-relocate-list').children.find(row=>row.textContent.includes('功能图'));
  assert.ok(target);const link=button(target,'去核对改期');assert.ok(link);
  await fire(link);
  assert.equal(focused,true);assert.equal(ids.get('reschedule-form').hidden,true);
  assert.equal(ids.get('dynamic-preview').hidden,false);assert.equal(ids.get('dynamic-end').value,'17:50');
  await fire(button(rowForNext,'调整时间'));
  assert.equal(vm.runInContext('editing.id',p.context),f.next.id);
  assert.equal(ids.get('shoot-date').value,'2026-10-12');assert.equal(ids.get('dynamic-preview').hidden,false);
  await fire('dynamic-form','input');
  focused=false;await fire(link);assert.equal(focused,false);assert.match(ids.get('message').textContent,/预览已变化/);
  assert.equal(posts.length,1);assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});

test('daily dynamic shortcuts preserve unsaved inputs and previews for the same or another session',async()=>{
 const f=await studioDayFixture();try{
  const before=databaseFacts(f.server.store.db);
  for(const previewOnly of [false,true]){
   const p=await page(f),{ids,fire}=p;
   await fire(button(ids.get('daily-current'),'当天动态调整'));
   const selected=ids.get('dynamic-item').value;
   ids.get('dynamic-end').value='12:45';ids.get('dynamic-buffer').value='37';
   vm.runInContext(previewOnly?"dayPreview={ok:true,previewId:'PRESERVE'};document.querySelector('#dynamic-preview').hidden=false":"pageDraftDirty=true",p.context);
   const draft=vm.runInContext('JSON.stringify(dayPreview)',p.context);
   for(const card of ['daily-current','daily-next']){
    await fire(button(ids.get(card),'当天动态调整'));
    assert.match(ids.get('message').textContent,/未保存的动态调整/);
    assert.equal(ids.get('dynamic-item').value,selected);
    assert.equal(ids.get('dynamic-end').value,'12:45');assert.equal(ids.get('dynamic-buffer').value,'37');
    assert.equal(vm.runInContext('JSON.stringify(dayPreview)',p.context),draft);
    if(previewOnly)assert.equal(ids.get('dynamic-preview').hidden,false);
   }
   assert.equal(p.posts.length,0);
  }
  assert.equal(databaseFacts(f.server.store.db),before);
 }finally{f.close();}
});
