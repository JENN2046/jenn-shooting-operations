import {browserSession} from '/browser-session.js';
const base='/api/v3/business/shooting-intake', area=document.querySelector('#items'), status=document.querySelector('#review-status');
let busy=false, cursors=[null], nextCursor=null, refreshId=0;
const previous=document.querySelector('#review-previous'), nextPage=document.querySelector('#review-next');
const queue=document.querySelector('#review-queue');
// These are view groups for the current cursor, not new business states.
const queueStages=[
  ['approval','待审核'],['schedule','待排期'],['delivery','待登记交付'],['records','其他记录']
];
function queueStage(item,latest){
  if(item.state==='received'||item.state==='review_required')return 'approval';
  if(item.state==='approved'&&item.orderId)return 'schedule';
  // Confirmed scheduling is not confirmation of completed photography or ready files.
  if(item.state==='shooting_completed'&&Array.isArray(item.deliveries)
    &&item.request.variants.some(({color})=>!latest.has(color)))return 'delivery';
  return 'records';
}
function renderQueue(groups){
  const nav=document.createDocumentFragment(),sections=document.createDocumentFragment();
  nav.append(node('span','本页处理'));
  for(const [stage,label] of queueStages){
    const cards=groups.get(stage);
    if(!cards.length)continue;
    const title=node('h2',label), section=document.createElement('div'), list=document.createElement('div');
    title.id='review-stage-'+stage;title.tabIndex=-1;
    section.className='review-stage';section.setAttribute('role','group');section.setAttribute('aria-labelledby',title.id);
    list.className='review-stage-items';list.append(...cards);
    const link=node('a',label+' · '+cards.length);
    link.href='#'+title.id;link.className='review-queue-link';
    nav.append(link);section.append(title,list);sections.append(section);
  }
  queue.hidden=!sections.childElementCount;queue.replaceChildren(nav);
  return sections;
}
const states={received:'待审核',approved:'已登记，待排期',scheduled:'已排期',shooting_completed:'拍摄已完成',order_closed:'工单已关闭',
  review_required:'审核待处理',review_unknown:'审核结果待核对'};
