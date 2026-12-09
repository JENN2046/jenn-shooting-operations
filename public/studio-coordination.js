const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const bj=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const isoDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const hour=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const days=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const cnDigits='零一二三四五六七八九';
function cnNumber(value){
  if(!value)return NaN;
  if(/^\d+$/.test(value))return +value;
  if(value==='两')return 2;
  if(value.length===1&&cnDigits.includes(value))return cnDigits.indexOf(value);
  const parts=value.split('十');
  if(parts.length===2){const [h,l]=parts;return (h?cnDigits.indexOf(h):1)*10+(l?cnDigits.indexOf(l):0);}
  return NaN;
}
export function parseStudioQuestion(text,today,defaults={}) {
  const date=text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0]||
    (/后天/.test(text)?days(today,2):/明天|明早/.test(text)?days(today,1):/今天|今日|今早/.test(text)?today:null);
  const band=/下午/.test(text)?'afternoon':/上午|早上|明早|今早/.test(text)?'morning':/晚上|晚间/.test(text)?'evening':null;
  const match=text.match(/([0-9]{1,3}|[零一二三四五六七八九十两]{1,3})\s*(分钟|分(?:钟)?\b|个?小时)/);
  const duration=/半\s*(?:个)?小时/.test(text)?30:match?cnNumber(match[1])*(match[2].includes('小时')?60:1):null;
  return {date:date||defaults.date,band:band||defaults.band||'any',duration:duration??defaults.duration};
}
export function bindStudioPanel({getDate=()=>isoDay.format(new Date())}={}) {
  const panel=document.getElementById('studio-panel'), form=panel.querySelector('form');
  const input=form.elements.question, submit=form.querySelector('button');
  input.addEventListener('keydown',event=>{
    // Enter used to query from the single-line field. Keep it, without interrupting IME composition.
    if(event.key!=='Enter'||event.shiftKey||event.altKey||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(!event.repeat&&!submit.disabled)form.requestSubmit();
  });
  const log=panel.querySelector('.studio-thread'), status=panel.querySelector('.studio-status');
  const options=panel.querySelector('.studio-options'), jump=document.getElementById('studio-jump');
  const feed=panel.querySelector('.studio-feed');
  for(const example of panel.querySelectorAll('.studio-example')){
    example.addEventListener('click',()=>{
      input.value=example.dataset.example;
      input.focus({preventScroll:true});
    });
  }
  jump?.addEventListener('click',()=>{
    panel.scrollIntoView?.({block:'nearest'});
    if(!panel.querySelector('.studio-discovery').hidden)input.focus();
    else panel.querySelector('h2').focus();
  });
  let context={},epoch=0,controller;
  const wipeEstimate=()=>{epoch++;controller?.abort();context={};log.replaceChildren();options.replaceChildren();status.textContent='';input.value='';submit.disabled=false;};
  const handoff=bindHandoff(panel,wipeEstimate);
  const follow=()=>{if(feed)feed.scrollTop=feed.scrollHeight;};
  const append=(text,who)=>{
    const p=node('p',text);if(who==='user')p.className='studio-user';
    log.append(p);while(log.children.length>10)log.firstChild.remove();follow();
  };
  const clear=wipeEstimate;
  const showLatestOptions=()=>{
    if(feed)feed.scrollTop+=Math.max(0,options.getBoundingClientRect().bottom-feed.getBoundingClientRect().bottom+6);
  };
  function resultButton(label){
    const button=node('button',label);button.type='button';button.className='secondary-button';return button;
  }
  function showAlternatives(searched){
    const card=node('section');card.className='studio-slot studio-slot-empty';
    card.append(node('strong','这段时间放不下'),node('p','拍摄和拍后缓冲都要留出时间。'));
    const actions=node('div');actions.className='studio-retry-actions';
    const date=resultButton('换一天'), shorter=resultButton('缩短时长');
    const editor=node('form');editor.className='studio-retry';editor.hidden=true;
    const label=node('label'),caption=node('span'),field=node('input'),retry=node('button','重新查询');
    field.required=true;label.append(caption,field);retry.type='submit';editor.append(label,retry);
    const end=days(getDate(),31);
    let changeDay=true;
    function edit(day){
      changeDay=day;
      caption.textContent=day?'改查哪天（北京时间）':'拍摄时长（分钟）';
      field.type=day?'date':'number';
      field.min=day?getDate():'5';field.max=day?end:String(searched.duration-1);
      field.value=day?(searched.date<end?days(searched.date,1):days(searched.date,-1)):String(Math.max(5,searched.duration-15));
      editor.hidden=false;showLatestOptions();field.focus({preventScroll:true});
    }
    date.addEventListener('click',()=>edit(true));
    shorter.addEventListener('click',()=>edit(false));
    editor.addEventListener('submit',event=>{
      event.preventDefault();
      if(!editor.reportValidity()||submit.disabled)return;
      const band={morning:'上午',afternoon:'下午',evening:'晚上'}[searched.band]||'';
      input.value=(changeDay?field.value:searched.date)+' '+band+' '+(changeDay?searched.duration:field.value)+' 分钟';
      form.requestSubmit();
      input.focus({preventScroll:true});
    });
    actions.append(date);
    if(searched.duration>5)actions.append(shorter);
    card.append(actions,editor);options.append(card);showLatestOptions();
  }
  function renderSlots(result,searched){
    const sectionTitle=node('p','可申请时段 · 北京时间');sectionTitle.className='studio-result-title';
    options.append(sectionTitle);
    for(const item of result.options){
      const from=new Date(item.start),to=new Date(item.end);
      const range=bj.format(from)+'–'+(isoDay.format(from)===isoDay.format(to)?hour.format(to):bj.format(to));
      const card=node('article');card.className='studio-slot';
      const title=node('strong',range);title.className='studio-slot-time';
      const note=node('p','已留 '+result.bufferMinutes+' 分钟拍后缓冲 · 尚未占位');note.className='studio-slot-note';
      const apply=resultButton('用这个时段申请');apply.classList.add('studio-slot-apply');
      apply.setAttribute('aria-label','用这个时段申请：'+range+'（北京时间）');
      apply.addEventListener('click',()=>handoff.apply(item,searched.duration));
      card.append(title,note,apply);options.append(card);
    }
    showLatestOptions();
  }
  form.addEventListener('submit',async ev=>{
    ev.preventDefault();
    const text=input.value.trim();if(!text||submit.disabled)return;
    input.value='';append(text,'user');options.replaceChildren();status.textContent='';
    if(/今[天日]拍什么|现在拍到哪|几点开拍/.test(text)&&!/插单|空档|能不能|放得下/.test(text)){
      append('排期和进度直接看旁边日历。想看一组拍摄能不能插进去，可以告诉我日期和需要多久。');return;
    }
    if(/改期|提前|推迟|延后/.test(text)){
      append('要核对改期影响，先在日历里点开那一场，再用「看改期影响」。不会修改排期。');return;
    }
    context=parseStudioQuestion(text,isoDay.format(new Date()),{date:getDate(),...context});
    if(!context.duration){append('大概需要拍多久？比如「45 分钟」。');input.focus();return;}
    if(context.duration<5||context.duration>480){append('可以查 5 到 480 分钟的拍摄。请再告诉我需要多久。');context.duration=undefined;input.focus();return;}
    controller?.abort();controller=new AbortController();const gen=++epoch;
    submit.disabled=true;status.textContent='正在核对时间和拍后缓冲…';
    try {
      const query=new URLSearchParams(context);
      const response=await fetch('/api/v3/studio-coordination/availability?'+query,{credentials:'omit',cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9000)])});
      const result=await response.json();
      if(gen!==epoch)return;
      if(!response.ok){append(result.code==='STUDIO_DATE_RANGE'?'可以查今天起 31 天内的时间，换一天试试？':'暂时核不实可用时段，我不会猜。可以稍后再试。');return;}
      if(!result.options.length){showAlternatives(context);return;}
      renderSlots(result,context);
    }catch{if(gen===epoch)append('刚才没有查到结果，请再试。没有提交或改排期。');}
    finally{if(gen===epoch){submit.disabled=false;if(!status.textContent.startsWith('已选'))status.textContent='';}}
  });
  return {enable(on,submission){
    if(!on&&!panel.hidden)clear();panel.hidden=!on;if(jump)jump.hidden=!on;
    const canSubmit=on&&submission===true;
    panel.toggleAttribute('data-studio-submission',canSubmit);handoff.enable(canSubmit);
  },clear};
}

