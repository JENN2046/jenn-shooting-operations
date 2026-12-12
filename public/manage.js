import {browserSession} from './browser-session.js?v=jso-session-field-20261018-r1';
import {mergeFiles,fileSelectionError} from './common.js';
import {referenceGallery,clearReferenceImages} from './references.js?v=board-coordination-r2';
const $=s=>document.querySelector(s);
let dayPreview=null,editingOrder=null,pageDraftDirty=false;
const dailyExpanded={attention:false,ready:false};let dailySnapshot=null;
let token='',state=null,preview=null,published=null,publishedBinding=null,editing=null,proposal=null,busy=false;
let studioOwner;
let pending=null;try{pending=JSON.parse(sessionStorage.getItem('jso.pending.operation')||'null');}catch{}
const messages={DYNAMIC_PLAN_SAME_DATE_ONLY:'计划调整须保持在场次原日期内，开始时间必须晚于现在；跨日期请使用拍摄改期。',DYNAMIC_FORECAST_NOT_CURRENT:'需要已有的正在拍摄或受阻执行记录；未确认的实际状态不能当作已知。',DYNAMIC_OCCUPANCY_UNKNOWN:'已有占用信息不完整，请先核对。',DYNAMIC_PREVIEW_CHANGED:'现场、安排或配置已变化，请重新预览。',DYNAMIC_TODAY_ONLY:'仅支持北京时间当天，结束时间必须晚于现在。',DYNAMIC_UNRESOLVED:'存在未解决项，整批未保存。',FORBIDDEN:'没有这个资源的操作权限。',WRITE_ADMISSION_DISABLED:'当前处于禁写状态，不能保存。',CALENDAR_HAS_CONFLICTS:'新规则与已排场次冲突，请先改期。',SCHEDULING_REVISION_CONFLICT:'安排已被其他操作更新，请刷新并重新核对。',RESCHEDULE_REVISION_CONFLICT:'安排已变化，请刷新后重新核对。',SCHEDULING_RESOURCE_OVERLAP_OR_UNKNOWN:'与已有拍摄或缓冲冲突，或存在尚未确定的占用。',PAST_CALENDAR_CHANGE_FORBIDDEN:'历史工作规则需要保留，请选择今天或以后的生效日。',SCHEDULING_QUIESCENCE_HELD:'维护操作正在持锁，暂不能修改。',OPERATION_NOT_FOUND:'暂未找到回执，不能据此认定未提交。请保持待核对状态。',CONFIG_SCHEMA_TRANSITION_REQUIRES_REVIEW:'已有旧版日历需要单独迁移，页面暂不直接转换。'};
function say(text){$('#message').textContent=text;}
function syncBusy(){$('#reference-files').disabled=busy||Boolean(pending)||Boolean(editingOrder);document.querySelectorAll('#management-view button,#login button,#unknown button,#view-switch button').forEach(b=>b.disabled=busy||Boolean(pending)&&!['login-button','reconcile','refresh','logout'].includes(b.id));$('#unknown').hidden=!pending;}
function savePending(value){pending=value;if(value)sessionStorage.setItem('jso.pending.operation',JSON.stringify(value));else sessionStorage.removeItem('jso.pending.operation');syncBusy();}
function fail(result){return new Error(messages[result.code]||`操作未完成：${result.code||'请稍后核对'}`);}
messages.SCHEDULE_PAST_INTERVAL='提案开始时间已经过去，未采用。请重新生成并核对。';
async function api(path,body,signal){const init={signal,method:body?'POST':'GET',headers:{...(browserSession.enabled?{}:{Authorization:`Bearer ${token}`}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined};const response=await(browserSession.enabled?browserSession.request(path,init):fetch(path,init));let result;try{result=await response.json();}catch{throw new Error('响应无法确认，请核对原操作结果。');}if(!response.ok||!result.ok)throw Object.assign(fail(result),{definite:response.status<500,result});return result;}
const managementOffline=()=>typeof navigator!=='undefined'&&navigator.onLine===false;
async function mutation(path,body){
 if(pending)throw new Error('请先核对上一次操作。');
 if(managementOffline())throw new Error('离线，未提交。请联网后检查当前输入再保存。');
 savePending({path,body,id:body.operationId||body.decisionId||body.submission?.operationId||(body.eventId?`admin:${body.eventId}`:undefined)});
 try{const r=await api(path,body);savePending(null);return r;}
 catch(e){if(e.definite){savePending(null);throw e;}throw new Error('操作结果待核对。请查原回执，不要重新提交。');}
}
async function work(fn){if(busy)return;busy=true;syncBusy();say('正在处理…');try{await fn();if($('#message').textContent==='正在处理…')say('已更新当前显示。');}catch(e){say(e.message);}finally{busy=false;syncBusy();}}
function newId(prefix){return `${prefix}-${crypto.randomUUID()}`;}
const row=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
const active=()=>state.configs.find(c=>c.active);
const draftBase=()=>structuredClone(active()?.configJson||state.initialConfig);
function exceptionRow(value={date:'',status:'closed',windows:[]}){
 const e=document.createElement('div');e.className='exception';e.dataset.originalDate=value.date;
 const make=(label,type,val)=>{const l=row('label',label),i=document.createElement('input');i.type=type;i.value=val||'';l.append(i);e.append(l);return i;};
 const date=make('日期','date',value.date);date.required=true;
 const label=row('label','当天安排'),select=document.createElement('select');for(const [v,t] of [['closed','休息'],['custom','自定义时段']]){const o=row('option',t);o.value=v;select.append(o);}select.value=value.status;label.append(select);e.append(label);
 const times=['第一段开始','第一段结束','第二段开始（可选）','第二段结束（可选）'].map((t,i)=>make(t,'time',value.windows[Math.floor(i/2)]?.[i%2?'end':'start']));
 const remove=row('button','删除例外');remove.type='button';remove.className='secondary';remove.addEventListener('click',()=>{pageDraftDirty=true;e.remove();invalidate();});e.append(remove);
 const past=value.date&&value.date<state.businessToday;if(past){remove.dataset.locked='yes';e.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);}
 const enabled=()=>times.forEach(t=>t.disabled=past||select.value==='closed');select.addEventListener('change',enabled);enabled();
 e.values=()=>({date:date.value,status:select.value,windows:select.value==='closed'?[]:[{start:times[0].value,end:times[1].value},...(times[2].value||times[3].value?[{start:times[2].value,end:times[3].value}]:[])]});$('#exceptions').append(e);
}
function invalidate(){preview=null;$('#preview').hidden=true;}
function beginReschedule(s){clearReschedulePreview();editing=s;markScheduleTarget(s.id);$('#reschedule-form').hidden=false;$('#edit-title').textContent=`调整 ${s.requestNames?.join('、')||'拍摄场次'}`;const start=local(s.plannedStart).split(' '),end=local(s.plannedEnd).split(' ');$('#shoot-date').value=start[0];$('#shoot-start').value=start[1];$('#shoot-end').value=end[1];$('#buffer-note').textContent=`拍后保留 ${s.bufferAfterMinutes} 分钟。改期不会发送外部通知。`;$('#shoot-date').focus();$('#reschedule-form').scrollIntoView?.({block:'nearest'});}
let rescheduleChoice=null;
function canReschedule(s){return Boolean(s&&!s.hasRunHistory&&s.lockStatus==='unlocked'&&s.status!=='cancelled');}
function clearRescheduleChoices(){
 rescheduleChoice=null;
 $('#reschedule-choices').hidden=true;$('#reschedule-choice-list').replaceChildren();
}
function showRescheduleChoices(order,bindings,snapshot){
 const current={snapshot,orderId:order.id};
 rescheduleChoice=current;
 const panel=$('#reschedule-choices'),list=$('#reschedule-choice-list'),title=$('#reschedule-choice-title');
 title.textContent='请选择要改期的场次：'+order.name;
 list.replaceChildren(...[...bindings].sort((a,b)=>a.plannedStart.localeCompare(b.plannedStart)||a.id.localeCompare(b.id)).map(s=>{
  const li=row('li',`${local(s.plannedStart)} — ${local(s.plannedEnd)} · ${s.requestNames?.join('、')||s.id}`);
  if(!canReschedule(s)){li.append(row('small','此场有执行记录或被锁定，不能改期。'));return li;}
  const b=row('button','选这场');b.type='button';
  b.setAttribute?.('aria-label','选择 '+local(s.plannedStart)+' 场次 '+s.id);
  b.addEventListener('click',()=>{
   if(rescheduleChoice!==current)return;
   if(busy||pending){say('请先核对当前管理操作。');return;}
   if(pageDraftDirty||editing){say('请先处理未保存的页面编辑。');return;}
   const stillBound=snapshot.sessions.some(v=>v.id===s.id&&v.status==='confirmed'&&v.requestIds.includes(order.id));
   if(state!==snapshot||dailySnapshot!==snapshot||!stillBound||!canReschedule(state.sessions.find(v=>v.id===s.id&&v.requestIds.includes(order.id)))){
    clearRescheduleChoices();say('这组场次已变化，请从订单重新选择。');return;
   }
   openDailyEntry('reschedule','scheduleItem',s.id,snapshot);
  });
  li.append(b);return li;
 }));
 goWorkbench('schedule');panel.hidden=false;title.scrollIntoView?.({block:'start'});title.focus();
}
const dailyStatus={notStarted:'待开始',scheduled:'待开始',shooting:'拍摄中',blocked:'受阻',completed:'已完成',cancelled:'已取消',unknown:'事实待核对'};
function dailyEntry(text,action,type,id,snapshot,sourceFacts=null,primary=false){
 const button=row('button',text);button.type='button';button.className=primary?'daily-action daily-primary':'daily-action secondary';button.dataset.dailyAction=action;
 button.addEventListener('click',()=>openDailyEntry(action,type,id,snapshot,sourceFacts));return button;
}
// Navigation/selection only. Every submit remains in the original handler,
// with its preview, CAS, idempotency and unknown-result reconciliation intact.
function openDailyEntry(action,type,id,snapshot,sourceFacts){
 if(busy||pending){say('请先核对当前管理操作。');return;}
 if(snapshot!==state){say('作业已更新，当前编辑仍使用原版本；请先处理编辑并刷新，再选择快捷入口。');return;}
 const focus=id=>{
  const view={'order-panel':'orders','order-sample':'orders','proposal-panel':'schedule','reschedule-panel':'schedule','dynamic-panel':'schedule','dynamic-end':'schedule','actual-item':'field'}[id];
  if(view==='field'&&browserSession.enabled){goWorkbench('field',{scheduleItemId:session?.id});return;}
  if(view)goWorkbench(view);
  if(id==='proposal-panel')$('#schedule-proposal').open=true;
  if(id==='dynamic-panel'||id==='dynamic-end')$('#schedule-adjustment').open=true;
  $('#'+id)?.scrollIntoView?.({block:'start'});$('#'+id)?.focus?.();
 };
 let session=state.sessions.find(s=>s.id===id);const order=state.orderFacts.find(r=>r.id===id);
 if(type==='request'&&['reschedule','dayAdjustment','ownerField','selectActual','reconcile','viewRun'].includes(action)){
  const bindings=state.sessions.filter(s=>sourceFacts?.scheduleItemIds?.includes(s.id)&&s.requestIds.includes(id)&&s.status!=='cancelled');
  if(bindings.length!==1){
   if(action==='reschedule'&&order&&bindings.length>1){
    if(pageDraftDirty||editing){say('请先处理未保存的页面编辑。');return;}
    showRescheduleChoices(order,bindings,snapshot);say('此订单有多个绑定场次，请明确选择。');return;
   }
   if(action==='reschedule')clearRescheduleChoices();
   say('此订单没有唯一可选场次，请在下方明确选择并核对。');focus('reschedule-panel');return;
  }
  session=bindings[0];
 }
 // A shortcut must not quietly reuse the previous selection when its own
 // session is absent from the destination control (e.g. no longer confirmed).
 const choose=(key,message)=>{
  const choice=$('#'+key);
  if(!session||!Array.from(choice.options??choice.children).some(option=>option.value===session.id)){
   say(message);return false;
  }
  choice.value=session.id;rememberChoice(key);$('#'+key+'-notice').textContent='';return true;
 };
 if(action==='ownerField'&&browserSession.enabled){
  if(!session||session.status!=='confirmed'){say('该场次已不可选，请刷新核对。');return;}
  showView(true,session.id);return;
 }
 if(action==='proposal'){
  if(type!=='request'||!snapshot.dailyOperations?.readyUnscheduledOrders.some(r=>r.id===id)){say('此单已不在可排列表中，请刷新核对。');return;}
  proposalSourceOrderId=id;renderProposalContext(snapshot);focus('proposal-panel');return;
 }
 if(action==='duration'){
  const form=orderDurationForm(id);
  if(!form||$('#order-panel').hidden){say('未找到该订单的逐单时长表单，请刷新核对。');return;}
  if((orderDraftDirty&&(orderTask?.mode!=='duration'||orderTask.id!==id))||editingOrder||referenceFiles.length){say('请先保存或放弃当前订单编辑。');return;}
  goWorkbench('orders');$('#duration-editor').open=true;showOrderTask('duration',id,false);form.querySelector?.('input')?.focus();return;
 }
 if(action==='editOrder'||action==='sample'){
  if(pageDraftDirty||orderDraftDirty||editingOrder||referenceFiles.length){say('请先保存或放弃当前编辑。');return;}
  if($('#order-panel').hidden||!order?.editable||order.shootingSubtype==='细节'){say('该订单当前不可维护，请刷新核对。');return;}
  goWorkbench('orders');beginOrderEdit(order);showOrderTask(action==='sample'?'sample':'edit',id,action!=='sample');if(action==='sample')$('#order-sample').focus?.();return;
 }
 if(action==='reschedule'){
  if(pageDraftDirty||editing){say('请先处理未保存的页面编辑。');return;}
  if(canReschedule(session)){clearRescheduleChoices();beginReschedule(session);}
  else say('此场已有执行记录或被锁定，请先核对实际执行或当天动态调整。');
  focus('reschedule-panel');return;
 }
 if(action==='dayAdjustment'){
  if(pageDraftDirty||dayPreview){say('请先处理未保存的动态调整或页面编辑。');focus('dynamic-panel');return;}
  if(!choose('dynamic-item','该场次不在当天可调整列表中，未切换场次。'))return;
  selectDynamic();focus('dynamic-end');return;
 }
 if(['ownerField','selectActual','reconcile','viewRun'].includes(action)){
  if(choose('actual-item','该场次不在可登记列表中，未切换场次。'))focus('actual-item');return;
 }
 focus('identity');
}
let proposalSourceOrderId=null;
function renderProposalContext(snapshot){
 const status=$('#proposal-context');
 status.hidden=!proposalSourceOrderId;
 const source=snapshot?.dailyOperations?.readyUnscheduledOrders.find(r=>r.id===proposalSourceOrderId);
 status.textContent=!proposalSourceOrderId?'':source
  ?`来自订单：${source.name} · 期望 ${source.desiredDate||'未填'}。仅供核对，提案仍按下方日期范围生成。`
  :'来源订单已不在可排列表中。日期和已有提案未改，请先核对。';
}
function clearDailyView(){clearRescheduleChoices();$('#daily-summary').hidden=true;$('#daily-summary').replaceChildren();$('#daily-support-summary').replaceChildren();dailySnapshot=null;dailyExpanded.attention=false;dailyExpanded.ready=false;proposalSourceOrderId=null;renderProposalContext(null);$('#management-shell').dataset.authenticated='false';}
function renderDaily(snapshot){
 if(reschedulePreview&&(reschedulePreview.snapshot!==snapshot||snapshot.writeAdmission==='disabled'))clearReschedulePreview();
 if(rescheduleChoice&&rescheduleChoice.snapshot!==snapshot)clearRescheduleChoices();
 dailySnapshot=snapshot;
 renderProposalContext(snapshot);
 const daily=snapshot.dailyOperations;$('#daily-panel').hidden=!daily;
 $('#daily-insert').hidden=!daily||snapshot.principal.role!=='administrator'||snapshot.writeAdmission==='disabled';
 const summary=$('#daily-summary'),supporting=$('#daily-support-summary');
 summary.hidden=!daily;summary.replaceChildren();supporting.replaceChildren();
 if(!daily)return;
 $('#daily-date').textContent=daily.date+' · 北京时间';
 summary.dataset.hasBlocked=String(daily.summary.blocked>0);
 const metrics=[
  ['total','今日场次',daily.summary.total],
  ['completed','已完成',daily.summary.completed],
  ['shooting','拍摄中',daily.summary.shooting],
  ['pending','待开始',daily.summary.pending],
  ['blocked','受阻',daily.summary.blocked],
  ['last','预计最晚拍完',daily.summary.latestExpectedEnd?local(daily.summary.latestExpectedEnd).slice(11):'—'],
 ];
 for(const [key,label,value]of metrics){
  if(key==='blocked'&&!(value>0))continue;
  const stat=row('div','');stat.className='daily-stat';stat.dataset.metric=key;
  if(key==='shooting'&&value>0)stat.dataset.active='true';
  stat.append(row('strong',String(value)),row('span',label));
  (key==='last'?supporting:summary).append(stat);
 }
 function card(target,title,session){
  const out=$('#'+target);
  const expanded=out.children&&[...out.children].some(n=>n.dataset?.dailyDetails===session?.id&&n.open);
  out.replaceChildren(row('h3',title));
  const isHero=Boolean(session&&(daily.currentSession||daily.nextSession)?.id===session.id);
  out.className=isHero?'daily-hero':'';
  if(!session){out.append(row('p',title==='当前拍摄'?'没有唯一执行中场次，请查看待处理。':'暂无待开始场次。'));return;}
  const short=instant=>{const t=local(instant);return t.startsWith(daily.date+' ')?t.slice(11):t;};
  const name=row('strong',session.requestNames.join('、')||session.id);name.id=target+'-name';name.className='daily-card-name';
  const status=row('small',dailyStatus[session.runStatus]||'事实待核对');status.className='daily-card-status';status.dataset.runStatus=session.runStatus;
  const time=row('p',`计划 ${short(session.plannedStart)}–${short(session.plannedEnd)}`);time.className='daily-card-time';
  out.append(name,time,status);
  if(session.confirmedForecast)out.append(row('p','已确认预计结束 '+short(session.confirmedForecast.estimatedEnd)+'（不是实际完成）'));
  if(title==='下一场'&&session.orders.length)out.append(row('p',session.orders.every(o=>o.sampleStatus==='arrivedVerified')?'样品已核实':'样品尚未核实'));
  const details=row('details','');details.className='daily-card-details';details.dataset.dailyDetails=session.id;details.open=expanded;
  details.append(row('summary','场次详情与其他操作'),row('p',`原计划 ${local(session.plannedStart)} — ${local(session.plannedEnd)}；缓冲 ${session.bufferAfterMinutes??'未确定'} 分钟`));
  if(session.startedAt)details.append(row('p','实际开始 '+local(session.startedAt)+(session.elapsedMinutes!==null?` · 已过 ${session.elapsedMinutes} 分钟`:'')));
  if(session.completedAt)details.append(row('p','实际完成 '+local(session.completedAt)));
  if(title==='下一场'){
   details.append(row('p',session.orders.map(order=>`${shootingLabel(order.shootingSubtype)} · ${order.sampleStatus==='arrivedVerified'?'样品已核实':'样品尚未核实'}`).join('；')));
   details.append(row('p',`计划拍摄 ${Math.round((Date.parse(session.plannedEnd)-Date.parse(session.plannedStart))/60000)} 分钟`));
   if(daily.summary.gapToNextMinutes!==null)details.append(row('p',`与当前场的计划间隔 ${daily.summary.gapToNextMinutes} 分钟`));
  }
  const leadRef=isHero&&session.referenceImagesAvailable?session.referenceImages?.[0]:null;
  if(session.referenceImagesAvailable)details.append(referenceGallery(leadRef?session.referenceImages.slice(1):session.referenceImages,()=>token));
  if(snapshot.principal.role==='administrator'){
   const ownerPrimary=browserSession.enabled||title==='当前拍摄';
   const owner=dailyEntry('本人现场','ownerField','scheduleItem',session.id,snapshot,null,ownerPrimary);
   const actual=dailyEntry(title==='下一场'?'查看并开拍':'查看实际执行','selectActual','scheduleItem',session.id,snapshot,null,!ownerPrimary);
   owner.setAttribute?.('aria-describedby',name.id);
   actual.setAttribute?.('aria-describedby',name.id);
   out.append(ownerPrimary?owner:actual);
   if(!browserSession.enabled)details.append(ownerPrimary?actual:owner);
   details.append(dailyEntry('当天动态调整','dayAdjustment','scheduleItem',session.id,snapshot));
  }
  if(!session.hasRunHistory&&session.lockStatus==='unlocked')details.append(dailyEntry('改期','reschedule','scheduleItem',session.id,snapshot));
  out.append(details);
  if(leadRef){
   const figure=row('figure','');figure.className='daily-reference';figure.append(referenceGallery([leadRef],()=>token,false,{inline:true}),row('figcaption',leadRef.name));out.append(figure);
  }
 }
 card('daily-current','当前拍摄',daily.currentSession);card('daily-next','下一场',daily.nextSession);
 // Presentation only: keep API facts and ordering intact. Ready orders already
 // have their own list; counts below describe the rows currently displayed.
 const attention=daily.attentionQueue.filter(item=>item.code!=='UNSCHEDULED_READY');
 const visibleAttention=dailyExpanded.attention?attention:attention.slice(0,5);
 const visibleReady=dailyExpanded.ready?daily.readyUnscheduledOrders:daily.readyUnscheduledOrders.slice(0,5);
 for(const [key,total]of [['attention',attention.length],['ready',daily.readyUnscheduledOrders.length]]){
  const toggle=$('#daily-'+key+'-toggle');toggle.hidden=total<=5;toggle.textContent=dailyExpanded[key]?'收起':`展开全部（${total} 项）`;
  toggle.ariaExpanded=String(dailyExpanded[key]);
 }
 $('#daily-attention-title').textContent=`待处理 · ${visibleAttention.length}`;$('#daily-attention').replaceChildren();
 const actionLabels={ownerField:'本人现场',selectActual:'核对实际执行',reconcile:'核对执行事实',dayAdjustment:'当天动态调整',reschedule:'改期',editOrder:'订单维护',duration:'时长维护',proposal:'Proposal',viewState:'查看状态'};
 for(const item of visibleAttention){const line=row('li','');line.className=item.severity;line.dataset.attentionCode=item.code;
  const session=snapshot.sessions.find(session=>session.id===item.entityId),order=snapshot.orderFacts.find(order=>order.id===item.entityId);
  const name=session?.requestNames.join('、')||order?.name||(item.entityType==='system'?'工作台':'拍摄事实');
  const facts=item.sourceFacts;
  const sample={arrivedVerified:'样品已核实',inTransit:'样品运输中',unavailable:'样品不可用'};
  const evidence=facts.plannedEnd?`计划结束 ${local(facts.plannedEnd)}；${facts.runs.length?facts.runs.map(run=>dailyStatus[run.status]||'待核对').join('、'):'尚无实际执行记录'}`
   :facts.requestId?`期望 ${facts.desiredDate||'未填'} · ${sample[facts.sampleStatus]||'样品待核实'} · ${facts.duration?facts.duration.durationMs/60000+' 分钟':'时长待填'}`:item.reason;
  const severity=row('span',({critical:'阻塞',warning:'需核对',info:'提醒'})[item.severity]||'需核对');severity.className='daily-severity';
  line.append(severity,row('strong',name+' · '+item.summary),row('small',evidence));
   const action=item.code==='SAMPLE_NOT_READY'&&item.recommendedAction==='editOrder'&&order?.editable&&order.shootingSubtype!=='细节'?'sample':item.recommendedAction;
   line.append(dailyEntry(action==='sample'?'核对样品':actionLabels[action]||'查看记录',action,item.entityType,item.entityId,snapshot,item.sourceFacts));$('#daily-attention').append(line);
 }
 $('#daily-attention-empty').hidden=attention.length>0;
 $('#daily-ready-title').textContent=`可排但未排订单 · ${visibleReady.length}`;$('#daily-ready').replaceChildren();
 for(const order of visibleReady){const line=row('li','');line.append(row('strong',shootingLabel(order.name)),row('small',`${shootingLabel(order.shootingSubtype)} · 样品已核实 · ${order.duration.durationMs/60000} 分钟 · 期望 ${order.desiredDate||'未填'}`),dailyEntry('订单维护','editOrder','request',order.id,snapshot),dailyEntry('时长维护','duration','request',order.id,snapshot),dailyEntry('Proposal','proposal','request',order.id,snapshot));$('#daily-ready').append(line);}
 $('#daily-ready-empty').hidden=daily.readyUnscheduledOrders.length>0;
 $('#daily-sessions').replaceChildren(...daily.todaySessions.map(session=>row('p',`${local(session.plannedStart).slice(11)} — ${local(session.plannedEnd).slice(11)} · ${session.requestNames.join('、')||session.id} · ${dailyStatus[session.runStatus]||'待核对'}`)));
 $('#daily-observed').textContent=`读取于 ${local(daily.observedAt)}。实际开拍与完成只采用已记录的执行事实。`;
}
for(const key of ['attention','ready'])$('#daily-'+key+'-toggle').addEventListener('click',()=>{
 if(busy||pending||!dailySnapshot)return;
 dailyExpanded[key]=!dailyExpanded[key];renderDaily(dailySnapshot);syncBusy();
});
$('#daily-insert').addEventListener('click',()=>{
 if(busy||pending||!state||state!==dailySnapshot||$('#daily-insert').hidden||$('#order-panel').hidden){say('请先核对当前状态，再登记插单。');return;}
 if(pageDraftDirty||editingOrder||referenceFiles.length){say('请先处理手头的草稿，再登记插单。');return;}
 goWorkbench('orders');$('#order-editor').open=true;$('#order-form').scrollIntoView?.({block:'start'});$('#order-name').focus();
 say('先登记订单、核对样品并填写逐单时长；不会直接插入已确认的排程。');
});
function markScheduleTarget(id){
 for(const card of $('#sessions').children)if(card.dataset.scheduleItemId){
  card.dataset.selected=card.dataset.scheduleItemId===id?'true':'false';
 }
}
function renderSessions(snapshot){
 const list=$('#sessions'),today=snapshot.businessToday,groups=new Map();
 list.replaceChildren();
 for(const s of snapshot.sessions){
  const day=local(s.plannedStart).slice(0,10);
  if(!groups.has(day))groups.set(day,[]);
  groups.get(day).push(s);
 }
 const rank=day=>day===today?0:day>today?1:2;
 const days=[...groups.keys()].sort((a,b)=>rank(a)-rank(b)||(rank(a)===2?b.localeCompare(a):a.localeCompare(b)));
 if(!days.length){list.append(row('p','还没有已排场次。订单准备好后，可从订单进入排程提案。'));return;}
 for(const day of days){
  const label=row('h3',day===today?'今天 · '+day:day);label.className='schedule-day';list.append(label);
  for(const s of groups.get(day).sort((a,b)=>String(a.plannedStart).localeCompare(String(b.plannedStart))||a.id.localeCompare(b.id))){
   const e=row('article','');e.className='session';e.dataset.scheduleItemId=s.id;
   const start=local(s.plannedStart),end=local(s.plannedEnd);
   const time=row('p',start.startsWith(day+' ')?start.slice(11)+' — '+(end.startsWith(day+' ')?end.slice(11):end):start+' — '+end);time.className='schedule-time';
   const status=s.status==='cancelled'?'已取消':s.status==='confirmed'?(dailyStatus[s.runs?.[0]?.status]||(s.hasRunHistory?'已记录执行':'已确认')):'未确认';
   const tag=row('small',status+' · 拍后缓冲 '+(s.bufferAfterMinutes??'未确定')+' 分钟');tag.className='schedule-facts';
   e.append(time,row('strong',s.requestNames?.join('、')||'未命名拍摄'),tag);
   const b=row('button','调整时间');b.type='button';b.disabled=!canReschedule(s);b.dataset.locked=b.disabled?'yes':'';
   b.addEventListener('click',()=>{
    if(busy||pending||editing||state!==snapshot||dailySnapshot!==snapshot||!canReschedule(state.sessions.find(v=>v.id===s.id))){say('请先处理现有草稿或刷新场次，再选择改期。');return;}
    clearRescheduleChoices();beginReschedule(s);
   });
   if(b.disabled)e.append(row('small',s.status==='cancelled'?'已取消，不可改期。':s.hasRunHistory?'已有执行记录，不可改期。':'场次已锁定，不可改期。'));
   e.append(b);list.append(e);
  }
 }
 markScheduleTarget(editing?.id);
}
function render(){
 $('#management-shell').dataset.authenticated='true';
 $('#workspace').hidden=false;$('#login').hidden=true;$('#view-switch').hidden=false;$('#identity').textContent=`${state.principal.subjectId} · ${state.writeAdmission==='disabled'?'当前禁写':'可编辑'} · 北京时间`;
 $('#setup').hidden=state.resources.length>0||state.principal.role!=='administrator';
 const current=active();$('#config-state').textContent=current?'当前规则已生效。后续修改会保留历史版本。':'尚未设置工作日历。';
 $('#calendar-fields').disabled=state.principal.role!=='administrator'||!state.resources.length;
 const config=draftBase(); const cal=config.resourceCalendars[0];
 const rules=cal.rules||[];const rule=[...rules].reverse().find(r=>r.effectiveFrom<=state.businessToday)||rules[0];
 const windows=(rule?.weeklyWindows||cal.weeklyWindows||[]).filter(w=>w.weekday===1);
 $('#effective').value=rule?.effectiveFrom>state.businessToday?rule.effectiveFrom:state.businessToday;$('#effective').min=state.businessToday;
 $('#saturday').value=rule?.alternatingSaturday?'alternating':rule?.weeklyWindows.some(w=>w.weekday===6)?'weekly':'off';syncSaturday();
 if(rule?.alternatingSaturday)$('#anchor').value=rule.alternatingSaturday.workingAnchorDate;
 for(const [id,v] of [['am-start',windows[0]?.start],['am-end',windows[0]?.end],['pm-start',windows[1]?.start],['pm-end',windows[1]?.end]])if(v)$(`#${id}`).value=v;
 $('#exceptions').replaceChildren();cal.dateOverrides.forEach(exceptionRow);
 for(const [id,subtype] of durationFields(config)){const rule=config.durationFallbackRules.find(r=>r.shootingSubtype===subtype);$(`#${id}`).value=rule?rule.durationMs/60000:'';}
 const buffers=config.bufferRules.map(r=>r.bufferAfterMinutes);$('#buffer-minutes').value=new Set(buffers).size===1?buffers[0]:'';
 $('#requests').replaceChildren();for(const request of state.requests||[]){const form=document.createElement('form');form.dataset.requestId=request.id;form.append(row('strong',request.name));const label=row('label','预计拍摄分钟数'),input=document.createElement('input');input.type='number';input.min='1';input.max='1440';input.required=true;input.value=request.durationEstimateJson?JSON.parse(request.durationEstimateJson).durationMs/60000:'';label.append(input);form.append(label);const save=row('button','保存该单时长');save.type='submit';form.append(save);const cancel=row('button','放弃时长编辑');cancel.type='button';cancel.className='secondary';cancel.addEventListener('click',()=>{if(busy||pending)return;input.value=request.durationEstimateJson?JSON.parse(request.durationEstimateJson).durationMs/60000:'';orderDraftDirty=false;showOrderTask(null,null,false);$('#order-create').focus?.();});form.append(cancel);form.addEventListener('submit',e=>{e.preventDefault();work(async()=>{await mutation(`/api/v3/business/requests/${encodeURIComponent(request.id)}/duration`,{operationId:newId('DURATION'),requestId:request.id,expectedScheduleRevision:state.revisions.scheduleRevision,expectedProjectionRevision:state.revisions.projectionRevision,durationMinutes:Number(input.value)});orderDraftDirty=false;orderTask={mode:'result',id:request.id,expanded:true};await refresh();$('#order-worktitle').focus?.();say('逐单时长已保存，已有场次未移动。');});});$('#requests').append(form);}
 renderSessions(state);
 dayPreview=null;$('#dynamic-preview').hidden=true;renderSessionChoice('dynamic-item',state.sessions.filter(s=>s.status==='confirmed'&&local(s.plannedStart).slice(0,10)===state.businessToday),s=>s.requestNames?.join('、')||s.id);selectDynamic();
 $('#plan-from').value=state.businessToday;$('#plan-through').value=state.businessToday;
 const inactive=state.configs.filter(c=>!c.active&&!c.everActive);published=null;$('#saved-preview').hidden=true;
 $('#saved-version').replaceChildren(...inactive.map(c=>{const o=row('option',`保存于 ${local(c.publishedAt)} · ${c.configVersion.slice(-8)}`);o.value=c.configVersion;return o;}));$('#published').hidden=!inactive.length||state.principal.role!=='administrator';
 const firstView=workbenchView===null;
 renderOrderPanel();renderDaily(state);invalidate();goWorkbench(workbenchView??workbenchLocation(),{historyMode:'replace'});
 if(firstView&&workbenchView==='orders')openReviewedOrder();
 syncBusy();
}
// All user times are explicit Asia/Shanghai; host timezone is irrelevant.
function local(iso){if(!iso||!Number.isFinite(Date.parse(iso)))return '时间待核对';const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(iso)).map(v=>[v.type,v.value]));return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;}
async function enableStudioOwner(){
 const identity=state?.principal, shootingReview=$('#shooting-review-entry');
 if(!identity||identity.role!=='administrator'||!identity.resourceIds.includes('Jenn')){
  if(shootingReview)shootingReview.hidden=true;
  studioOwner?.clear();return;
 }
 if(studioOwner){studioOwner.enable();return;}
 try{
  const profile=await (await fetch('/api/client-profile',{cache:'no-store'})).json();
  if(identity!==state?.principal)return;
  if(shootingReview)shootingReview.hidden=!(browserSession.authenticated&&profile.studioShooting);
  if(!profile.studioCoordinationDecision)return;
  const {bindStudioOwner}=await import('./studio-owner.js?v=studio-coordination-r2');
  if(identity!==state?.principal)return;
  studioOwner=bindStudioOwner({api,work,local,refresh,orders:()=>state?.orderFacts||[],
    readyOrders:()=>state?.dailyOperations?.readyUnscheduledOrders||[]});studioOwner.enable();
 }catch{/* optional isolated feature; ordinary management is unaffected */}
}
async function refresh(){state=await api('/api/v3/business/state');pageDraftDirty=false;automaticDisplayed=state.revisions;clearReferenceImages();render();void enableStudioOwner();$('#auto-sync-state').textContent='排班已更新。';}
function previewBinding(){return {expectedProjectionRevision:state.revisions?.projectionRevision,baseConfigDigest:active()?.configDigest??null};}
function buildConfig(){const config=draftBase();if(![2,3].includes(config.schemaVersion))throw new Error('旧版日历需要迁移后再编辑。');const cal=config.resourceCalendars[0],effectiveFrom=$('#effective').value;
 if(effectiveFrom<state.businessToday)throw new Error('请选择今天或以后的生效日期。');
 const windows=[{start:$('#am-start').value,end:$('#am-end').value},{start:$('#pm-start').value,end:$('#pm-end').value}];
 const rules=cal.rules.filter(r=>r.effectiveFrom!==effectiveFrom);rules.push({effectiveFrom,weeklyWindows:($('#saturday').value==='weekly'?[1,2,3,4,5,6]:[1,2,3,4,5]).flatMap(weekday=>windows.map(w=>({weekday,...w}))),alternatingSaturday:$('#saturday').value==='alternating'?{workingAnchorDate:$('#anchor').value,windows}:null});cal.rules=rules;
 cal.dateOverrides=[...$('#exceptions').children].map(e=>e.values());
 for(const [id,subtype] of durationFields(config)){const value=$(`#${id}`).value;config.durationFallbackRules=config.durationFallbackRules.filter(r=>!(r.productionType==='平面'&&r.shootingSubtype===subtype));if(value!=='')config.durationFallbackRules.push({ruleId:`DURATION-${id}`,productionType:'平面',shootingSubtype:subtype,durationMs:Number(value)*60000});}
 const minutes=Number($('#buffer-minutes').value);if($('#buffer-minutes').value===''||!Number.isSafeInteger(minutes)||minutes<0||minutes>1440)throw new Error('请填写统一缓冲分钟数。');
 for(const rule of config.bufferRules)rule.bufferAfterMinutes=minutes;
 return config;
}
function syncSaturday(){$('#anchor-label').hidden=$('#saturday').value!=='alternating';$('#anchor').required=$('#saturday').value==='alternating';}
$('#saturday').addEventListener('change',syncSaturday);
$('#login').addEventListener('submit',e=>{e.preventDefault();work(async()=>{const entered=$('#token').value;$('#token').value='';await browserSession.init();if(browserSession.enabled){await browserSession.login(entered);token='';}else token=entered;await refresh();say('已读取工作安排。');});});
$('#logout').addEventListener('click',async()=>{const confirmed=!browserSession.enabled||await browserSession.logout();token='';state=null;studioOwner?.clear();clearDailyView();clearReferenceImages();$('#order-list').replaceChildren();if(!pending)resetOrderForm();orderTask=null;orderDraftDirty=false;syncOrderTask();$('#workspace').hidden=true;$('#login').hidden=false;$('#view-switch').hidden=true;showView(false);say(confirmed?'已退出。未确认操作和现场队列仍保留。':'本机已锁定；服务端退出待联网确认。现场队列仍保留。');});
$('#refresh').addEventListener('click',()=>work(refresh));
$('#register').addEventListener('click',()=>work(async()=>{if(!state.revisions)throw new Error('尚未建立初始化控制记录，不能在页面自动初始化。');await mutation('/api/v3/business/resources',{operationId:newId('RESOURCE'),expectedScheduleRevision:state.revisions.scheduleRevision,expectedProjectionRevision:state.revisions.projectionRevision,resource:state.initialResource});await refresh();say('已登记一个摄影师资源。');}));
$('#add-exception').addEventListener('click',()=>{pageDraftDirty=true;exceptionRow();invalidate();});$('#calendar-form').addEventListener('input',invalidate);
$('#calendar-form').addEventListener('submit',e=>{e.preventDefault();work(async()=>{preview=await api('/api/v3/business/config/preview',{configJson:buildConfig(),...previewBinding()});$('#preview').hidden=false;$('#preview-summary').textContent=preview.impact.ok?'未发现与现有场次冲突。保存会生成新版本，随后尝试生效。':messages[preview.impact.code]||`不能生效：${preview.impact.code}`;$('#conflicts').replaceChildren(...(preview.impact.conflicts||[]).map(c=>row('li',`${c.scheduleItemId}：不在新工作时段内`)));$('#publish').dataset.locked=preview.impact.ok?'':'yes';say('预览完成。');});});
async function activate(version,binding){if(!binding)throw new Error('请重新核对这份规则。');const config=state.configs.find(c=>c.configVersion===version);if(!config)throw new Error('请刷新并选择已保存配置。');const checked=await api('/api/v3/business/config/preview',{configJson:config.configJson,...binding});if(!checked.impact.ok)throw fail(checked.impact);await mutation('/api/v3/business/config/activate',{operationId:newId('ACTIVATE'),configVersion:version,expectedProjectionRevision:checked.expectedProjectionRevision});await refresh();say('新工作规则已生效。既有场次未被移动。');}
$('#publish').addEventListener('click',()=>work(async()=>{if(!preview?.impact.ok)throw new Error('请先完成无冲突预览。');const version=newId('calendar');const binding={expectedProjectionRevision:preview.expectedProjectionRevision,baseConfigDigest:preview.baseConfigDigest};await mutation('/api/v3/business/config/publish',{operationId:newId('PUBLISH'),configVersion:version,algorithmVersion:preview.configJson.schemaVersion===3?'deterministic-scheduler-v2':'deterministic-scheduler-v1',calendarCompilerVersion:`calendar-compiler-v${preview.configJson.schemaVersion}`,estimatePolicyVersion:'estimate-policy-v1',configJson:preview.configJson,configDigest:preview.configDigest});await refresh();published=version;$('#published').hidden=false;try{await activate(version,binding);}catch(e){say(`配置已保存，尚未生效。${e.message}`);}}));
$('#saved-version').addEventListener('change',()=>{published=null;$('#saved-preview').hidden=true;});
$('#inspect-saved').addEventListener('click',()=>work(async()=>{
 const selected=state.configs.find(c=>c.configVersion===$('#saved-version').value);if(!selected)throw new Error('请先选择待生效记录。');
 const checked=await api('/api/v3/business/config/preview',{configJson:selected.configJson,...previewBinding()});
 const c=selected.configJson,week=['','周一','周二','周三','周四','周五','周六','周日'];
 const windows=ws=>ws.map(w=>`${w.start}–${w.end}`).join('、')||'休息';
 $('#saved-details').textContent=`保存记录：${selected.configVersion}；时区：${c.businessTimeZone}。`+c.resourceCalendars.map(cal=>{
   const rules=cal.rules||[{effectiveFrom:'旧版每周规则',weeklyWindows:cal.weeklyWindows,alternatingSaturday:null}];
   return `资源 ${state.resources.find(r=>r.resource_id===cal.resourceId)?.v1_display_place||cal.resourceId}：`+rules.map(r=>`从 ${r.effectiveFrom} 起，`+[1,2,3,4,5,6,7].map(day=>`${week[day]} ${windows(r.weeklyWindows.filter(w=>w.weekday===day))}`).join('；')+(r.alternatingSaturday?`；周六按隔周规则替代，锚点 ${r.alternatingSaturday.workingAnchorDate}，上班时段 ${windows(r.alternatingSaturday.windows)}`:'')).join('。')+'。日期例外：'+(cal.dateOverrides.map(d=>d.date+' '+(d.status==='closed'?'休息':windows(d.windows))).join('；')||'无');
 }).join('。')+'。基准耗时：'+c.durationFallbackRules.map(r=>`${r.productionType||'全部类型'}/${shootingLabel(r.shootingSubtype)||'全部子类型'} ${r.durationMs/60000}分钟`).join('、')+'。拍后缓冲：'+c.bufferRules.map(r=>`${r.productionType||'全部类型'}/${shootingLabel(r.shootingSubtype)||'全部子类型'} ${r.bufferAfterMinutes}分钟`).join('、');
 $('#saved-record').textContent=JSON.stringify(c,null,2);
 $('#saved-conflicts').replaceChildren(...(checked.impact.conflicts||[]).map(c=>row('li',`冲突场次：${c.scheduleItemId}`)));if(!checked.impact.ok)$('#saved-conflicts').append(row('li',messages[checked.impact.code]||checked.impact.code));
 published=checked.impact.ok?selected.configVersion:null;publishedBinding={expectedProjectionRevision:checked.expectedProjectionRevision,baseConfigDigest:checked.baseConfigDigest};$('#activate').dataset.locked=published?'':'yes';$('#saved-preview').hidden=false;
}));
$('#activate').addEventListener('click',()=>work(async()=>{if(!published)throw new Error('请先核对待生效规则。');await activate(published,publishedBinding);}));
let reschedulePreview=null;
function clearReschedulePreview(){
 reschedulePreview=null;
 $('#reschedule-preview').hidden=true;$('#reschedule-confirm').dataset.locked='yes';$('#reschedule-confirm').disabled=true;
 $('#reschedule-preview-note').textContent='';
}
Object.assign(messages,{
 RESCHEDULE_OUTSIDE_WORK_WINDOW:'所选时段连同拍后缓冲不在该日工作时段内。',
 SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN:'与已有安排或缓冲冲突，或占用信息未确认。',
 RESCHEDULE_PAST_INTERVAL:'原场次或新时段已过，不能改期。',
 RESCHEDULE_ITEM_IMMUTABLE:'场次已锁定、已取消或有执行记录，不能改期。',
 RESCHEDULE_NO_CHANGE:'日期和时段与原安排相同。',
 RESCHEDULE_CONFIG_CONFLICT:'工作日历已变化，请刷新后重新预览。'
});
function rescheduleCommand(operationId){
 if(pending||!state||state!==dailySnapshot||state.writeAdmission==='disabled')throw new Error('请先处理待核对操作或刷新安排，再预览改期。');
 const config=active(),current=state.sessions.find(s=>s.id===editing?.id);
 if(!config||!canReschedule(current))throw new Error('请先选择可改期场次及有效日历。');
 const instant=id=>new Date(`${$('#shoot-date').value}T${$(id).value}:00+08:00`);
 const from=instant('#shoot-start'),to=instant('#shoot-end');
 if(!Number.isFinite(+from)||!Number.isFinite(+to)||from>=to)throw new Error('请填写日期，并让结束时间晚于开始时间。');
 return {operationId,scheduleItemId:current.id,resourceId:current.resourceId,plannedStart:from.toISOString(),plannedEnd:to.toISOString(),expectedScheduleRevision:state.revisions.scheduleRevision,expectedProjectionRevision:state.revisions.projectionRevision,configDigest:config.configDigest};
}
const reschedulePath=command=>`/api/v3/business/schedule-items/${encodeURIComponent(command.scheduleItemId)}/reschedule`;
for(const event of ['input','change'])$('#reschedule-form').addEventListener(event,()=>{
 if(!reschedulePreview)return;
 clearReschedulePreview();$('#reschedule-preview-note').textContent='时间已更改，旧预览失效。请重新预览后再确认。';
});
$('#reschedule-form').addEventListener('submit',e=>{e.preventDefault();work(async()=>{
 clearReschedulePreview();
 const snapshot=state,command=rescheduleCommand(newId('MOVE-PREVIEW'));
 const checked=await api(reschedulePath(command)+'/preview',command);
 if(state!==snapshot||JSON.stringify(rescheduleCommand(command.operationId))!==JSON.stringify(command))throw new Error('场次或所选时间已变化，请重新预览。');
 if(checked.before?.scheduleItemId!==command.scheduleItemId||checked.after?.scheduleItemId!==command.scheduleItemId||checked.after?.plannedStart!==command.plannedStart||checked.after?.plannedEnd!==command.plannedEnd)throw new Error('预览与所选场次不一致，未保存。');
 reschedulePreview={command,snapshot};
 $('#reschedule-preview-text').textContent=`原安排 ${local(checked.before.plannedStart)} — ${local(checked.before.plannedEnd)}；拟改为 ${local(checked.after.plannedStart)} — ${local(checked.after.plannedEnd)}；拍后缓冲 ${checked.after.bufferAfterMinutes} 分钟。尚未保存。`;
 const rangeText=value=>{
  const start=local(value.plannedStart),end=local(value.plannedEnd);
  return start+' — '+(start.slice(0,10)===end.slice(0,10)?end.slice(11):end);
 };
 const comparison=(title,value)=>{
  const box=row('div','');box.append(row('strong',title),row('p',value));return box;
 };
 $('#reschedule-preview-cards').replaceChildren(comparison('原安排',rangeText(checked.before)),comparison('拟改为',rangeText(checked.after)),comparison('拍后缓冲',checked.after.bufferAfterMinutes+' 分钟'));
 $('#reschedule-preview').hidden=false;$('#reschedule-confirm').dataset.locked='';
 say('预览通过；核对无误后再确认保存。');
 $('#reschedule-preview').scrollIntoView?.({block:'nearest'});
});});
$('#reschedule-confirm').addEventListener('click',()=>work(async()=>{
 const previous=reschedulePreview;
 if(!previous||previous.snapshot!==state||JSON.stringify(rescheduleCommand(previous.command.operationId))!==JSON.stringify(previous.command)){clearReschedulePreview();throw new Error('请先完成当前日期和时段的预览。');}
 const command={...previous.command,operationId:newId('MOVE')};
 clearReschedulePreview();
 await mutation(reschedulePath(command),command);
 $('#reschedule-form').hidden=true;editing=null;await refresh();say('改期已保存，未发送外部通知。');
}));
$('#cancel-edit').addEventListener('click',()=>{clearReschedulePreview();$('#reschedule-form').hidden=true;editing=null;markScheduleTarget(null);});
$('#reconcile').addEventListener('click',()=>work(async()=>{if(!pending)return;const result=await api(`/api/v3/business/operations/${encodeURIComponent(pending.id)}`);if(result.ok){const wasOrder=pending.path==='/api/v3/business/requests';savePending(null);if(wasOrder)resetOrderForm();await refresh();say('已找到原操作回执，请查看当前状态后继续。');}}));
$('#proposal-form').addEventListener('submit',e=>{e.preventDefault();work(async()=>{const start=new Date(`${$('#plan-from').value}T00:00:00+08:00`),end=new Date(`${$('#plan-through').value}T00:00:00+08:00`);end.setTime(end.getTime()+86400000);const earliest=Math.ceil((Date.now()+60_000)/60_000)*60_000;if(start.getTime()<earliest)start.setTime(earliest);if(start>=end)throw new Error('规划日期已经过去，请选择今天或以后的可用日期。');proposal=await mutation('/api/v3/business/proposals',{operationId:newId('PLAN'),planningWindowStart:start.toISOString(),planningWindowEnd:end.toISOString(),resourceScope:state.resources.map(r=>r.resource_id)});renderProposal();say('提案已生成，尚未采用。当日规划从当前时间后至少一分钟开始；保存时再次核对。');});});
function renderProposal(){const p=proposal.proposal;const out=$('#proposal');out.replaceChildren();const items=JSON.parse(p.proposedItemsJson),diagnostics=JSON.parse(p.diagnosticsJson);for(const i of items)out.append(row('p',`${i.requestId} · ${local(i.plannedStart)} — ${local(i.plannedEnd)}`));for(const d of diagnostics)out.append(row('p',`待处理：${d.code} ${d.requestId||''}`));if(!items.length)out.append(row('p','没有可采用场次，请完善任务资料或调整范围。'));
 const expired=items.some(i=>Date.parse(i.plannedStart)<=Date.now());if(expired)out.append(row('p','提案包含已过去的开始时间，不能采用，请重新生成。'));
 for(const [type,text]of [['accept','采用全部场次'],['reject','放弃这份提案']]){if(type==='accept'&&!items.length)continue;const b=row('button',text);b.type='button';if(type==='accept'&&expired){b.disabled=true;b.dataset.locked='yes';}b.addEventListener('click',()=>work(async()=>{if(type==='accept'&&items.some(i=>Date.parse(i.plannedStart)<=Date.now()))throw new Error(messages.SCHEDULE_PAST_INTERVAL);const result=await mutation(`/api/v3/proposals/${encodeURIComponent(p.proposalId)}/decisions`,{decisionId:newId('DECISION'),proposalId:p.proposalId,decisionType:type,selectedProposalItemIds:type==='accept'?items.map(i=>i.proposalItemId):null,decisionNote:null,reasonCode:type==='reject'?'HUMAN_REJECTED':null});const actual=result.receipt?.decisionType;const message=actual==='stale'?'提案已失效，未采用，请重新生成并核对。':['accept','partiallyAccept'].includes(actual)?'已采用。':actual==='reject'?'已放弃。':'回执状态无法确认，请读取原操作回执后继续。';out.replaceChildren(row('p',message));await refresh();say(message);}));out.append(b);}}
