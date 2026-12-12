const endpoint = './shooting-intake';
const form = document.querySelector('#shooting-request');
const variants = document.querySelector('#variants');
const template = document.querySelector('#variant');
const status = document.querySelector('#submission-status');
const details = document.querySelector('#receipt-details');
const check = document.querySelector('#check-receipt');
const next = document.querySelector('#new-request');
const key = 'jso.studio.shooting.pending.v1';
form.elements.files.addEventListener('change',()=>{
  const summary=document.querySelector('#file-summary');
  summary.replaceChildren(...Array.from(form.elements.files.files,file=>{
    const item=document.createElement('li');item.textContent=file.name;return item;
  }));
});
let requestId = sessionStorage.getItem(key) || crypto.randomUUID();
let busy = false;
let receiptOnly = Boolean(sessionStorage.getItem(key));
let variantSequence=0;
const missingShots='还有颜色未选择图种，已定位到首次需要补填的颜色。';
function markShots(row,missing){
  const warning=row.querySelector('[data-shot-error]');
  const color=row.querySelector('[data-field=color]').value.trim();
  const name=row.querySelector('[data-variant-number]').textContent;
  warning.hidden=!missing;
  warning.textContent=missing?name+(color?'（'+color+'）':'')+'：请选择至少一种图。':'';
  for(const box of row.querySelectorAll('.shot-options input')){
    if(missing){box.setAttribute('aria-invalid','true');box.setAttribute('aria-describedby',warning.id);}
    else{box.removeAttribute('aria-invalid');box.removeAttribute('aria-describedby');}
  }
}
function bindDates(root){
  for(const button of root.querySelectorAll('[data-date-picker]')){
    const input=button.parentElement.querySelector('input[type=date]');
    button.addEventListener('click',()=>{
      input.focus();
      try{input.showPicker?.();}catch{/* Input stays focused for keyboard/mobile fallback. */}
    });
  }
}
function syncRows(){
  [...variants.children].forEach((row,index)=>{
    row.querySelector('[data-variant-number]').textContent='颜色 '+(index+1);
    row.querySelector('[data-remove]').hidden=variants.children.length===1;
    if(!row.querySelector('[data-shot-error]').hidden)markShots(row,true);
  });
  if(status.textContent===missingShots&&!variants.querySelector('[data-shot-error]:not([hidden])'))message('');
  document.querySelector('#add-variant').disabled=variants.children.length>=12;
}
bindDates(form);

function addVariant() {
  if (busy || variants.children.length >= 12) return;
  const row = template.content.firstElementChild.cloneNode(true);
  const sample = row.querySelector('[data-field=sample]'), eta = row.querySelector('[data-field=sampleEta]');
  eta.id='sample-eta-'+(++variantSequence);
  row.querySelector('[data-eta-label]').htmlFor=eta.id;
  row.querySelector('[data-shot-error]').id='shot-error-'+variantSequence;
  const shotGroup=row.querySelector('.shot-group');
  shotGroup.addEventListener('change',()=>{
    if(shotGroup.querySelector('input:checked'))markShots(row,false);
    if(status.textContent===missingShots&&!variants.querySelector('[data-shot-error]:not([hidden])'))message('');
  });
  row.querySelector('[data-field=color]').addEventListener('input',()=>{
    if(!row.querySelector('[data-shot-error]').hidden)markShots(row,true);
  });
  eta.addEventListener('change',()=>{if(eta.value)sample.value='pending';});
  sample.addEventListener('change',()=>{if(sample.value!=='pending')eta.value='';});
  row.querySelector('[data-remove]').addEventListener('click',()=>{if(!busy&&variants.children.length>1){row.remove();syncRows();}});
  bindDates(row);
  variants.append(row);
  syncRows();
}
function message(text) { status.textContent=text; }
function renderReceipt(receipt,summary,lines) {
  const phases={received:'申请已收到，尚未占档',approved:'工作室已审核，尚未确认排期',scheduled:'已正式排期',
    shooting_completed:'拍摄已完成，成片尚未全部交付',order_closed:'工单已关闭',review_required:'审核待处理',review_unknown:'审核结果待核对'};
  summary.textContent=(receipt.delivery?.state==='delivered'?'成片已交付':phases[receipt.state]||'申请进度待核对')+'。编号：'+receipt.id;
  lines.replaceChildren();
  const line=text=>{const item=document.createElement('li');item.textContent=text;lines.append(item);};
  const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  if(receipt.request?.desiredDate)line('期望交付：'+receipt.request.desiredDate);
  for(const session of receipt.sessions??[])line('已确认拍摄（北京时间）：'+time.format(new Date(session.startsAt))+' 至 '+time.format(new Date(session.endsAt)));
  for(const item of receipt.delivery?.items??[])line(item.color+'（第 '+item.version+' 版）：'+item.path+
    ({pending:'，待通知',not_sent:'，通知未发出',superseded:'，已被新版替代',unknown:'，通知结果待核对',accepted:'，钉钉已接收通知'}[item.notification]||''));
}
function showReceipt(receipt) {
  renderReceipt(receipt,status,details);
  form.hidden=true; check.hidden=true; next.hidden=false;
  sessionStorage.removeItem(key);
}
function showCheck(text) { form.hidden=true; check.hidden=false; next.hidden=true; message(text); }
async function readReceipt() {
  if(busy)return;
  busy=true;check.disabled=true;
  try {
    const r=await fetch(endpoint+'?id='+encodeURIComponent(requestId),{cache:'no-store'});
    if(r.ok) showReceipt(await r.json());
    else if(r.status===404) {
      receiptOnly=false;sessionStorage.removeItem(key);form.hidden=false;check.hidden=true;
      message('未找到已保存的申请。可以用原编号重新确认提交。');
    } else message('暂时无法查询，请保留原编号，稍后再查。');
  }catch{message('查询没有确认，请保留原编号。');}
  finally{busy=false;check.disabled=false;}
}
document.querySelector('#add-variant').addEventListener('click',addVariant);
check.addEventListener('click',readReceipt);
document.querySelector('#lookup-request').addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  const id=new FormData(event.currentTarget).get('id')?.trim();
  const summary=document.querySelector('#lookup-status'),lines=document.querySelector('#lookup-details');
  lines.replaceChildren();
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)){summary.textContent='申请编号格式不正确。';return;}
  summary.textContent='正在查进度…';
  busy=true;
  try{
    const r=await fetch(endpoint+'?id='+encodeURIComponent(id),{cache:'no-store'});
    if(r.ok)renderReceipt(await r.json(),summary,lines);
    else summary.textContent='没有查到这笔申请，请核对编号和登录账号。';
  }catch{summary.textContent='暂时无法查询。';}
  finally{busy=false;}
});
next.addEventListener('click',()=>location.reload());
addVariant();
if(receiptOnly)showCheck('上一次提交结果尚未确认。请先查原申请，不要另建。');

