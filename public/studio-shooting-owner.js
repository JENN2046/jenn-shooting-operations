import {browserSession} from '/browser-session.js';
const base='/api/v3/business/shooting-intake', area=document.querySelector('#items'), status=document.querySelector('#review-status');
let busy=false, cursors=[null], nextCursor=null, refreshId=0;
const previous=document.querySelector('#review-previous'), nextPage=document.querySelector('#review-next');
const states={received:'待审核',approved:'已登记，待排期',scheduled:'已排期',shooting_completed:'拍摄已完成',order_closed:'工单已关闭',
  review_required:'审核待处理',review_unknown:'审核结果待核对'};
const notices={pending:'待发通知',accepted:'钉钉已受理通知',not_sent:'通知未发出',unknown:'通知结果待核对，勿重发',withheld:'已暂停通知'};
const node=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
const query=async (path,body)=>{
  const r=await browserSession.request(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const value=await r.json();
  if(!r.ok||!value.ok)throw new Error(value.code||'JSO 请求未确认');
  return value;
};
const makeForm=id=>document.querySelector('#'+id).content.firstElementChild.cloneNode(true);
async function interact(form,fn){
  if(busy)return;
  busy=true;
  const button=form.querySelector('button[type=submit]');button.disabled=true;
  try{const outcome=await fn(new FormData(form));await refresh(false);status.textContent=outcome;}
  catch{status.textContent='结果未确认，请刷新看原申请的最新状态，不要重复提交。';}
  finally{busy=false;if(button.isConnected)button.disabled=false;}
}
async function refresh(show=true){
  const requestId=++refreshId, cursor=cursors.at(-1);
  const {items,nextCursor:following}=await query(cursor?base+'?'+new URLSearchParams({cursor}):base);
  if(requestId!==refreshId)return;
  nextCursor=following;
  previous.disabled=cursors.length===1;nextPage.disabled=!following;
  const next=document.createDocumentFragment();
  for(const item of items){
    const card=document.createElement('section'), overview=document.createElement('div'), action=document.createElement('div');
    card.className='review-card';
    overview.className='review-overview';
    action.className='review-action';
    const {sku,desiredDate,variants,attachmentIds,note}=item.request;
    const heading=node('h2',sku), badge=node('span',states[item.state]||item.state), title=document.createElement('div');
    title.className='review-card-title'; badge.className='review-badge';title.append(heading,badge);
    overview.append(title);
    const facts=document.createElement('dl');facts.className='review-facts';
    const fact=(label,value)=>{const group=document.createElement('div');group.append(node('dt',label),node('dd',value));facts.append(group);};
    fact('提报人',item.submittedBy);fact('期望交付',desiredDate);fact('参考附件',attachmentIds.length+' 件');
    if(item.orderId)fact('正式工单',item.orderId);
    overview.append(facts,node('h3','拍摄内容'));
    const shots=document.createElement('ul');shots.className='review-shots';
    for(const v of variants){shots.append(node('li',v.color+' · '+v.shots.join('、')+' · 提报样品'+({ready:'已到',pending:'未到',unknown:'待确认'}[v.sample])+(v.sampleEta?'（预计 '+v.sampleEta+'）':'')));}
    overview.append(shots);
    const latest=new Map(item.deliveries?.map(d=>[d.color,d]));
    if(latest.size){
      overview.append(node('h3','各色最新交付'));
      for(const {color} of variants){
        const d=latest.get(color);
        if(!d){overview.append(node('p',color+' · 未登记'));continue;}
        overview.append(node('p',color+' · 第 '+d.version+' 版 · '+(notices[d.notification]||'通知待核对')),node('p',d.path));
        if(d.notification==='not_sent'&&d.retryId){
          const retry=document.createElement('form'),button=node('button','重新排队通知：'+color+' 第 '+d.version+' 版');
          button.type='submit';button.className='secondary';retry.append(button);
          retry.addEventListener('submit',e=>{
            e.preventDefault();void interact(retry,async()=>{
              await query(base+'/'+item.id+'/delivery',{color,version:d.version,path:d.path,retryId:d.retryId,confirmed:true});
              return '本版通知已重新排队，请刷新查看结果。';
            });
          });
          overview.append(retry);
        }
      }
    }
    if(note)overview.append(node('p','备注：'+note));
    card.append(overview);
    if(attachmentIds.length){
      const files=document.createElement('ul');
      attachmentIds.forEach((id,i)=>{
        const li=document.createElement('li'), link=node('a','下载附件 '+(i+1));
        link.href=base+'/'+item.id+'/attachments/'+encodeURIComponent(id);li.append(link);files.append(li);
      });
      files.className='review-downloads';overview.append(files);
    }
    if(item.state==='received'||item.state==='review_required'){
      const retry=item.state==='review_required';
      const form=makeForm('approval');form.elements.name.value=sku;
      if(retry)form.querySelector('button[type=submit]').textContent='确认重新登记';
      form.elements.count.value=String(variants.reduce((n,v)=>n+v.shots.length,0));
      form.elements.brief.value=variants.map(v=>v.color+' '+v.shots.join('、')).join('；').slice(0,100);
      form.addEventListener('submit',e=>{
        e.preventDefault();void interact(form,async data=>{
          const {revisions}=await query('/api/v3/business/state');
          const subtype=data.get('subtype');
          const result=await query(base+'/'+item.id+'/approve',{confirmed:data.has('consent'),...(retry&&{retryRejected:true}),
            expectedScheduleRevision:revisions.scheduleRevision,expectedProjectionRevision:revisions.projectionRevision,
            submission:{schemaVersion:3,productionType:'平面',name:data.get('name'),
              kind:['场景','模特'].includes(subtype)?subtype:'静物',shootingSubtype:subtype,
              aspectRatio:'待定',deliverables:{type:'flat',count:Number(data.get('count'))},
              note,coreBriefSummary:data.get('brief'),sampleStatus:data.get('sampleStatus'),
              lightingPreset:data.get('lighting'),reflectivity:'unknown',priority:'p1'}});
          return result.state==='approved'?'正式工单已登记，尚未占档。':'审核状态：'+(states[result.state]||result.state);
        });
      });
      action.append(node('h3','审核登记'),node('p',retry?'上次未登记。核对后可以重新确认；不会自动重试。':'登记成功后，再去排程确认具体时段。'),form);
    }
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
      form.addEventListener('submit',e=>{
        e.preventDefault();void interact(form,async data=>{
          await query(base+'/'+item.id+'/delivery',{color:data.get('color'),version:Number(data.get('version')),
            path:data.get('path'),confirmed:data.has('consent')});
          return '可领取路径已登记，通知状态请看申请记录。';
        });
      });
      action.append(node('h3','成片交付'),node('p','仅在有新成片可领取时登记路径。请勿通过新增版本重发通知。'),form);
    }
    if(action.childElementCount)card.append(action);
    next.append(card);
  }
  area.replaceChildren(next);if(show)status.textContent=items.length?'已更新最新申请。':'没有待查的申请。';
}
async function load(){
  try{await browserSession.init();if(!browserSession.authenticated){status.textContent='请先在 JSO 管理台登录。';return;}document.querySelector('#management-shell').dataset.authenticated='true';await refresh();}
  catch{status.textContent='无法读取审核队列，请确认 JSO 管理员身份。';}
}
async function movePage(target) {
  if(busy)return;
  busy=true;
  const before=cursors;cursors=target;previous.disabled=true;nextPage.disabled=true;
  try{await refresh();}catch{cursors=before;previous.disabled=cursors.length===1;nextPage.disabled=!nextCursor;status.textContent='未能翻页，请重试。';}
  finally{busy=false;}
}
previous.addEventListener('click',()=>{if(cursors.length>1)void movePage(cursors.slice(0,-1));});
nextPage.addEventListener('click',()=>{if(nextCursor)void movePage([...cursors,nextCursor]);});
document.querySelector('#refresh').addEventListener('click',()=>{if(!busy){cursors=[null];void load();}});
void load();
