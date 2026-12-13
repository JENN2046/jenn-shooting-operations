const apiRoot='/api/v3/business/studio-coordination/';
const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const button=(text,run)=>{const b=node('button',text);b.type='button';b.addEventListener('click',run);return b;};
const kindLabel={move:'改期',insert:'插单'};
const stateLabel={applied:'已确认',decision_unknown:'确认回执待核对',needs_repreview:'待重新预览'};
const codeLabel={STUDIO_PREVIEW_CHANGED:'排期或预览已经变化，未执行。请重新预览，再确认新时间。',
  SCHEDULING_REVISION_CONFLICT:'排期已经变化，未执行。请重新预览，再确认新时间。',
  RESCHEDULE_CONFIG_CONFLICT:'工作日历已变化，未执行。请重新预览。',
  SCHEDULING_PREVIEW_CHANGED:'排期或可用时间已变化，未执行。请重新预览。',
  STUDIO_ORDER_NOT_READY:'请先关联一张已核验的 JSO 工单，再预览。',
  STUDIO_ORDER_NO_SAFE_SLOT:'按当前排程规则，当天没有这单可采用的时段。请另选时间，或先补齐样品、时长和工单资料。',
  STUDIO_ORDER_ALREADY_SCHEDULED:'这张工单已经有排期，不能再作为新插单。',
  STUDIO_ORDER_NEEDS_ONE_SESSION:'这单没有唯一可改的场次，先在原工作台核对。',
  STUDIO_KAKA_NOT_READY:'还没拿到 Kaka 的正式建议，可稍后查回执。',
  STUDIO_REQUEST_NO_LONGER_VALID:'提报权限已撤销或工单已关闭。这笔申请不能继续。',
  STUDIO_RECONCILE_FIRST:'请先核对原来的确认回执，不要重新提交。'};