form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||receiptOnly)return;
  const data=new FormData(form);
  const rows=[...variants.children];
  const selected=rows.map(row=>({
    color:row.querySelector('[data-field=color]').value.trim(),
    shots:[...row.querySelectorAll('input:checked')].map(input=>input.value),
    sample:row.querySelector('[data-field=sample]').value,
    sampleEta:row.querySelector('[data-field=sampleEta]').value||null
  }));
  selected.forEach(({shots},i)=>markShots(rows[i],!shots.length));
  const missing=selected.findIndex(row=>!row.shots.length);
  if(missing!==-1){
    message(missingShots);
    const group=rows[missing].querySelector('.shot-group');
    group.scrollIntoView({block:'center',behavior:'instant'});
    group.querySelector('input').focus({preventScroll:true});
    return;
  }
  const files=[...form.elements.files.files];
  if(files.length>10||files.reduce((n,f)=>n+f.size,0)>40*1024*1024){message('最多 10 个附件，合计不超过 40 MB。');return;}
  const attachmentIds=[];
  busy=true;
  try{
    for(const file of files){
      message('正在保存附件：'+file.name);
      const kind=file.type.startsWith('image/')?'image':'attachment';
      const query=new URLSearchParams({id:requestId,kind});
      const r=await fetch(endpoint+'/uploads?'+query,{method:'POST',headers:{
        'Content-Type':file.type||'application/octet-stream','X-File-Name':encodeURIComponent(file.name)
      },body:file});
      if(!r.ok)throw Error('upload');
      const outcome=await r.json();
      attachmentIds.push(outcome.upload.id);
    }
    const submission={id:requestId,sku:String(data.get('sku')).trim(),desiredDate:String(data.get('desiredDate')),
      variants:selected,note:String(data.get('note')).trim(),attachmentIds:[...new Set(attachmentIds)]};
    sessionStorage.setItem(key,requestId);
    receiptOnly=true;
    message('正在提交申请…');
    const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(submission)});
    if(r.ok){showReceipt(await r.json());return;}
    if([400,403,413,415].includes(r.status)){
      receiptOnly=false;sessionStorage.removeItem(key);message('申请未保存。请检查填写内容、附件权限或文件大小。');return;
    }
    showCheck('提交结果未确认，请先查询原申请。');
  }catch{
    if(receiptOnly)showCheck('提交结果未确认，请先查询原申请。');
    else message('附件未能全部保存，申请还未提交。请检查文件后再试。');
  }finally{busy=false;}
});