// Preserve semantic disabled state in addition to in-flight guards.
const baseSync=syncBusy;syncBusy=function(){baseSync();document.querySelectorAll('button[data-locked="yes"]').forEach(b=>b.disabled=true);};syncBusy();

function choiceKey(id){return `jso.choice.${JSON.stringify([state.principal.subjectId,[...state.principal.resourceIds].sort()])}.${id}`;}
function rememberChoice(id){try{sessionStorage.setItem(choiceKey(id),$('#'+id).value);}catch{}}
function renderSessionChoice(id,sessions,label){
 const select=$('#'+id),key=choiceKey(id);let selected='';
 if(select.dataset.owner===key)selected=select.value;
 else try{selected=sessionStorage.getItem(key)||'';}catch{}
 const valid=sessions.some(s=>s.id===selected),placeholder=row('option',selected&&!valid?'原场次已不适用，请重新选择':'请选择场次');placeholder.value='';
 select.replaceChildren(placeholder,...sessions.map(s=>{const o=row('option',label(s));o.value=s.id;return o;}));
 select.value=valid?selected:'';select.dataset.owner=key;
 $('#'+id+'-notice').textContent=selected&&!valid?'原先选择的场次已不在当前可操作范围，请重新选择后再操作。':'';
 rememberChoice(id);
}
for(const id of ['actual-item','dynamic-item'])$('#'+id).addEventListener('change',()=>{rememberChoice(id);$('#'+id+'-notice').textContent='';});
function renderOverflowFollowup(result,snapshot){
 const panel=$('#dynamic-next-steps'),list=$('#dynamic-relocate-list');
 const ids=new Set(result.preview.unresolved.filter(i=>i.code==='NO_ROOM_TODAY').map(i=>i.scheduleItemId));
 panel.hidden=result.preview.canApply||!ids.size;
 list.replaceChildren();
 if(panel.hidden)return;
 for(const id of ids){
  const s=snapshot.sessions.find(v=>v.id===id);
  if(!s)continue;
  const li=row('li',`${s.requestNames?.join('、')||'拍摄场次'} · 原计划 ${local(s.plannedStart)}`);
  if(!canReschedule(s)){li.append(row('small','当前不可改期，请核对现场或锁定状态。'));list.append(li);continue;}
  const b=row('button','去核对改期');b.type='button';
  b.addEventListener('click',()=>{
   if(busy||pending||dayPreview!==result||state!==snapshot||dailySnapshot!==snapshot||!canReschedule(state.sessions.find(v=>v.id===id))){
    say('场次或当天预览已变化，请重新预览核对。');return;
   }
   const card=[...$('#sessions').children].find(v=>v.dataset.scheduleItemId===id);
   if(!card){say('找不到原场次，请刷新核对。');return;}
   card.scrollIntoView?.({block:'start'});card.querySelector?.('button')?.focus();
  });
  li.append(b);list.append(li);
 }
}
function loadDynamic(){
 dayPreview=null;$('#dynamic-preview').hidden=true;
 const s=state?.sessions.find(s=>s.id===$('#dynamic-item').value);
 if(!s){$('#dynamic-facts').textContent='请先选择当天场次。';for(const id of ['dynamic-start','dynamic-end','dynamic-buffer'])$('#'+id).value='';return;}
 const forecast=s.confirmedForecast;
 const facts=(s.runs||[]).length?'已记录执行事实：'+s.runs.map(r=>`${({scheduled:'未开始',shooting:'拍摄中',blocked:'受阻',completed:'已完成',cancelled:'已取消'})[r.status]||r.status}；实际开始 ${r.startedAt?local(r.startedAt):'未记录'}；实际完成 ${r.completedAt?local(r.completedAt):'未记录'}`).join('。'):'尚无执行事实，不能把过期计划推定为已经结束。';
 $('#dynamic-facts').textContent=`原计划：${local(s.plannedStart)} — ${local(s.plannedEnd)}。`+(forecast?`已确认预计结束：${local(forecast.estimatedEnd)}（确认于 ${local(forecast.confirmedAt)}，不是实际完成）。`:'尚无已确认预计结束。')+facts;
 const useForecast=$('#dynamic-mode').value==='forecast';
 $('#dynamic-start').value=local(s.plannedStart).slice(11,16);
 $('#dynamic-end').value=useForecast?(forecast?local(forecast.estimatedEnd).slice(11,16):''):local(s.plannedEnd).slice(11,16);
 $('#dynamic-buffer').value=(useForecast?forecast?.bufferAfterMinutes:null)??s.bufferAfterMinutes??'';
}
$('#dynamic-mode').addEventListener('change',loadDynamic);
function selectDynamic(){const s=state?.sessions.find(s=>s.id===$('#dynamic-item').value);$('#dynamic-mode').value=s?.runs?.length?'forecast':'plan';loadDynamic();}
$('#dynamic-item').addEventListener('change',selectDynamic);
$('#dynamic-form').addEventListener('input',()=>{dayPreview=null;$('#dynamic-preview').hidden=true;});
$('#dynamic-form').addEventListener('submit',e=>{e.preventDefault();work(async()=>{
 const s=state.sessions.find(s=>s.id===$('#dynamic-item').value);if(!s)throw new Error('当天没有可选择的场次。');
 const mode=$('#dynamic-mode').value;const instant=id=>new Date(`${state.businessToday}T${$(id).value}:00+08:00`).toISOString();
 const input={scheduleItemId:s.id,resourceId:s.resourceId,mode,plannedStart:mode==='plan'?instant('#dynamic-start'):null,endAt:instant('#dynamic-end'),bufferAfterMinutes:Number($('#dynamic-buffer').value)};
 const result=await api('/api/v3/business/day-adjustment/preview',input);dayPreview=result;
 const p=result.preview;$('#dynamic-summary').textContent=p.canApply?'请核对以下整批调整。保存前会再次校验现场和版本。':'存在未解决项，整批不会保存。请调整输入或明确某日例外后重新预览。';
 $('#dynamic-changes').replaceChildren();if(p.forecast)$('#dynamic-changes').append(row('li',`Owner预计结束 ${local(p.forecast.estimatedEnd)}；不是实际完成记录。本场预计缓冲 ${p.forecast.bufferAfterMinutes} 分钟。`));
 for(const c of p.changes)$('#dynamic-changes').append(row('li',`${c.before.scheduleItemId}：${local(c.before.plannedStart)}–${local(c.before.plannedEnd)} → ${local(c.after.plannedStart)}–${local(c.after.plannedEnd)}；缓冲 ${c.after.bufferAfterMinutes} 分钟`));
 for(const issue of [...p.warnings,...p.unresolved])$('#dynamic-changes').append(row('li',`${issue.scheduleItemId||''} ${dynamicReason(issue.code)}`));
 renderOverflowFollowup(result,state);
 $('#dynamic-confirm').dataset.locked=p.canApply?'':'yes';$('#dynamic-preview').hidden=false;
 });});