function recoveryLabel(r){
  const check=r.recovery;
  if(!check)return stateLabel[r.state]||'';
  if(check.operation!=='verified')return '原操作待核对，请勿重复提交';
  if(check.goal==='changed')return '原操作已生效，当前排期已变化';
  if(check.goal!=='matches')return '原操作已生效，当前排期仍待核对';
  return check.source==='agent'?'小咔已核实原回执和当前场次':'原回执和当前场次一致';
}
export function bindStudioOwner({api,work,local,refresh,orders,readyOrders}){
  const section=document.querySelector('#studio-owner'),list=document.querySelector('#studio-owner-queue'),
    detail=document.querySelector('#studio-owner-detail'),status=document.querySelector('#studio-owner-status');
  const refreshButton=document.querySelector('#studio-owner-refresh');
  let current,generation=0,interrupted;
  const show=text=>{status.textContent=text;};
  function run(fn){
    const gen=generation;
    work(async()=>{try{await fn();}catch(e){if(gen===generation)show(codeLabel[e.result?.code]||e.message);}});
  }
  async function refreshDecision(id,gen){
    if(gen!==generation||current?.matter.id!==id||current.state!=='applied')return;
    await refresh();
    if(gen!==generation||current?.matter.id!==id)return;
    await queue();
    if(gen===generation&&current?.matter.id===id)
      show(current.recovery?recoveryLabel(current):'JSO 已确认：'+windowLabel(current.decision));
  }
  async function resume(check){
    const {id,version,gen,view,draft}=check;
    if(gen!==generation||current!==view)return;
    if(navigator.onLine===false){
      interrupted=check;
      show('网络中断，恢复连接后会核对原操作。请勿重复提交。');
      return;
    }
    interrupted=null;
    show('确认响应中断，正在核对原回执和当前场次。请勿重复提交。');
    try{await api(apiRoot+'reconcile/'+id,{version});}
    catch(e){
      if(gen!==generation||current!==view)return;
      if(!e.definite&&navigator.onLine===false){
        interrupted=check;
        show('网络中断，恢复连接后会核对原操作。请勿重复提交。');
        return;
      }
    }
    if(gen!==generation||current!==view)return;
    await review(id,draft);
    if(gen!==generation||current?.matter.id!==id)return;
    if(!current.recovery){show('尚未核实本次操作，请先查原回执。');return;}
    await refreshDecision(id,gen);
  }
  window.addEventListener('online',()=>{
    const check=interrupted;
    if(check)run(()=>resume(check));
  });
  async function queue(){
    const gen=generation,r=await api(apiRoot+'queue');if(gen!==generation)return;
    list.replaceChildren();
    const active=r.matters.filter(m=>m.state!=='applied'),finished=r.matters.filter(m=>m.state==='applied');
    function item(m){
      const li=node('li'),b=button((m.urgency==='urgent'?'紧急 · ':'')+kindLabel[m.kind]+' · '+m.submitter+
        ' · '+local(m.startsAt)+(m.state?' · '+stateLabel[m.state]:''),()=>run(()=>review(m.id)));
      b.className='secondary';b.setAttribute('aria-pressed',String(current?.matter.id===m.id));
      b.dataset.studioMatter=m.id;li.append(b);return li;
    }
    for(const m of active)list.append(item(m));
    if(finished.length){
      const li=node('li'),fold=node('details'),closed=node('ul');closed.className='daily-list';
      fold.append(node('summary','已处理（'+finished.length+'）'),closed);
      for(const m of finished)closed.append(item(m));li.append(fold);list.append(li);
    }
    if(!r.matters.length)show('还没有协调申请。');
    else if(!active.length)show('没有待处理的协调申请。');
  }
  async function review(id, keepDraft){
    const gen=generation,r=await api(apiRoot+'review/'+id);if(gen!==generation)return;
    interrupted=null;current=r;
    for(const link of list.querySelectorAll('button[data-studio-matter]'))link.setAttribute('aria-pressed',String(link.dataset.studioMatter===id));
    draw(r,keepDraft);show(recoveryLabel(r));
  }
  const windowLabel=range=>local(range.start)+' 到 '+local(range.end)+'（北京时间）';
  const shortWindow=range=>{
    const from=local(range.start),end=local(range.end);
    return from.slice(5).replace('-','/')+'–'+(from.slice(0,10)===end.slice(0,10)?end.slice(11):end.slice(5).replace('-','/'));
  };
  function draw(r,keepDraft){
    const m=r.matter;detail.replaceChildren();
    const advice=node('p',r.advice||'尚无正式建议，请稍后查回执。');advice.className='studio-owner-advice';
    const adviceFold=node('details');adviceFold.className='studio-owner-advice-fold';
    const scope=node('p','仅供参考，尤其是历史建议中的时间。以 JSO 预览和回执标注的北京时间为准。');
    scope.className='muted studio-owner-advice-scope';
    adviceFold.append(node('summary','Kaka 的内部建议'),scope,advice);
    detail.append(node('h3',kindLabel[m.kind]+' · '+m.submitter),
      node('p','期望 '+local(m.startsAt)+'（北京时间） · '+m.duration+' 分钟'+(m.urgency==='urgent'?' · 紧急':'')),node('p',m.reason));
    const lookup=button('查原回执',()=>run(()=>review(m.id,keepDraft)));lookup.className='secondary';
    detail.append(lookup);
    const check=r.recovery;
    if(check){
      const card=node('section');card.className='studio-owner-recovery';
      card.append(node('h4',recoveryLabel(r)));
      const progress={
        exhausted:'本次自动核对次数已用完。仍可查原回执，请勿重新提交。',
        unavailable:'核对服务暂不可用，当前显示 JSO 本地记录。',
        checking:'正在核对原操作，请稍候。',
        insufficient_evidence:'证据不足，请核对业务系统中的记录。'
      }[check.status];
      if(progress)card.append(node('p',progress));
      if(check.operation!=='verified'){
        card.append(node('p',check.goal==='matches'?'当前场次符合预览，但无法证明是这次操作生效。':'没有取得可核验的原操作回执。'));
      }
      if(check.trace==='later_change')card.append(node('p','已查到这场拍摄后续的改期回执。保留最新安排。'));
      if(check.currentWindow)card.append(node('p','当前场次 · '+windowLabel(check.currentWindow)));
      if(check.changedSinceCheck)card.append(node('p','核对后记录已有变化，以上为重新查询的结果。'));
      if(check.status!=='exhausted'&&check.waiting&&r.resumeVersion){
        card.append(button('继续核对原操作',()=>run(async()=>{
          await api(apiRoot+'reconcile/'+m.id,{version:r.resumeVersion});
          if(current===r)await review(m.id);
        })));
      }
      detail.append(card);
    }
    if(r.state==='applied'){
      const confirmed=node('p',(check?'原确认时段 · ':'JSO 已确认：')+windowLabel(r.decision));confirmed.className='studio-owner-applied';
      detail.append(confirmed,adviceFold);return;
    }
    if(r.state==='decision_unknown'||!r.advice){detail.append(adviceFold);return;}
    const form=node('form'),orderLabel=node('label','关联 JSO 工单');
    let order;
    if(m.orderId){
      order=node('input');order.readOnly=true;order.value=m.orderId;
      const known=orders().find(item=>item.id===m.orderId);
      if(known)orderLabel.append(node('span',known.name));
    }else{
      order=node('select');const placeholder=node('option','选择一张可排的工单');placeholder.value='';order.append(placeholder);
      const ready=readyOrders();
      for(const item of ready){const choice=node('option',item.name+' · '+item.duration.durationMs/60000+' 分钟');choice.value=item.id;order.append(choice);}
      order.value=keepDraft?.orderId||r.preview?.orderId||'';
      if(!ready.length){
        const hint=node('p','还没有可排工单。先到订单维护补齐样品和时长，然后刷新工作台。');hint.className='muted';detail.append(hint);
      }
    }
    order.required=true;orderLabel.append(order);
    const starts=node('input');starts.type='datetime-local';starts.required=true;
    starts.value=keepDraft?.when||local(m.startsAt).replace(' ','T');
    const startsLabel=node('label','拟开始（北京时间）');startsLabel.append(starts);
    const previewButton=node('button','生成 JSO 排程预览');previewButton.type='submit';
    form.append(orderLabel,startsLabel,previewButton);detail.append(form,adviceFold);
    let confirmation;
    const clearConfirmation=()=>confirmation?.remove();
    form.addEventListener('input',clearConfirmation);
    form.addEventListener('submit',event=>{
      event.preventDefault();clearConfirmation();
      const input={orderId:order.value.trim(),startsAt:new Date(starts.value+':00+08:00').toISOString()};
      run(async()=>{const result=await api(apiRoot+'preview/'+m.id,input);if(current===r)renderConfirmation(result.preview,input.startsAt);});
    });
    const renderConfirmation=(preview,requestedByOwner)=>{
      clearConfirmation();confirmation=node('section');confirmation.className='studio-owner-confirm';
      const comparison=node('dl');comparison.className='studio-owner-comparison';
      function line(label,value,extra){
        const group=node('div');group.append(node('dt',label),node('dd',value));if(extra)group.append(node('dd',extra));comparison.append(group);
      }
      line('提报期望',local(m.startsAt).slice(5).replace('-','/'),m.duration+' 分钟');
      line('原安排',preview.before?shortWindow(preview.before):'尚未排期');
      line('现在能排',shortWindow(preview.after),'拍后缓冲 '+preview.after.bufferMinutes+' 分钟');
      confirmation.append(node('h4','确认这次安排'),node('p','北京时间 · 还未写入排期'),comparison);
      if(requestedByOwner&&Date.parse(preview.after.start)!==Date.parse(requestedByOwner))
        confirmation.append(node('p',requestedByOwner===m.startsAt?'期望时间不可用，以下是 JSO 能排出的时段。':'输入时间不可用，以上是 JSO 能排出的时段。'));
      else if(Date.parse(preview.after.start)!==Date.parse(m.startsAt))confirmation.append(node('p','拟安排和提报期望不同，请核对时间。'));
      const confirm=button('确认 '+shortWindow(preview.after),()=>run(async()=>{
        // Close this one-shot button before sending. For uncertain outcomes, only the receipt control remains.
        confirmation.remove();
        const draft={orderId:order.value.trim(),when:starts.value};
        const gen=generation;
        try{
          await api(apiRoot+'confirm/'+m.id,{version:preview.version,confirmed:true});
        }catch(e){
          if(gen!==generation||current!==r)return;
          if(!e.definite&&r.recoveryEnabled)return resume({id:m.id,version:preview.version,view:r,gen,draft});
          await review(m.id,draft);
          throw e;
        }
        if(gen!==generation||current!==r)return;
        await review(m.id,draft);
        await refreshDecision(m.id,gen);
      }));
      confirmation.append(confirm);detail.insertBefore(confirmation,adviceFold);
    };
    if(r.preview&&!keepDraft)renderConfirmation(r.preview);
  }
  refreshButton.addEventListener('click',()=>run(queue));
  return {enable(){section.hidden=false;},clear(){generation++;interrupted=null;current=null;section.hidden=true;detail.replaceChildren();list.replaceChildren();show('');}};
}