export function addStudioImpact(target,sessionId,request) {
  const region=node('section');region.className='studio-impact';
  const button=node('button','看提前 30 分钟的影响');button.type='button';button.className='secondary-button';
  const info=node('p');info.setAttribute('role','status');
  button.addEventListener('click',async()=>{
    button.disabled=true;info.textContent='正在核对改期影响…';
    try{
      const response=await request('/api/v3/studio-coordination/impact',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scheduleItemId:sessionId,minutes:-30})});
      const data=await response.json();
      if([401,403].includes(response.status)){info.textContent='这场改期要先核验身份。登录后再试，不会修改排期。';return;}
      if(!data.ok){info.textContent=data.code==='SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN'?'与现有场次或拍后缓冲冲突，不能直接提前。未改排期。':'这次提前未通过排程校验。未改排期。';return;}
      info.textContent='可从 '+bj.format(new Date(data.before))+' 提前到 '+bj.format(new Date(data.after))+'，不挪其他场次。未改排期。';
    }catch(error){info.textContent=error?.status===401?'登录已失效。重新登录后可以继续核对；没有修改排期。':'暂时无法核验；没有修改排期。';}finally{button.disabled=false;}
  });
  region.append(button,info);target.append(region);
}

const stateCopy={
  loading:['正在查原回执','只查询，不会重复提交。'],
  sending:['正在提交申请','这一步不修改排期。'],
  received:['申请已提交','等工作室确认排期，你不用再操作。'],
  reviewing:['申请已提交','工作室正在协调排期，你不用再操作。'],
  analyzed:['等待工作室确认','申请已提交，排期未变更。你不用再操作。'],
  needs_review:['工作室需要核对','这笔申请尚未确认排期，请勿重复提交。'],
  intake_recorded:['JSO 已收到申请','暂时查不到后续处理进度。请勿重复提交；排期以看板为准。'],
  delivery_unknown:['回执待核对','暂不能确认这笔申请是否已收到。请查原回执，不要重复提交。'],
  decision_unknown:['排期回执待核对','暂不能确认排期是否已变更。请查原回执，不要重复提交。'],
  needs_repreview:['工作室需重新核对','这版方案没有采用。等工作室重新确认，你不用再操作。'],
  auth_required:['请核验身份后查看','当前无法核对这笔申请的归属。不会重新提交。'],
};
const uncertain=new Set(['loading','sending','intake_recorded','delivery_unknown','decision_unknown','auth_required']);
const pollable=new Set(['received','reviewing','analyzed','intake_recorded','delivery_unknown','decision_unknown','needs_repreview']);
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const kindLabel=kind=>kind==='move'?'改期':'插单';
const fmtDate=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))?bj.format(new Date(s))+'（北京时间）':'';