const dynamicReason=code=>({PREDECESSOR_ORDER_CONFLICT:'不能越过原先前序场次，必须保持顺序。',FORECAST_OUTSIDE_DEFAULT_WINDOW:'现场估计越出默认工作窗口：请确认现场处理；不会据此批准加班。',ANCHOR_OUTSIDE_WORK_WINDOW:'本场无法完整落在工作时段内（含缓冲）。',NO_ROOM_TODAY:'当天无法容纳，未自动跨天或取消。',FIXED_SUCCESSOR_CONFLICT:'与已开始、锁定或其他不可移动后续安排冲突。',ANCHOR_FIXED_CONFLICT:'与固定占用冲突。',OTHER_RUN_END_UNKNOWN:'其他正在执行场次的结束时间未知。',UNKNOWN_OCCUPANCY:'占用信息不完整，不能确认。'}[code]||code);
$('#dynamic-confirm').addEventListener('click',()=>work(async()=>{if(!dayPreview?.preview.canApply)throw new Error('请先完成可行的预览。');await mutation('/api/v3/business/day-adjustment/apply',{operationId:newId('DAY'),input:dayPreview.preview.input,previewDigest:dayPreview.previewDigest});await refresh();say('整批调整已保存；实际事实未改写，未发送外部通知。');}));

