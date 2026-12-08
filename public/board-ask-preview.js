/* Isolated Board using Core Work. Sticker sources are scoped to the original reply. */
if (['http://127.0.0.1:42828','http://127.0.0.1:42829'].includes(location.origin)) {
 const $=id=>document.getElementById(id);
 const panel=$('ask-jso'),log=$('ask-jso-log'),input=$('ask-jso-input'),prompts=$('ask-jso-prompts');
 let mode='core-fixture';
 fetch('/api/demo/ask-mode').then(r=>r.ok?r.json():null).then(value=>{
  if(value?.mode==='isolated-kaka'){mode=value.mode;$('ask-jso-demo').textContent='样例数据 · 隔离 Kaka · 排期只读';paint()}
 }).catch(()=>{});
 const views={
  customer:{
   scope:'示例订单 · 骑行小帽',
   welcome:'你好！在这里可以查你这单的拍摄时间、进度和准备事项。',
   prompts:['我这单什么时候拍？','进行到哪了？','要准备什么？'],
  },
  collaborator:{
   scope:'示例排期 · 今日班次与交接',
   welcome:'你好！在这里可以查你负责范围内的排期和交接事项。',
   prompts:['今天还有几场？','下一场什么时候？','今天有什么交接？'],
  },
 };
 const history={customer:[],collaborator:[]};
 let role='customer';
 function element(tag,className,text){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text!==undefined)node.textContent=text;
  return node;
 }
 function bubble(who,text,parts,binding){
  const node=element('article','ask-bubble');
  node.dataset.who=who;
  node.append(element('small','',who==='you'?'你':who==='status'?'状态':mode==='isolated-kaka'?'Kaka':'Core 联调夹具'));
  const body=element('p','ask-reply');
  if(who==='assistant'&&Array.isArray(parts)&&binding){
   for(const part of parts){
    if(typeof part.text==='string'){body.append(document.createTextNode(part.text));continue}
    const unavailable=()=>element('span','ask-sticker-unavailable','表情包暂不可用');
    if(!Number.isInteger(part.sticker)){body.append(unavailable());continue}
    const img=element('img','ask-sticker');
    img.alt='Kaka 的表情包';
    img.decoding='async';
    img.addEventListener('error',()=>img.replaceWith(unavailable()),{once:true});
    img.src='/api/demo/ask/sticker?'+new URLSearchParams({...binding,index:String(part.sticker)});
    body.append(img);
   }
  }else body.textContent=text;
  node.append(body);
  return node;
 }
 const busy={customer:false,collaborator:false};
 async function send(raw){
  const target=role,text=raw.trim().slice(0,240);
  if(!text||busy[target])return;
  busy[target]=true;
  const requestId=crypto.randomUUID();
  const h=history[target];
  const record=['status','正在等待 Core 回执…',null,{role:target,requestId}];
  h.push(['you',text],record);
  input.value='';
  paint();
  try {
   const result=await fetch('/api/demo/ask',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({role:target,requestId,text}),signal:AbortSignal.timeout(5000)}).catch(()=>null);
   if(result&&!result.ok)throw Error('rejected');
   for(let i=0;i<70;i++){
    const status=await fetch('/api/demo/ask?'+new URLSearchParams({role:target,requestId}),{signal:AbortSignal.timeout(3500)});
    if(status.ok){
     const value=await status.json();
     if(value.state==='completed'&&typeof value.text==='string'){
      record[0]='assistant';record[1]=value.text;record[2]=value.parts;return;
     }
     if(['failed','cancelled','review_required','waiting_approval'].includes(value.state))throw Error('not completed');
    }
    await new Promise(r=>setTimeout(r,400));
   }
   record[1]='未能确认原请求的回复，已停止查询，没有重发。';
  }catch{record[1]='没有拿到回复，未自动重发。'}
  finally{busy[target]=false;if(role===target)paint()}
 }
 function paint(){
  const view=views[role];
  $('ask-jso-scope').textContent=view.scope;
  panel.querySelectorAll('[data-ask-role]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.askRole===role)));
  log.replaceChildren(bubble('status',view.welcome),prompts,...history[role].map(record=>bubble(...record)));
  prompts.replaceChildren(...view.prompts.map(label=>{
   const b=element('button','',label);b.type='button';b.addEventListener('click',()=>send(label));return b;
  }));
  $('ask-jso-form').querySelector('[type=submit]').disabled=busy[role];
  log.scrollTop=log.scrollHeight;
 }
 panel.querySelectorAll('[data-ask-role]').forEach(b=>b.addEventListener('click',()=>{
  if(b.dataset.askRole!==role){role=b.dataset.askRole;paint();}
 }));
 $('ask-jso-form').addEventListener('submit',e=>{e.preventDefault();send(input.value);});
 input.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){
   e.preventDefault();if(input.value.trim())$('ask-jso-form').requestSubmit();
  }
 });
 document.body.dataset.askPreview='on';
 paint();
 panel.hidden=false;
 const calendar=document.querySelector('.calendar-scroll');
 if(calendar&&typeof ResizeObserver==='function'){
  const sync=()=>{
   const h=calendar.getBoundingClientRect().height;
   if(h>0&&panel.style.getPropertyValue('--ask-calendar-height')!==h+'px'){
    panel.style.setProperty('--ask-calendar-height',h+'px');
    if(panel.dataset.matchCalendarHeight!=='true')panel.dataset.matchCalendarHeight='true';
   }
  };
  new ResizeObserver(sync).observe(calendar,{box:'border-box'});
  sync();
 }
}
