/* Interaction preview only. No model, network requests, persistent history or write capability. */
if (location.origin === 'http://127.0.0.1:42828') {
 const $=id=>document.getElementById(id);
 const panel=$('ask-jso'),log=$('ask-jso-log'),input=$('ask-jso-input'),prompts=$('ask-jso-prompts');
 const views={
  customer:{
   scope:'示例订单 · 骑行小帽',
   welcome:'你好！在这里可以查你这单的拍摄时间、进度和准备事项。',
   prompts:['我这单什么时候拍？','进行到哪了？','要准备什么？'],
   reply(kind){
    return ({time:'示例订单「骑行小帽」已排在 10 月 12 日 09:00–09:30（北京时间）。',status:'示例订单「骑行小帽」已确认排期，目前受阻，正等样品确认。',prep:'请确认帽檐走线、侧标与布纹的要求。若有更新的拍摄参考，可以在拍摄前发给 Jenn。'})[kind];
   },
  },
  collaborator:{
   scope:'示例排期 · 今日班次与交接',
   welcome:'你好！在这里可以查你负责范围内的排期和交接事项。',
   prompts:['今天还有几场？','下一场什么时候？','今天有什么交接？'],
   reply(kind){
    return ({time:'示例排期的下一场是 09:50–10:20（北京时间）。',status:'示例排期还有 2 场：09:00–09:30、09:50–10:20。首场受阻，第二场待开始。',prep:'示例交接：首场确认样品与参考图，拍完后把选片备注交给修图同事。'})[kind];
   },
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
 function bubble(who,text){
  const node=element('article','ask-bubble');
  node.dataset.who=who;
  node.append(element('small','',who==='you'?'你':'样板回复'),element('p','',text));
  return node;
 }
 function answer(text){
  if(/改期|取消|更改|改到|调整|帮我改/.test(text))return '这里仅查询，不能改期或取消。需要变更请联系 Jenn。';
  if(/他人|别人|其他客户|全部客户|所有订单|联系方式|电话|内部|密码|token/i.test(text))return '这个视角不提供他人订单、联系方式或内部资料。';
  const kind=/交接|准备|要带|样品|参考/.test(text)?'prep'
    :/几场|进度|状态|做到哪|进行到哪|还有|拍完/.test(text)?'status'
    :/什么时候|几点|哪天|下一场|排期|时间/.test(text)?'time':null;
  return (kind&&views[role].reply(kind))||'这版是交互样板。可以先试上面三种问题；正式接入后由 JSO Agent 回复。';
 }
 function send(raw){
  const text=raw.trim().slice(0,240);
  if(!text)return;
  const response=answer(text);
  history[role].push(['you',text],['assistant',response]);
  log.append(bubble('you',text),bubble('assistant',response));
  input.value='';
  log.scrollTop=log.scrollHeight;
 }
 function paint(){
  const view=views[role];
  $('ask-jso-scope').textContent=view.scope;
  panel.querySelectorAll('[data-ask-role]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.askRole===role)));
  log.replaceChildren(bubble('assistant',view.welcome),prompts,...history[role].map(([who,text])=>bubble(who,text)));
  prompts.replaceChildren(...view.prompts.map(label=>{
   const b=element('button','',label);b.type='button';b.addEventListener('click',()=>send(label));return b;
  }));
  input.value='';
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