function shootingLabel(value){return value==='产品3D主图'?'3D图':value;}
function durationFields(config){return [['duration-detail','细节'],['duration-model','模特'],['duration-scene','场景'],...(config.schemaVersion===3?[['duration-main3d','产品3D主图'],['duration-still-detail','细节图'],['duration-function','功能图']]:[])];}
let draftOperationId=newId('ORDER'),referenceFiles=[],referenceUploads=new Map();
function resetOrderDraft(){draftOperationId=newId('ORDER');referenceFiles=[];referenceUploads.clear();$('#reference-files').value='';$('#reference-selection').replaceChildren();}
function resetOrderForm(){resetOrderDraft();$('#order-form').reset();editingOrder=null;$('#order-references').disabled=false;$('#order-edit-state').textContent='新建订单';syncOrderCategory();}
function renderReferenceSelection(){const list=$('#reference-selection');list.replaceChildren();for(const file of referenceFiles)list.append(row('li',file.name+' · '+(referenceUploads.has(file)?'已上传，待订单关联':'待上传')));}
$('#reference-files').addEventListener('change',()=>{if(busy||pending||editingOrder)return;const files=mergeFiles(referenceFiles,Array.from($('#reference-files').files));const error=fileSelectionError(files.map(file=>({file,kind:'image'})));if(error){say(error);$('#reference-files').value='';return;}referenceFiles=files;renderReferenceSelection();});
async function uploadReferences(){
 for(const file of referenceFiles){if(referenceUploads.has(file))continue;
  const path='/api/v3/business/references?operationId='+encodeURIComponent(draftOperationId),init={method:'POST',headers:{...(browserSession.enabled?{}:{Authorization:'Bearer '+token}),'Content-Type':file.type,'X-File-Name':encodeURIComponent(file.name)},body:file};const response=await(browserSession.enabled?browserSession.request(path,init):fetch(path,init));
  const result=await response.json();if(!response.ok||!result.ok)throw new Error('参考图上传未完成：'+(result.code||'请重试')+'；订单尚未保存。');
  referenceUploads.set(file,result.upload.id);renderReferenceSelection();
 }
 return [...new Set(referenceFiles.map(f=>referenceUploads.get(f)))];
}