const notices={pending:'待发通知',accepted:'钉钉已受理通知',not_sent:'通知未发出',unknown:'通知结果待核对，勿重发',withheld:'已暂停通知'};
const node=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
const shotTypes=new Map([['3D图','产品3D主图'],['细节图','细节图'],['场景图','场景'],['功能图','功能图']]);
function primaryType(variants){
  const shots=new Set(variants.flatMap(v=>v.shots));
  return shots.size===1?shotTypes.get([...shots][0])??'':'';
}
const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const rejections={
  STUDIO_SHOOTING_APPROVAL_INVALID:'工单未登记。请核对名称、主图种、交付总张数、样品状态、灯光与摘要。',
  STUDIO_DELIVERY_INVALID:'交付未登记。请核对颜色和版本，并填写公司允许的共享盘目录（SMB 或 Windows 共享路径）。',
  STUDIO_DELIVERY_VERSION_CHANGED:'此版本已有其他路径。请刷新核对原记录，不要覆盖或重复登记。',
  STUDIO_DELIVERY_VERSION_OUT_OF_SEQUENCE:'版本号已变化。请刷新核对当前版本，再确认是否有新成片。',
  STUDIO_DELIVERY_ORDER_REQUIRED:'工单状态暂不允许交付。请刷新核对工单。',
  STUDIO_DELIVERY_RETRY_NOT_APPLICABLE:'这次通知不能重新排队。请刷新核对原通知。',
  STUDIO_SHOOTING_RETRY_NOT_APPLICABLE:'这笔申请不能重新登记。请刷新核对。',
  STUDIO_SHOOTING_NOT_FOUND:'原申请不可用。请刷新核对申请和账号。',
  STUDIO_OWNER_REQUIRED:'请使用有审核权限的 JSO 账号重新登录。',
  STUDIO_ORIGIN_REQUIRED:'请从 JSO 管理台重新进入审核页。',
  WRITE_ADMISSION_DISABLED:'当前禁止写入，本次未保存。请待恢复后重新核对。'
};
const unknown='结果未确认，请刷新看原申请的最新状态，不要重复提交。';
const query=async (path,body)=>{
  const r=await browserSession.request(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const value=await r.json();
  if(!r.ok||value.ok!==true){
    const known=value.ok===false&&Object.hasOwn(rejections,value.code)&&(r.status<500||value.code==='WRITE_ADMISSION_DISABLED');
    throw Object.assign(new Error(value.code),{rejection:known?rejections[value.code]:null});
  }
  return value;
};
const makeForm=id=>document.querySelector('#'+id).content.firstElementChild.cloneNode(true);
// Keep edits in this page only, never in shared browser storage. Confirmation
// and server-controlled version numbers must not move to another rendering.
const drafts=new Map(), approvalFeedback=new Map();
function bindDraft(form,id,fields,selectVersion){
  const saved=drafts.get(id);
  if(selectVersion&&saved?.color){
    if(![...form.elements.color.options].some(o=>o.value===saved.color&&!o.disabled)){
      drafts.delete(id);
    }else{
      form.elements.color.value=saved.color;
      selectVersion();
      if(saved.version===form.elements.version.value)form.elements.path.value=saved.path;
      else drafts.delete(id);
    }
  }else if(!selectVersion&&saved){
    for(const name of fields)form.elements[name].value=saved[name];
  }
  const remember=event=>{
    if(!fields.includes(event.target.name))return;
    form.elements.consent.checked=false;
    drafts.set(id,Object.fromEntries(fields.map(name=>[name,form.elements[name].value])));
  };
  form.addEventListener('input',remember);
  form.addEventListener('change',remember);
}
function bindWrite(form,operation,submit,draftId){
  const button=form.querySelector('button[type=submit]'), feedback=node('p','');
  feedback.setAttribute('role','status');form.append(feedback);
  const key=()=> 'jso.shooting.unconfirmed.'+operation();
  const update=()=>{
    const blocked=Boolean(sessionStorage.getItem(key()));
    button.disabled=blocked||Boolean(form.elements.color&&!form.elements.color.value);
    feedback.textContent=blocked?unknown:'';
  };
  form.elements.color?.addEventListener('change',update);
  update();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const fence=key();
    if(busy||button.disabled||sessionStorage.getItem(fence))return;
    busy=true;
    const data=new FormData(form);
    if(form.elements.consent)form.elements.consent.checked=false;
    const controls=[...form.elements].filter(e=>!e.disabled);
    controls.forEach(e=>e.disabled=true);
    let dispatched=false,stale=false;
    const send=async(path,body)=>{
      // Only an opaque operation marker survives a reload, never form content.
      sessionStorage.setItem(fence,'1');
      dispatched=true;
      return query(path,body);
    };
    try{
      const outcome=await submit(data,send);
      if(outcome.state!=='review_unknown')sessionStorage.removeItem(fence);
      if(draftId&&outcome.state!=='review_required')drafts.delete(draftId);
      const intakeId=form.closest('.review-card')?.dataset.intakeId;
      const approval=outcome.state==='approved'&&intakeId;
      if(approval)approvalFeedback.set(intakeId,outcome.message);
      status.textContent=feedback.textContent=outcome.message;
      try{await refresh(false,approval?{intakeId,form}:undefined);}
      catch{
        stale=true;
        status.textContent=feedback.textContent=outcome.message+' 列表未更新，请手动刷新核对。';
      }
    }catch(error){
      if(error.rejection||error.status===401)sessionStorage.removeItem(fence);
      status.textContent=feedback.textContent=error.rejection||(error.status===401?rejections.STUDIO_OWNER_REQUIRED:
        dispatched?unknown:'未能读取最新状态或保存核对标记，本次未提交。请刷新后核对。');
    }finally{
      busy=false;
      if(form.isConnected){
        controls.forEach(e=>e.disabled=false);
        button.disabled=stale||Boolean(sessionStorage.getItem(fence));
      }
    }
  });
}
async function refresh(show=true,focusApproval){
  const requestId=++refreshId, cursor=cursors.at(-1);
  const {items,nextCursor:following}=await query(cursor?base+'?'+new URLSearchParams({cursor}):base);
  if(requestId!==refreshId)return;
  nextCursor=following;
  previous.disabled=cursors.length===1;nextPage.disabled=!following;
  const groups=new Map(queueStages.map(([stage])=>[stage,[]]));
  let nextApprovalAction;
  for(const item of items){
    const card=document.createElement('article'), overview=document.createElement('div'), action=document.createElement('div');
    card.className='review-card';card.dataset.intakeId=item.id;
    overview.className='review-overview';
    action.className='review-action';
    const {sku,desiredDate,variants,attachmentIds,note}=item.request;
    const heading=node('h3',sku), badge=node('span',states[item.state]||item.state), title=document.createElement('div');
    title.className='review-card-title'; badge.className='review-badge';badge.dataset.state=item.state;
    title.append(heading,badge);
    overview.append(title);
    const facts=document.createElement('dl');facts.className='review-facts';
    const fact=(label,value)=>{const group=document.createElement('div');group.append(node('dt',label),node('dd',value));facts.append(group);return group;};
    for(const session of item.sessions??[])fact('已确认拍摄（北京时间）',
      time.formatRange(new Date(session.startsAt),new Date(session.endsAt))).className='review-confirmed-time';
    fact('提报人',item.submittedBy).className='review-meta';
    fact('期望交付',desiredDate).className='review-meta review-meta-date';
    if(item.orderId)fact('正式工单',item.orderId).className='review-meta';
    overview.append(facts,node('h4','拍摄需求'));
    const shots=document.createElement('ul');shots.className='review-shots';shots.setAttribute('role','list');
    for(const v of variants){
      const row=document.createElement('li');
      const color=node('strong',v.color), types=node('span',v.shots.join('、'));
      const sample=node('small','提报样品'+({ready:'已到',pending:'未到',unknown:'待确认'}[v.sample])+(v.sampleEta?' · 预计 '+v.sampleEta:''));
      sample.className='review-sample';sample.dataset.sample=v.sample;
      row.append(color,types,sample);shots.append(row);
    }
    overview.append(shots);
    const latest=new Map(item.deliveries?.map(d=>[d.color,d]));
    const stage=queueStage(item,latest);
    card.dataset.queueStage=stage;
    if(latest.size){
      overview.append(node('h4','各色最新交付'));
      for(const {color} of variants){
        const d=latest.get(color);
        if(!d){overview.append(node('p',color+' · 未登记'));continue;}
        overview.append(node('p',color+' · 第 '+d.version+' 版 · '+(notices[d.notification]||'通知待核对')),node('p',d.path));
        if(d.notification==='not_sent'&&d.retryId){
          const retry=document.createElement('form'),button=node('button','重新排队通知：'+color+' 第 '+d.version+' 版');
          button.type='submit';button.className='secondary';retry.append(button);
          bindWrite(retry,()=>item.id+'.retry.'+d.retryId,async(_,send)=>{
            const result=await send(base+'/'+item.id+'/delivery',{color,version:d.version,path:d.path,retryId:d.retryId,confirmed:true});
            if(!Array.isArray(result.delivery?.items))throw Error('Missing delivery receipt');
            return {message:'本版通知已重新排队，请刷新查看结果。'};
          });
          overview.append(retry);
        }
      }
    }
    if(note||attachmentIds.length){
      const extra=document.createElement('details');extra.className='review-extra';
      extra.append(node('summary',[note?'备注':'',attachmentIds.length?'附件 · '+attachmentIds.length+' 件':''].filter(Boolean).join(' / ')));
      if(note)extra.append(node('p',note));
      if(attachmentIds.length){
        const files=document.createElement('ul');files.className='review-downloads';
        attachmentIds.forEach((id,i)=>{
          const li=document.createElement('li'), link=node('a','下载附件 '+(i+1));
          link.href=base+'/'+item.id+'/attachments/'+encodeURIComponent(id);li.append(link);files.append(li);
        });
        extra.append(files);
      }
      overview.append(extra);
    }
    card.append(overview);
    if(item.state==='received'||item.state==='review_required'){
      const retry=item.state==='review_required';
      const form=makeForm('approval');form.elements.name.value=sku;
      if(retry)form.querySelector('button[type=submit]').textContent='确认重新登记';
      form.elements.subtype.value=primaryType(variants);
      form.elements.brief.value=variants.map(v=>v.color+' '+v.shots.join('、')).join('；').slice(0,100);
      const draftId=item.id+'.approval';
      bindDraft(form,draftId,['name','subtype','count','sampleStatus','lighting','brief']);
      bindWrite(form,()=>draftId+'.'+item.state,async(data,send)=>{
        const {revisions}=await query('/api/v3/business/state');
        const subtype=data.get('subtype');
        const result=await send(base+'/'+item.id+'/approve',{confirmed:data.has('consent'),...(retry&&{retryRejected:true}),
          expectedScheduleRevision:revisions.scheduleRevision,expectedProjectionRevision:revisions.projectionRevision,
          submission:{schemaVersion:3,productionType:'平面',name:data.get('name'),
            kind:['场景','模特'].includes(subtype)?subtype:'静物',shootingSubtype:subtype,
            aspectRatio:'待定',deliverables:{type:'flat',count:Number(data.get('count'))},
            note,coreBriefSummary:data.get('brief'),sampleStatus:data.get('sampleStatus'),
            lightingPreset:data.get('lighting'),reflectivity:'unknown',priority:'p1'}});
        if(!Object.hasOwn(states,result.state)||result.state==='received'||(result.state==='approved'&&!result.orderId))throw Error('Missing approval receipt');
        const message={approved:'正式工单已登记，尚未占档。请前往这笔工单安排拍摄。',
          review_required:'未登记。请核对资料与当前排期，确认后再登记。',review_unknown:unknown};
        return {state:result.state,message:message[result.state]||'审核状态：'+states[result.state]};
      },draftId);
      action.append(node('h4','审核登记'),node('p',retry?'上次未登记。核对后可以重新确认；不会自动重试。':'这里只登记工单。具体时段在排程里确认。'),form);
    }
    if(item.state==='approved'&&item.orderId){
      const link=node('a','去安排这笔工单 ↗');
      link.href='/manage/orders#shooting-order='+encodeURIComponent(item.orderId);
      link.target='_blank';link.rel='noopener';link.className='review-schedule';
      action.append(node('h4','待安排拍摄'));
      if(approvalFeedback.has(item.id))action.append(node('p',approvalFeedback.get(item.id)));
      action.append(node('p','核实样品和时长后查看排程提案。只有手动采用提案才占档。'),link);
      if(focusApproval?.intakeId===item.id)nextApprovalAction=link;
    }else approvalFeedback.delete(item.id);
    if(item.deliveries&&['scheduled','shooting_completed'].includes(item.state)){
      const form=makeForm('delivery');
      for(const v of variants){
        const option=node('option',v.color);option.value=v.color;
        option.disabled=latest.get(v.color)?.version>=999;
        form.elements.color.append(option);
      }
      const selectVersion=()=>{
        const color=form.elements.color.value;
        form.elements.version.value=color?String((latest.get(color)?.version??0)+1):'';
        form.elements.path.value='';form.elements.consent.checked=false;
        form.querySelector('button[type=submit]').disabled=!color;
      };
      form.elements.color.addEventListener('change',selectVersion);
      selectVersion();
      const draftId=item.id+'.delivery';
      bindDraft(form,draftId,['color','version','path'],selectVersion);
      bindWrite(form,()=>draftId+'.'+form.elements.color.selectedIndex+'.'+form.elements.version.value,async(data,send)=>{
        const result=await send(base+'/'+item.id+'/delivery',{color:data.get('color'),version:Number(data.get('version')),
          path:data.get('path'),confirmed:data.has('consent')});
        if(!Array.isArray(result.delivery?.items))throw Error('Missing delivery receipt');
        return {message:'可领取路径已登记，通知状态请看申请记录。'};
      },draftId);
      action.append(node('h4',stage==='delivery'?'登记成片交付':'登记新成片'),
        node('p',item.state==='scheduled'?'已排期不代表可取片。确认有新成片可领取后再登记路径。':
          '仅在有新成片可领取时登记路径。请勿通过新增版本重发通知。'),form);
    }
    if(item.state==='review_unknown')action.append(node('h4','审核结果待核对'),node('p',unknown));
    if(action.childElementCount)card.append(action);
    groups.get(stage).push(card);
  }
  // Don't steal focus from a reviewer who moved away while the write was pending.
  const active=document.activeElement;
  const returnFocus=nextApprovalAction&&(active===document.body||focusApproval.form.contains(active));
  area.replaceChildren(renderQueue(groups));
  if(returnFocus){
    nextApprovalAction.scrollIntoView({block:'nearest',behavior:'instant'});
    nextApprovalAction.focus({preventScroll:true});
  }
  if(show)status.textContent=items.length?'已更新最新申请。':'没有待查的申请。';
}
async function load(){
  try{await browserSession.init();if(!browserSession.authenticated){status.textContent='请先在 JSO 管理台登录。';return;}document.querySelector('#management-shell').dataset.authenticated='true';await refresh();}
  catch{status.textContent='无法读取审核队列，请确认 JSO 管理员身份。';}
}
async function movePage(target) {
  if(busy)return;
  busy=true;
  const before=cursors;cursors=target;previous.disabled=true;nextPage.disabled=true;
  try{await refresh();}catch{cursors=before;previous.disabled=cursors.length===1;nextPage.disabled=!nextCursor;status.textContent='未能更新列表，请检查登录状态后刷新。';}
  finally{busy=false;}
}
previous.addEventListener('click',()=>{if(cursors.length>1)void movePage(cursors.slice(0,-1));});
nextPage.addEventListener('click',()=>{if(nextCursor)void movePage([...cursors,nextCursor]);});
document.querySelector('#refresh').addEventListener('click',()=>{if(!busy)void movePage(cursors);});
void load();
