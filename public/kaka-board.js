const api='/api/v3/kaka/',$=id=>document.getElementById(id);
const status=$('access-status'),layout=$('kaka-layout'),log=$('kaka-history'),chat=$('kaka-status');
const input=$('kaka-input'),send=$('kaka-send'),refresh=$('order-refresh');
const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
let busy=false;
function loseAccess(){
  layout.hidden=true;log.replaceChildren();input.value='';status.textContent='订单访问已失效，请通过已验证的渠道取得新邀请。';
}
async function call(path,body){
  const r=await fetch(api+path,{cache:'no-store',signal:AbortSignal.timeout(6500),
    ...(body&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  if(r.status===401){loseAccess();throw Error('access');}
  if(!r.ok)throw Error('unavailable');
  return r.json();
}
function el(tag,value){const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n;}
async function loadFacts(){
  const {facts}=await call('facts');
  $('order-name').textContent=facts.orderName;
  $('order-status').textContent=facts.status;
  $('order-sessions').replaceChildren(...facts.sessions.map(s=>el('li',
    time.format(new Date(s.startsAt))+' 至 '+time.format(new Date(s.endsAt))+' · '+s.state)));
  $('order-preparation').textContent=facts.preparation;
  $('order-observed').textContent='北京时间 · '+time.format(new Date(facts.observedAt))+' 更新';
}
function message(m){
  const n=el('article');n.className='kaka-message';n.dataset.role=m.role;
  n.append(el('small',m.role==='assistant'?'JSO 看板娘':'你'));
  const p=el('p');
  p.textContent=m.text||'';
  n.append(p);return n;
}
async function history(){
  const value=await call('history');log.replaceChildren(...value.messages.map(message));log.scrollTop=log.scrollHeight;
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function awaitOriginal(id){
  for(let i=0;i<60;i++){
    const r=await call('receipt/'+id);
    if(r.state==='completed'){await history();chat.textContent='';return;}
    if(['failed','cancelled','review_required'].includes(r.state)){chat.textContent='这次没收到回复，没有自动重发。';return;}
    await pause(500);
  }
  chat.textContent='暂时查不到原请求的回复，没有自动重发。';
}
refresh.addEventListener('click',async()=>{
  refresh.disabled=true;try{await loadFacts();}catch(e){if(e.message!=='access')$('order-observed').textContent='无法确认最新状态，请稍后刷新。';}finally{refresh.disabled=false;}
});
$('kaka-form').addEventListener('submit',async e=>{
  e.preventDefault();const text=input.value.trim();if(!text||busy)return;
  busy=true;send.disabled=true;
  const requestId=crypto.randomUUID();
  log.append(message({role:'user',text}));input.value='';log.scrollTop=log.scrollHeight;
  chat.textContent='等待 JSO 看板娘 回复…';
  try{
    try{await call('send',{requestId,text});}catch(e){if(e.message==='access')throw e;}
    await awaitOriginal(requestId);
  }catch(e){if(e.message!=='access')chat.textContent='暂时没拿到回执，没有自动重发。';}
  finally{busy=false;send.disabled=false;}
});
try{
  const invite=new URLSearchParams(location.hash.slice(1)).get('invite');
  if(invite){window.history.replaceState(null,'',location.pathname);await call('redeem',{invite});}
  await loadFacts();await history();layout.hidden=false;status.textContent='仅可查看你获授权的订单。';
}catch(e){if(e.message!=='access')status.textContent='订单对话暂不可用，请稍后重试。';}