const orderFields={sku:'sku',name:'name',requestedBy:'requested',desiredDate:'date',aspectRatio:'ratio',sampleStatus:'sample',priority:'priority',lightingPreset:'light',reflectivity:'reflectivity',coreBriefSummary:'brief',note:'note'};
let orderTask=null,orderDraftDirty=false;
const orderDurationForm=id=>[...$('#requests').children].find(form=>form.dataset.requestId===id);
// A review link selects a visible order once. It never opens an editor,
// generates a proposal or submits a decision on behalf of the reviewer.
function openReviewedOrder(){
 const hash=globalThis.location?.hash;
 if(!hash?.startsWith('#shooting-order=')||$('#order-panel').hidden)return;
 const order=state.orderFacts?.find(r=>hash==='#shooting-order='+encodeURIComponent(r.id));
 if(!order){say('未找到这笔已登记工单，请核对账号和订单队列。');return;}
 showOrderTask('review',order.id);
}
function showOrderTask(mode,id=null,moveFocus=true){
 orderTask=mode?{mode,id,expanded:true}:null;
 syncOrderTask();
 if(moveFocus)$('#order-worktitle').focus?.();
}
function expandOrderTask(expanded){
 if(!orderTask)return;
 orderTask.expanded=expanded;syncOrderTask();
 if(expanded)$('#order-worktitle').focus?.();else $('#order-resume').focus?.();
}
function syncOrderTask(){
 const {mode,id,expanded}=orderTask||{};
 const order=state?.orderFacts?.find(r=>r.id===id);
 const panel=$('#order-panel');panel.dataset.orderTask=expanded?'open':'';
 $('#order-back').hidden=!expanded;$('#order-resume').hidden=!mode||expanded;
 $('#order-resume').textContent='返回'+(order?.name?'「'+order.name+'」':'当前订单');
 $('#order-worktitle').textContent=mode==='new'?'登记订单':shootingLabel(order?.name)||'订单处理';
 $('#order-editor').hidden=!['edit','sample','new'].includes(mode);
 $('#duration-editor').hidden=mode!=='duration';
 for(const form of $('#requests').children)form.hidden=mode!=='duration'||form.dataset.requestId!==id;
 $('#order-workhint').textContent=mode==='duration'?'仅修改这单的预计拍摄时间。':mode==='sample'?'核实这单的样品后明确保存。':mode==='edit'?'修改这一单，不影响其他订单。':mode==='new'?'填写拍摄需求和样品状态。':mode==='result'?'已保存。接下来按这单当前状态处理。':'从队列选一单处理，或登记新订单。';
 const next=$('#order-next-action');next.replaceChildren();
 if(mode==='review')$('#order-workhint').textContent=order?'来自申请审核 · 工单 '+order.id:'请刷新核对工单状态。';
 if((mode==='result'||mode==='review')&&order){
  const status=orderStage(order);
  const item=orderStages[status];
  next.append(row('p','当前阶段：'+item[0]));
  if(item[1]&&order.editable&&order.shootingSubtype!=='细节')next.append(dailyEntry(item[2],item[1],'request',id,state));
 }
}
const orderStages={sample:['样品待核实','sample','核对样品'],duration:['时长待填','duration','填写时长'],ready:['可安排','proposal','查看排程提案'],check:['待核对','editOrder','核对订单'],scheduled:['已排'],history:['已结束或取消']};
const orderMissing=id=>state.dailyOperations?.attentionQueue.some(i=>i.code==='DURATION_MISSING'&&i.entityId===id);
function orderStage(r){
 if(r.lifecycle!=='open')return 'history';
 if(state.sessions.some(s=>s.status==='confirmed'&&s.requestIds.includes(r.id)))return 'scheduled';
 if(r.submission.sampleStatus!=='arrivedVerified')return 'sample';
 if(orderMissing(r.id))return 'duration';
 return state.dailyOperations?.readyUnscheduledOrders.some(x=>x.id===r.id)?'ready':'check';
}
function beginOrderEdit(r){$('#order-editor').open=true;editingOrder=r.id;resetOrderDraft();$('#order-references').disabled=true;const v=r.submission;for(const [key,id]of Object.entries(orderFields))$('#order-'+id).value=v[key]??'';$('#order-category').value=v.kind;$('#order-subtype').value=v.shootingSubtype;$('#order-count').value=v.deliverables.count;$('#order-edit-state').textContent='维护：'+r.name;syncOrderCategory();}
function renderOrderPanel(){
 const panel=$('#order-panel'),queue=$('#order-list');
 panel.hidden=state.protocolVersion!==3||state.principal.role!=='administrator';
 const facts=state.orderFacts||[],filter=$('#order-filter').value||'all';
 const stage=$('#order-stage').value||'all';
 const visible=facts.filter(r=>(stage==='all'||orderStage(r)===stage)&&(filter==='all'||(filter==='静物'?r.kind==='静物':r.shootingSubtype===filter)));
 $('#order-counts').textContent=`显示 ${visible.length} / ${facts.length} 单`;
 queue.replaceChildren();
 if(!visible.length)queue.append(row('p','没有符合当前筛选的订单，可调整筛选或登记订单。'));
 for(const [key,[label,action,buttonLabel]] of Object.entries(orderStages)){
  const rows=visible.filter(r=>orderStage(r)===key);if(!rows.length)continue;
  const lane=row('div','');lane.className='order-lane';lane.dataset.orderStage=key;
  lane.append(row('h3',label+' · '+rows.length));
  for(const r of rows){
   const line=row('div','');line.className='order-row';line.dataset.orderId=r.id;
   const subtype=r.shootingSubtype==='细节'?'历史细节（未细分）':shootingLabel(r.shootingSubtype);
   const heading=row('div','');heading.className='order-row-title';heading.append(row('strong',shootingLabel(r.name)),row('small',subtype+' · 期望 '+(r.submission.desiredDate||'未填')));
   const facts=row('div','');facts.className='order-row-facts';facts.append(row('span',({arrivedVerified:'样品已核实',inTransit:'样品运输中',unavailable:'样品不可用'})[r.submission.sampleStatus]||'样品待核实'));
   if(orderMissing(r.id))facts.append(row('small','需填写拍摄时长'));
   const actions=row('div','');actions.className='order-row-actions';line.append(heading,facts,actions);
   if(action&&r.editable&&r.shootingSubtype!=='细节')actions.append(dailyEntry(buttonLabel,action,'request',r.id,state));
   if(key==='sample'&&orderMissing(r.id)){
    actions.append(dailyEntry('填写时长','duration','request',r.id,state));
   }
   if(r.editable&&r.shootingSubtype!=='细节'&&key!=='duration'&&!(key==='sample'&&orderMissing(r.id))&&orderDurationForm(r.id))actions.append(dailyEntry('时长维护','duration','request',r.id,state));
   if(key==='scheduled'){
    const bindings=state.sessions.filter(s=>s.status==='confirmed'&&s.requestIds.includes(r.id));
    if(bindings.some(canReschedule))actions.append(dailyEntry('改期','reschedule','request',r.id,state,{scheduleItemIds:bindings.map(s=>s.id)}));
   }
   const detail=row('details','');detail.className='order-row-detail';detail.append(row('summary','订单详情'+(r.references?.length?' · '+r.references.length+' 张参考':'')));
   if(r.submission.coreBriefSummary)detail.append(row('p',r.submission.coreBriefSummary));
   if(r.submission.note&&r.submission.note!==r.submission.coreBriefSummary)detail.append(row('p',r.submission.note));
   if(r.references?.length)detail.append(referenceGallery(r.references,()=>token));
   if(r.submission.coreBriefSummary||r.submission.note||r.references?.length)line.append(detail);
   lane.append(line);
  }
  queue.append(lane);
 }
 syncOrderTask();
 renderSessionChoice('actual-item',state.sessions.filter(s=>s.status==='confirmed'),s=>`${s.requestNames?.join('、')||s.id} · ${local(s.plannedStart)} · ${s.runs?.[0]?.status||'未开始'}`);
}
function syncOrderCategory(){$('#order-subtype-label').hidden=$('#order-category').value!=='静物';}
$('#order-category').addEventListener('change',syncOrderCategory);
$('#order-filter').addEventListener('change',renderOrderPanel);
$('#order-stage').addEventListener('change',renderOrderPanel);
$('#order-create').addEventListener('click',()=>{
 if(busy||pending)return;
 if(pageDraftDirty||orderDraftDirty||editingOrder||referenceFiles.length){say('请先保存或放弃当前编辑，再登记订单。');return;}
 resetOrderForm();$('#order-editor').open=true;showOrderTask('new');
});
$('#order-back').addEventListener('click',()=>expandOrderTask(false));
$('#order-resume').addEventListener('click',()=>expandOrderTask(true));
$('#order-new').addEventListener('click',()=>{if(busy||pending)return;resetOrderForm();orderDraftDirty=false;showOrderTask(null,null,false);$('#order-create').focus?.();});
for(const selector of ['#order-form','#requests'])for(const event of ['input','change'])$(selector).addEventListener(event,()=>{orderDraftDirty=true;});
$('#order-form').addEventListener('submit',e=>{e.preventDefault();work(async()=>{
 const category=$('#order-category').value;const submission={schemaVersion:3,operationId:editingOrder?newId('ORDER'):draftOperationId,productionType:'平面',kind:category,shootingSubtype:category==='静物'?$('#order-subtype').value:category,deliverables:{type:'flat',count:Number($('#order-count').value)},uploadIds:[]};
 for(const [key,id]of Object.entries(orderFields))submission[key]=$('#order-'+id).value;
 if(!editingOrder)submission.uploadIds=await uploadReferences();
 const command={submission,expectedScheduleRevision:state.revisions.scheduleRevision,expectedProjectionRevision:state.revisions.projectionRevision,...(editingOrder?{requestId:editingOrder}:{})};
 const saved=await mutation(editingOrder?'/api/v3/business/requests/edit':'/api/v3/business/requests',command);
 const requestId=editingOrder||saved.requestId;resetOrderForm();orderDraftDirty=false;orderTask={mode:'result',id:requestId,expanded:true};await refresh();$('#order-worktitle').focus?.();
 const ready=state.dailyOperations?.readyUnscheduledOrders.some(r=>r.id===requestId);
 const issues=state.dailyOperations?.attentionQueue.filter(i=>i.entityId===requestId).map(i=>i.code)||[];
 const next=issues.includes('SAMPLE_NOT_READY')?'样品待核实':issues.includes('DURATION_MISSING')?'时长待填':ready?'可安排':'待核对';
 say(`订单已保存：「${submission.name}」。下一步：${next}。`);
});});
async function actualEvent(eventType){const s=state.sessions.find(s=>s.id===$('#actual-item').value);if(!s)throw new Error('请选择已确认场次。');const run=s.runs?.[0];await mutation('/api/v3/business/run-events',{eventId:newId('ACTUAL'),runId:run?.id||newId('RUN'),scheduleItemId:s.id,eventType,expectedRunRevision:run?.runRevision??0});await refresh();say(eventType==='start'?'已按当前时间记录实际开拍。':'已按当前时间记录实际完成。');}
$('#actual-start').addEventListener('click',()=>work(()=>actualEvent('start')));
$('#actual-complete').addEventListener('click',()=>work(()=>actualEvent('complete')));