function bindHandoff(panel,wipeEstimate) {
  const wrap=panel.querySelector('.studio-handoff');
  if(!wrap)return {apply(){},enable(){}};
  const $=cls=>wrap.querySelector('.studio-'+cls);
  const discovery=panel.querySelector('.studio-discovery');
  const open=panel.querySelector('.studio-new'),other=$('other'),draft=$('draft'),confirm=$('confirm'),verify=$('verify'),summary=$('summary');
  const edit=$('edit'),cancel=$('cancel'),submit=$('send'),lookup=$('lookup'),draftStatus=$('draft-status');
  const review=$('review'),confirmTitle=$('confirm-title'),confirmStep=$('confirm-step');
  const orderHint=draft.querySelector('#studio-order-hint'),timeHint=draft.querySelector('#studio-time-hint');
  const card=$('receipt'),cardState=$('receipt-state'),cardContext=$('receipt-context'),cardNote=$('handoff-status');
  const history=$('history'),historyOpen=panel.querySelector('.studio-history-open'),historyStatus=$('history-status'),historyItems=$('history-items');
  const historyMore=$('history-more'),historyBack=$('history-back'),historyCancel=$('history-cancel');
  const base='/api/v3/studio-coordination/';
  const storageKey='jso.studio.lastConfirmed';
  let enabled=false,generation=0,pending,confirmedId,viewId,historyEpoch=0,historyNext,mode='discover',checking=false,posting=false,timer=null,remaining=0,lastState;
  try{const saved=sessionStorage.getItem(storageKey);if(validId(saved))confirmedId=saved;}catch{}

  function clearHistory(){
    historyEpoch++;historyNext=null;historyItems.replaceChildren();historyStatus.textContent='';historyMore.hidden=true;
  }
  function show(modeNext){
    if(mode==='history'&&modeNext!=='history')clearHistory();
    mode=modeNext;discovery.hidden=enabled&&mode!=='discover';
    open.hidden=!enabled||mode!=='discover';draft.hidden=mode!=='draft';confirm.hidden=!['confirm','reauth','history-auth'].includes(mode);
    card.hidden=mode!=='tracking';
    edit.hidden=mode!=='confirm';
    confirmTitle.textContent=mode==='confirm'?'提交前核对':'核验同事身份';
    confirmStep.hidden=mode!=='confirm';
    review.hidden=mode!=='confirm';
    if(mode!=='confirm')review.replaceChildren();
    history.hidden=mode!=='history';
    historyCancel.hidden=mode!=='history-auth';
    historyOpen.hidden=!enabled||mode!=='discover';
    if(mode!=='tracking')stopPolling();
    if(mode==='discover')draftStatus.textContent='';
  }
  function keep(id){
    confirmedId=viewId=id;
    try{if(id)sessionStorage.setItem(storageKey,id);else sessionStorage.removeItem(storageKey);}catch{}
  }
  function stopPolling(){if(timer!==null){clearTimeout(timer);timer=null;}}
  function schedule(){
    stopPolling();
    if(!enabled||mode!=='tracking'||!pollable.has(lastState)||remaining<=0)return;
    timer=setTimeout(()=>{if(document.hidden)return;remaining--;void lookupOriginal();},30000);
  }
  function cardUpdate(r){
    const {state}=r;
    let label,note;
    const confirmed=state==='applied'&&fmtDate(r.decision?.start)&&fmtDate(r.decision?.end);
    if(confirmed){
      label='排期已确认';
      const from=new Date(r.decision.start),to=new Date(r.decision.end);
      const end=isoDay.format(from)===isoDay.format(to)?hour.format(to):bj.format(to);
      note='工作室已确认：'+bj.format(from)+'–'+end+'（北京时间）。实时安排以工作室排期为准。';
    }else{[label,note]=stateCopy[state]||stateCopy.delivery_unknown;}
    const {request}=r;
    const meta=request&&fmtDate(request.startsAt)&&Number.isInteger(request.duration)
      ?kindLabel(request.kind)+' · '+request.duration+' 分钟'+(request.urgency==='urgent'?' · 紧急':'')+'\n期望 '+fmtDate(request.startsAt):'';
    // Do not announce identical polling results again or carry a previous identity's context.
    if(cardState.textContent!==label)cardState.textContent=label;
    if(cardNote.textContent!==note)cardNote.textContent=note;
    if(cardContext.textContent!==meta)cardContext.textContent=meta;
    cardContext.hidden=!meta;
    card.dataset.state=confirmed?'confirmed':uncertain.has(state)?'check':'pending';
    lastState=state;
    lookup.hidden=['loading','sending'].includes(state);
    lookup.textContent=state==='auth_required'?'核验身份查看':'查这笔申请的回执';
    other.hidden=uncertain.has(state)||!state;
    historyOpen.hidden=!enabled||mode!=='tracking'||other.hidden;
  }
  function track(r,fresh=false){
    if(fresh)remaining=6;
    show('tracking');cardUpdate(r);schedule();
  }
  async function call(path,body){
    const res=await fetch(base+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(11000),
      ...(body&&{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    const data=await res.json();
    if(!res.ok)throw Object.assign(Error(data.code),{status:res.status,code:data.code});
    return data;
  }
  async function lookupOriginal(){
    if(!viewId||checking||posting||!enabled||mode!=='tracking')return;
    checking=true;lookup.disabled=true;
    const id=viewId,gen=generation;
    const current=()=>gen===generation&&viewId===id&&mode==='tracking'&&enabled;
    try{
      const r=await call('matter?id='+encodeURIComponent(id)+'&view=card');
      if(current())cardUpdate(r);
    }catch(e){
      if(current())cardUpdate({state:e.status===401?'auth_required':'delivery_unknown'});
    }finally{
      checking=false;lookup.disabled=false;
      if(enabled&&mode==='tracking'&&lastState==='loading'&&(gen!==generation||id!==viewId))void lookupOriginal();
      else schedule();
    }
  }
  async function loadHistory(before=null){
    if(!before)clearHistory();
    const gen=++historyEpoch;
    show('history');draftStatus.textContent='';historyStatus.textContent='正在查找你的申请…';historyMore.hidden=true;
    try{
      const r=await call('matters'+(before?'?before='+encodeURIComponent(before):''));
      if(gen!==historyEpoch||!enabled||mode!=='history')return;
      for(const item of r.items){
        const line=node('li'),button=node('button');
        button.type='button';button.className='secondary-button studio-history-item';
        button.append(node('span',kindLabel(item.kind)+' · '+item.duration+' 分钟'+(item.urgency==='urgent'?' · 紧急':'')),
          node('small','期望 '+fmtDate(item.startsAt)+' · 尾号 '+item.id.slice(-8)));
        button.addEventListener('click',()=>{
          viewId=item.id;track({state:'loading'},true);cardState.tabIndex=-1;cardState.focus();void lookupOriginal();
        });
        line.append(button);historyItems.append(line);
      }
      historyNext=r.next;historyMore.hidden=!historyNext;
      historyStatus.textContent=historyItems.childElementCount?'选一笔查看原回执和已确认时间。':'你还没有提交过协调申请。';
    }catch(e){
      if(gen!==historyEpoch||!enabled||mode!=='history')return;
      if(e.status===401){
        verify.reset();show('history-auth');verify.hidden=false;submit.hidden=true;
        summary.textContent='核验同事身份后，只查看你自己的申请，不会重新提交。';
        verify.elements.code.focus();
      }else{
        historyStatus.textContent='暂时查不到。可返回看板，再打开「我的申请」。';
      }
    }
  }
  historyOpen.addEventListener('click',()=>{
    if(posting)return;
    void loadHistory();history.querySelector('h3').focus();
  });
  historyMore.addEventListener('click',()=>{if(historyNext)void loadHistory(historyNext);});
  function exitHistory(){
    verify.reset();draftStatus.textContent='';show('discover');historyOpen.focus();
  }
  historyBack.addEventListener('click',exitHistory);
  historyCancel.addEventListener('click',exitHistory);
  function showVerify(asLookup=false,notice){
    verify.hidden=false;submit.hidden=true;
    if(asLookup){show('reauth');summary.textContent='验证后只查原回执，不会提交新申请。';}
    draftStatus.textContent=notice||'输入同事验证码。核验后不用重填。';
    verify.elements.code.focus();
  }
  function syncDraftHint(){
    const move=draft.elements.kind.value==='move';
    orderHint.textContent=move?'改期需要填写自己的工单编号。':'新需求没有工单，可留空。';
    draft.elements.order.placeholder=move?'输入要改期的工单编号':'';
  }
  function syncDraftTime(){
    const value=draft.elements.time.value;
    timeHint.hidden=!value;timeHint.textContent=value?'北京时间 '+value.slice(11,16):'';
  }
  draft.elements.kind.addEventListener('change',syncDraftHint);
  draft.elements.time.addEventListener('input',syncDraftTime);
  function openDraft(slot,duration){
    if(posting)return;
    show('draft');draftStatus.textContent='';
    if(slot){
      draft.reset();
      draft.elements.time.value=new Date(Date.parse(slot.start)+8*3600000).toISOString().slice(0,16);
      draft.elements.duration.value=duration;
    }
    syncDraftHint();syncDraftTime();draft.elements.kind.focus();
  }
  open.addEventListener('click',()=>openDraft());
  other.addEventListener('click',()=>{draft.reset();openDraft();});
  cancel.addEventListener('click',()=>{
    draft.reset();pending=null;
    if(confirmedId){viewId=confirmedId;track({state:'loading'},true);void lookupOriginal();}
    else{show('discover');open.focus();}
  });
  draft.addEventListener('submit',async e=>{
    e.preventDefault();
    const f=draft.elements,time=f.time.value,reason=f.reason.value.trim(),orderId=f.order.value.trim()||null;
    if(!reason||f.kind.value==='move'&&!orderId){
      draftStatus.textContent=!reason?'请写一句调整的原因。':'改期需要提供自己的工单编号。';
      (!reason?f.reason:f.order).focus();return;
    }
    pending={kind:f.kind.value,orderId,date:time.slice(0,10),startsAt:new Date(time+':00+08:00').toISOString(),
      duration:Number(f.duration.value),urgency:f.urgency.value,reason};
    const current=pending;
    show('confirm');
    const fields=[
      ['事项',kindLabel(current.kind)+(current.urgency==='urgent'?' · 紧急':'')],
      ['期望开始',fmtDate(current.startsAt)],
      ['拍摄时长',current.duration+' 分钟'],
      ...(current.orderId?[['关联工单',current.orderId]]:[]),
      ['调整原因',current.reason]
    ];
    review.replaceChildren(...fields.map(([label,value])=>{
      const row=node('div');row.append(node('dt',label),node('dd',value));return row;
    }));
    summary.textContent='确认后只把申请交给工作室。排期不会在这里改动。';
    submit.hidden=true;verify.hidden=true;
    draftStatus.textContent='正在检查同事身份…';
    try{
      const result=await call('colleague');
      if(current!==pending||mode!=='confirm'||!enabled)return;
      if(result.verified){submit.hidden=false;draftStatus.textContent='以 '+result.label+' 的身份提交。';submit.focus();}
      else showVerify();
    }catch{if(current===pending&&mode==='confirm'&&enabled)showVerify(false,'暂时无法核验身份，还没有提交。可输入验证码再试。');}
  });
  edit.addEventListener('click',()=>{pending=null;openDraft();});
  verify.addEventListener('submit',async e=>{
    e.preventDefault();const control=verify.querySelector('button'),current=mode;control.disabled=true;
    try{
      const r=await call('redeem',{code:verify.elements.code.value.trim()});
      verify.reset();verify.hidden=true;
      if(current!==mode||!enabled)return;
      if(current==='history-auth'){void loadHistory();}
      else if(current==='reauth'){draftStatus.textContent='';track({state:'loading'},true);void lookupOriginal();}
      else if(pending){submit.hidden=false;submit.focus();draftStatus.textContent='以 '+r.label+' 的身份提交。';}
    }catch{if(current===mode)draftStatus.textContent='验证码不正确、已使用或过期。这次没有发送新申请。';}
    finally{control.disabled=false;}
  });
  function clearDraft(){
    pending=null;draft.reset();verify.reset();draftStatus.textContent='';
    wipeEstimate();
  }
  submit.addEventListener('click',async ()=>{
    if(!pending||posting)return;
    posting=true;submit.disabled=true;
    // Freeze the ID before sending. Ambiguous delivery only allows lookup, never resend.
    const prior=confirmedId,id=crypto.randomUUID(),gen=generation;
    const request={kind:pending.kind,startsAt:pending.startsAt,duration:pending.duration,urgency:pending.urgency};
    keep(id);draftStatus.textContent='';track({state:'sending',request});
    try{
      const r=await call('matter',{...pending,requestId:id,confirmed:true});
      if(gen===generation){clearDraft();track({...r,request},true);}
    }catch(e){
      if(gen!==generation)return;
      if(e.status===401){
        if(e.code==='STUDIO_RECEIPT_REAUTH'){clearDraft();track({state:'auth_required'});}
        else {keep(prior);show('confirm');showVerify(false,'身份已失效，本次未提交。重新核验即可继续。');}
      }else if([400,403,404].includes(e.status)){
        keep(prior);show('confirm');draftStatus.textContent=e.code==='STUDIO_ORDER_NOT_AVAILABLE'?'这单不在你的可提报范围内，没有提交。':
          '本次申请没有受理，请核对工单和期望时间。';
      }else{
        clearDraft();track({state:'delivery_unknown'},true);
      }
    }finally{
      posting=false;submit.disabled=false;
      if(gen!==generation&&enabled&&mode==='tracking'&&lastState==='loading')void lookupOriginal();
    }
  });
  lookup.addEventListener('click',()=>{
    if(lastState==='auth_required'){showVerify(true);return;}
    remaining=6;void lookupOriginal();
  });
  panel.ownerDocument.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&mode==='tracking'&&pollable.has(lastState)&&remaining>0){remaining--;void lookupOriginal();}
  });
  return {apply(item,duration){
    if(enabled&&mode==='discover')openDraft(item,duration);
  },enable(on){
    wrap.hidden=!on;
    if(enabled===on)return;enabled=on;generation++;
    if(!on){stopPolling();pending=null;draft.reset();verify.reset();cardUpdate({state:'loading'});show('discover');return;}
    if(confirmedId){viewId=confirmedId;track({state:'loading'},true);void lookupOriginal();}
    else show('discover');
  }};
}