// Existing authenticated snapshot, with one bounded read. Preserve drafts and
// their original CAS base; never silently rebase an unsaved form onto new facts.
let automaticRead=false,automaticTimer=null,automaticController=null,automaticDisplayed=null;
async function refreshScheduleAutomatically(){
 if(automaticRead||(!token&&!browserSession.authenticated)||!state||busy||pending||document.hidden)return;
 const original=state,identityToken=token;automaticRead=true;
 const controller=automaticController=new AbortController(),deadline=window.setTimeout(()=>controller.abort(),10000);
 try{const next=await api('/api/v3/business/state',undefined,controller.signal);
  if(token!==identityToken||state!==original||busy||pending)return;
  const keys=['scheduleRevision','projectionRevision'],displayed=automaticDisplayed||state.revisions;
  const draft=pageDraftDirty||orderDraftDirty||editingOrder||editing||dayPreview||preview||proposal||published||referenceFiles.length;
  if(keys.some(k=>next.revisions?.[k]<displayed?.[k]))return;
  if(keys.every(k=>next.revisions?.[k]===displayed?.[k])){
   const sameBase=keys.every(k=>next.revisions?.[k]===state.revisions?.[k])&&next.businessToday===state.businessToday;
   if(!sameBase&&!draft){state=next;render();$('#auto-sync-state').textContent='今日作业已更新。';}
   else if(sameBase){state.dailyOperations=next.dailyOperations;state.writeAdmission=next.writeAdmission;renderDaily(state);$('#auto-sync-state').textContent='排班已核对，当前安排没有变化。';}
   else{renderDaily(next);$('#auto-sync-state').textContent='排班已更新；未保存的编辑已保留，请刷新后重新核对。';}
   syncBusy();return;
  }
  automaticDisplayed=next.revisions;
  if(draft){renderSessions(next);renderDaily(next);syncBusy();$('#auto-sync-state').textContent='排班已更新；未保存的编辑已保留，请刷新后重新核对。';}
  else{state=next;render();$('#auto-sync-state').textContent='排班已自动更新。';}
 }catch{if(token===identityToken&&state===original&&!busy&&!pending)$('#auto-sync-state').textContent='暂未更新，当前显示为最近读取的安排。';}
 finally{window.clearTimeout(deadline);if(automaticController===controller)automaticController=null;automaticRead=false;}
}
function trackPageDraft({target}){
 // Queue filters do not edit business state. Order drafts have their own guard.
 if(target===$('#order-filter')||target===$('#order-stage')||target===$('#field-motion-scan')||target.closest?.('#order-form, #requests'))return;
 if(target.closest?.('#workspace'))pageDraftDirty=true;
}
if(typeof window!=='undefined'){
 const start=()=>{if(automaticTimer===null)automaticTimer=window.setInterval(()=>{void refreshScheduleAutomatically();},5000);};
 document.addEventListener('input',trackPageDraft);
 document.addEventListener('change',trackPageDraft);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshScheduleAutomatically();});
 window.addEventListener('focus',()=>{void refreshScheduleAutomatically();});
 window.addEventListener('pagehide',()=>{window.clearInterval(automaticTimer);automaticTimer=null;automaticController?.abort();});
 window.addEventListener('pageshow',start);start();
}

const WORKBENCH={
 today:['今日工作台','现在在拍什么，接下来做什么。','view-manage'],
 orders:['订单','登记需求、核对样品、填写拍摄时长。','view-orders'],
 schedule:['排程','查看已排场次，预览提案和改期。','view-schedule'],
 field:['本人现场','只记录现场动作和核对执行事实。','view-field'],
 settings:['工作室设置','维护工作日历、默认时长和缓冲。','view-settings']
};
let workbenchView=null,fieldWasActive=false;
function workbenchLocation(){
 const loc=globalThis.location,match=/^\/manage\/([a-z]+)\/?$/.exec(loc?.pathname||'');
 return match&&Object.hasOwn(WORKBENCH,match[1])?match[1]:loc?.hash==='#field'?'field':'today';
}
// The field's authenticated selection is the only source for these shortcuts.
let fieldDaily=null, fieldBriefSnapshot=null, fieldBriefId=null, forecastReturnId=null;
function showFieldDaily(detail){
 fieldDaily=detail;
 const hint=$('#field-shot-brief'),box=$('#field-shot-content'),shortcuts=$('#field-daily-shortcuts');
 if(!hint||!box||!shortcuts)return;
 const id=detail?.id, session=id?state?.sessions.find(s=>s.id===id&&s.status==='confirmed'):null;
 if(fieldBriefSnapshot!==state||fieldBriefId!==session?.id){
  if(fieldBriefId!==session?.id)hint.open=false;
  fieldBriefSnapshot=state;fieldBriefId=session?.id;box.replaceChildren();
  for(const rid of session?.requestIds??[]){
   const item=(state.orderFacts??[]).find(order=>order.id===rid);
   if(!item)continue;
   const section=row('section','');section.append(row('h3',item.name));
   const brief=item.submission?.coreBriefSummary,note=item.submission?.note;
   section.append(row('p',brief||'这单暂无拍摄简述。'));
   if(note)section.append(row('p',note));
   if(item.references?.length)section.append(referenceGallery(item.references,()=>token));
   box.append(section);
  }
  hint.hidden=!session||!box.children.length;
 }
 const forecast=$('#field-forecast-shortcut'),next=$('#field-next-shortcut');
 forecast.hidden=!detail?.forecast;next.hidden=!detail?.nextId;
 shortcuts.hidden=forecast.hidden&&next.hidden;
}
if(typeof window!=='undefined'){
 window.addEventListener('jso-field-daily-selection',event=>showFieldDaily(event.detail));
 $('#field-next-shortcut')?.addEventListener('click',()=>{
  if(busy||pending||workbenchView!=='field'||!fieldDaily?.nextId)return;
  goWorkbench('field',{scheduleItemId:fieldDaily.nextId,focusHeading:true});
 });
 const panel=$('#dynamic-panel'),back=row('button','回到原场次');
 back.type='button';back.className='secondary';back.id='dynamic-return-field';back.hidden=true;panel?.append(back);
 back.addEventListener('click',()=>{
  if(busy||pending||!forecastReturnId)return;
  const id=forecastReturnId;forecastReturnId=null;back.hidden=true;dayPreview=null;$('#dynamic-preview').hidden=true;
  goWorkbench('field',{scheduleItemId:id,focusHeading:true});
 });
 $('#field-forecast-shortcut')?.addEventListener('click',async()=>{
  const id=fieldDaily?.id;
  if(busy||pending||workbenchView!=='field'||!id||!fieldDaily?.forecast)return;
  const message=$('#live-message');
  if(pageDraftDirty||orderDraftDirty||editingOrder||referenceFiles.length){
   message.textContent='请先保存或放弃工作安排中的草稿，再报预计结束。';return;
  }
  await work(async()=>{
   try{
    await refresh();
    if(workbenchView!=='field'||fieldDaily?.id!==id)return;
    const s=state.sessions.find(item=>item.id===id&&item.status==='confirmed'&&local(item.plannedStart).slice(0,10)===state.businessToday);
    if(!s||s.runs?.length!==1||!['shooting','blocked'].includes(s.runs[0].status))throw Error('还未核实这场已开拍，请联网刷新现场后再试。');
    if(state.writeAdmission==='disabled'||state.principal.role!=='administrator')throw Error('当前身份或状态不能报预计结束。');
    forecastReturnId=id;back.hidden=false;
    $('#schedule-adjustment').open=true;goWorkbench('schedule');
    $('#dynamic-item').value=id;$('#dynamic-mode').value='forecast';loadDynamic();
    $('#dynamic-end').focus();
   }catch(error){message.textContent=error.message;throw error;}
  });
 });
}
function goWorkbench(view,{historyMode='push',focusHeading=false,scheduleItemId}={}){
 if(!Object.hasOwn(WORKBENCH,view))view='today';
 const liveField=Boolean(state&&view==='field'&&browserSession.enabled);
 $('#management-view').hidden=liveField;$('#owner-field').hidden=!liveField;
 for(const name of ['today','orders','schedule','settings'])$('#workbench-'+name).hidden=view!==name;
 $('#workbench-legacy-field').hidden=view!=='field'||liveField||state?.principal.role!=='administrator';
 const [title,description]=WORKBENCH[view];
 $('#workbench-title').textContent=title;$('#workbench-description').textContent=description;
 for(const [name,[,,id]] of Object.entries(WORKBENCH)){
  const link=$('#'+id);link.setAttribute?.('aria-current',view===name?'page':'false');
 }
 if(typeof window!=='undefined'&&typeof window.dispatchEvent==='function'&&(liveField!==fieldWasActive||liveField&&scheduleItemId)){
  window.dispatchEvent(new CustomEvent('jso-field-view',{detail:{active:liveField,...(liveField&&scheduleItemId?{scheduleItemId}:{})}}));
 }
 fieldWasActive=liveField;workbenchView=view;
 if(typeof window!=='undefined'&&typeof document.title==='string')document.title=title+' · Jenn 摄影棚';
 const loc=globalThis.location,api=globalThis.history,path='/manage/'+view;
 if(state&&api&&loc&&loc.pathname!==path&&historyMode!=='none')api[historyMode==='replace'?'replaceState':'pushState'](null,'',path);
 if(focusHeading){$('#workbench-title').focus();window?.scrollTo?.({top:0});}
}
function showView(field,scheduleItemId){goWorkbench(field?'field':'today',{scheduleItemId});}
for(const [view,[,,id]] of Object.entries(WORKBENCH))$('#'+id).addEventListener('click',event=>{
 if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button>0)return;
 event.preventDefault();
 if(view==='field'&&(pending||busy)){say('请先核对当前管理操作。');return;}
 goWorkbench(view,{focusHeading:typeof window!=='undefined'});
});
if(typeof window!=='undefined'){
 window.addEventListener('popstate',()=>goWorkbench(workbenchLocation(),{historyMode:'none',focusHeading:true}));
 window.addEventListener('jso-session-changed',()=>{
  if(browserSession.enabled&&!browserSession.authenticated){clearReferenceImages();state=null;studioOwner?.clear();clearDailyView();$('#workspace').hidden=true;$('#login').hidden=false;$('#view-switch').hidden=true;goWorkbench(workbenchLocation(),{historyMode:'none'});}
 });
 (async()=>{try{await browserSession.init();if(browserSession.enabled){$('#login-policy').textContent='凭据仅用于换取安全会话，不保存在浏览器存储中。会话过期或服务重启后需重新登录；本人现场原记录保留。';await import('./kiosk-online-v3.js?v=studio-workbench-r6-monochrome');if(browserSession.authenticated)await refresh();}}catch{say('会话暂未恢复，请联网后重新登录；未确认记录仍保留。');}})();
}
