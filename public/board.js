import { showMessage, dateKey, mondayOf, minutes, sessionState, layoutSessions } from './common.js?v=ui-20260922';

import {boardView,beijingParts} from './board-model.js';
import {referenceGallery,clearReferenceImages,retainReferenceImages} from './references.js?v=board-calendar-booking9';
let protocolVersion=1,token='',authEpoch=0,publicBoard=false;
const displayState=(session,tasks)=>protocolVersion===3?session.actualState:sessionState(session,tasks);
const today=()=>protocolVersion===3?new Date(beijingParts(new Date()).date+'T12:00:00'):new Date();
const $ = selector => document.querySelector(selector);
const calendar = $('#calendar');
const message = $('#message');
const board = $('#board');
const agenda = $('#day-agenda');
const mobile = matchMedia('(max-width: 760px)');
const labels = { live: '拍摄中', scheduled: '已排期', blocked:'受阻', completed: '已完成', cancelled: '已取消' };
const publicLabels={scheduled:'已安排',blocked:'拍摄暂缓',live:'拍摄中',completed:'已完成',cancelled:'已取消'};
const labelForCard=state=>(publicBoard?publicLabels:labels)[state]||'待更新';
let currentSnapshot;
let viewMode = 'week';
let anchorDate = new Date();
let openCard;
let pinnedCard;
let openTimer,closeTimer;
let popupCount=0;
let clockTimer;
const expandedPending=new Set();
let studioEnabled=false,studio=null,studioImpact=null;
async function setStudioEnabled(enabled,epoch,submission){
  studioEnabled=enabled;
  document.body.toggleAttribute('data-studio-panel',enabled);
  if(enabled&&!studio){
    const module=await import('./studio-coordination.js?v=studio-r9-workbench');
    if(epoch!==authEpoch)return;
    studio=module.bindStudioPanel({getDate:()=>dateKey(anchorDate),getToday:()=>beijingParts(new Date()).date});
    studioImpact=module.addStudioImpact;
    window.addEventListener('jso-session-changed',event=>{
      if(!event.detail?.authenticated){
        for(const el of document.querySelectorAll('.studio-impact [role=status]'))el.textContent='';
      }
    });
  }
  studio?.enable(enabled,submission);
}
async function studioProtectedRequest(path,init){
  if(token&&!publicBoard)return fetch(path,{...init,headers:{...init.headers,Authorization:'Bearer '+token},cache:'no-store'});
  const {browserSession}=await import('./browser-session.js');
  try{await browserSession.init();}catch{}
  if(browserSession.authenticated)return browserSession.request(path,init);
  return new Response(JSON.stringify({ok:false,code:'STUDIO_LOGIN_REQUIRED'}),{status:401});
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function maps(snapshot) {
  const taskById = new Map(snapshot.tasks.map(task => [task.id, task]));
  const sessionsByDate = new Map();
  snapshot.sessions.forEach(session => {
    const items = sessionsByDate.get(session.date) || [];
    items.push(session);
    sessionsByDate.set(session.date, items);
  });
  sessionsByDate.forEach(items => items.sort((a, b) => a.start.localeCompare(b.start)));
  return { taskById, sessionsByDate };
}

const publicLabel = value => value === '产品3D主图' ? '3D图' : value;

function taskType(task) {
  if(protocolVersion===3)return task.kind==='静物'?'静物 / '+(publicBoard?publicLabel(task.shootingSubtype):task.shootingSubtype):task.shootingSubtype==='细节'?'历史细节（未细分）':task.shootingSubtype;
  return [task.request?.productionType || '未分类', task.request?.shootingSubtype || task.kind].filter(Boolean).join(' · ');
}

function closeCard() {
  clearTimeout(openTimer); clearTimeout(closeTimer);
  if (openCard) {
    const float=openCard.querySelector('.session-float');
    if(typeof float?.hidePopover==='function'&&float.matches(':popover-open'))float.hidePopover();
    openCard.classList.remove('has-floating-preview');
    openCard.classList.remove('is-open');
    openCard.querySelector('.session-summary').setAttribute('aria-expanded', 'false');
    openCard.querySelector('.session-peek').hidden = true;
  }
  openCard = null;
  pinnedCard = null;
}

function canFloat(item){
  return publicBoard&&!mobile.matches&&typeof item.querySelector('.session-float')?.showPopover==='function';
}
function placeFloat(item,float){
  const anchor=item.getBoundingClientRect(), edge=12, gap=12;
  const viewport=document.documentElement.clientWidth;
  const cal=$('.calendar-scroll').getBoundingClientRect();
  const right=Math.min(viewport-edge,cal.right)-anchor.right-gap;
  const left=anchor.left-gap-Math.max(edge,cal.left);
  const viewportRight=viewport-edge-anchor.right-gap;
  const viewportLeft=anchor.left-gap-edge;
  const fits=(spaces,n)=>spaces.find(k=>k[1]>=n);
  const sides=[['right',right],['left',left],['right',viewportRight],['left',viewportLeft]];
  const wide=float.classList.contains('with-hero');
  const expanded=wide&&publicBoard;
  const target=expanded?Math.min(1040,Math.max(620,Math.round(viewport*.78)),viewport-2*edge):0;
  // Use the full screen when a Photo card would be squeezed into the calendar column.
  // Keep the anchor visible beside the card when it fits; otherwise open above/below it.
  const chosen=expanded?fits(sides,target):(fits(sides,wide?680:470)||fits(sides,470)||fits(sides,360));
  const width=expanded?target:Math.min(wide?720:485,chosen?.[1]??viewport-2*edge);
  float.style.width=width+'px';
  const h=float.offsetHeight;
  const x=chosen?(chosen[0]==='right'?anchor.right+gap:anchor.left-gap-width)
    : Math.max(edge,Math.min(expanded?(anchor.left+anchor.right-width)/2:anchor.left, viewport-width-edge));
  const below=innerHeight-edge-anchor.bottom-gap, above=anchor.top-edge-gap;
  const preferredY=chosen?anchor.top-5:(below>=h||expanded&&below>=above?anchor.bottom+gap:anchor.top-gap-h);
  const top=Math.max(edge,Math.min(preferredY,innerHeight-h-edge));
  float.style.left=x+'px';
  float.style.top=top+'px';
}
function deferFloatClose(item){
  clearTimeout(closeTimer);
  closeTimer=setTimeout(()=>{
    if(openCard!==item||pinnedCard===item||item.contains(document.activeElement)||item.matches(':hover')||$('.reference-lightbox[open]'))return;
    closeCard();
  },250);
}
function editorialContent(session,tasks,names,state,uid){
  const body=element('div','session-float-paper');
  const mast=element('div','session-hero-mast');
  const title=element('h3','',names||'拍摄场次');title.id=uid+'-title';
  const date=element('time','',session.date);date.dateTime=session.date;
  body.classList.add('visitor-card');
  const publicTypes=[...new Set(tasks.map(t=>t.publicType).filter(Boolean))];
  const eyebrow=element('p','visitor-card-kind',publicTypes.length===1?publicTypes[0]:'拍摄排期');
  const when=element('div','visitor-card-when');
  const dateParts=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'short',timeZone:'Asia/Shanghai'}).formatToParts(new Date(session.date+'T12:00:00+08:00'));
  date.textContent=dateParts.map(p=>p.type==='weekday'?' · '+p.value:p.value).join('');
  const range=element('span','visitor-card-range',session.start+'–'+session.end);
  const stateText=labelForCard(state);
  when.append(date,range,element('span','status-badge '+state,stateText));
  mast.append(eyebrow,title,when);
  body.append(mast);

  const refs=[...new Map(tasks.flatMap(t=>t.references||[]).map(ref=>[ref.id,ref])).values()];
  let frame;
  if(refs.length){
    const cover=element('div','session-cover');cover.setAttribute('role','region');cover.setAttribute('aria-label','拍摄参考图');
    frame=element('div','session-cover-frame');
    const gallery=referenceGallery(refs,()=>token,publicBoard,{inline:true,ordered:true,onPreviewChange:i=>show(i)});
    gallery.id=uid+'-images';
    cover.append(gallery);frame.append(cover);
    const layout=element('div','visitor-bento');
    const media=element('div','visitor-bento-media');
    media.append(frame);
    layout.append(mast,media);
    body.classList.add('visitor-card-with-image');
    body.append(layout);
    const prev=element('button','session-cover-nav prev','‹');
    const next=element('button','session-cover-nav next','›');
    const count=element('span','session-cover-count');
    count.setAttribute('aria-live','polite');
    for(const [el,label] of [[prev,'上一张参考图'],[next,'下一张参考图']]){
      el.type='button';el.setAttribute('aria-label',label);el.setAttribute('aria-controls',gallery.id);
    }
    let index=0;
    const active=()=>gallery.children[index];
    const refresh=()=>{
      const photo=active()?.querySelector('.reference-zoom img');
      // Use only the already loaded reference as a soft matte; the actual photo stays intact.
      if(photo?.naturalWidth&&photo.src.startsWith('blob:'))cover.style.setProperty('--cover-matte','url('+JSON.stringify(photo.src)+')');
      else cover.style.removeProperty('--cover-matte');
    };
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    let transition;
    const show=i=>{
      const direction=Math.sign(i-index);
      transition?.cancel();
      index=(i+refs.length)%refs.length;
      for(const [j,slot] of [...gallery.children].entries())slot.hidden=j!==index;
      count.textContent=(index+1)+' / '+refs.length;
      refresh();
      if(direction&&!motion.matches&&active()?.animate){
        const frame=active().querySelector('.reference-zoom');
        if(frame)transition=frame.animate(
          [{opacity:.64,transform:'translateX('+(direction*12)+'px)'},{opacity:1,transform:'translateX(0)'}],
          {duration:190,easing:'cubic-bezier(.2,.65,.25,1)'}
        );
      }
    };
    cover.addEventListener('load',refresh,true);
    cover.addEventListener('error',()=>queueMicrotask(refresh),true);
    if(refs.length>1){
      frame.classList.add('has-pagination');
      frame.append(prev,next,count);
      prev.addEventListener('click',()=>show(index-1));next.addEventListener('click',()=>show(index+1));
      frame.addEventListener('keydown',event=>{
        if(event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
        event.preventDefault();show(index+(event.key==='ArrowRight'?1:-1));
      });
      let finger;
      cover.addEventListener('touchstart',event=>{
        const t=event.touches[0];finger=event.touches.length===1?[t.clientX,t.clientY]:null;
      },{passive:true});
      cover.addEventListener('touchcancel',()=>{finger=null;},{passive:true});
      cover.addEventListener('touchend',event=>{
        if(!finger)return;
        const t=event.changedTouches[0],dx=t.clientX-finger[0],dy=t.clientY-finger[1];finger=null;
        if(Math.abs(dx)>40&&Math.abs(dx)>Math.abs(dy)*1.5)show(index+(dx<0?1:-1));
      },{passive:true});
    }
    show(0);
  }
  if(!refs.length)body.classList.add('visitor-card-no-image');
  return body;
}

function buildFloat(item,session,tasks,names,state){
  const node=element('div','session-float reference-three');
  if(tasks.some(t=>t.references?.length))node.classList.add('with-hero');
  const uid='session-float-'+(++popupCount);
  node.id=uid;
  node.renderEditorial=()=>editorialContent(session,tasks,names,state,uid);
  node.setAttribute('popover','manual');
  node.setAttribute('role','region');
  node.setAttribute('aria-labelledby',uid+'-title');
  node.addEventListener('pointerenter',()=>clearTimeout(closeTimer));
  node.addEventListener('pointerleave',()=>deferFloatClose(item));
  return node;
}
function expandCard(item) {
  if (openCard && openCard !== item) closeCard();
  clearTimeout(closeTimer);
  if(canFloat(item)){
    const float=item.querySelector('.session-float'),summary=item.querySelector('.session-summary');
    if(!float.matches(':popover-open')){
      if(!float.dataset.rendered){
        float.append(float.renderEditorial());
        float.dataset.rendered='yes';
      }
      float.showPopover();
    }
    placeFloat(item,float);
    item.classList.add('has-floating-preview');
    summary.setAttribute('aria-expanded','true');
    summary.setAttribute('aria-controls',float.id);
    openCard=item;return;
  }
  const bounds = item.getBoundingClientRect();
  const width = Math.min(248, innerWidth - 32 - bounds.width);
  item.style.setProperty('--peek-width', width + 'px');
  item.classList.toggle('expand-left', !mobile.matches && bounds.right + width > innerWidth - 24);
  item.classList.add('is-open');
  item.querySelector('.session-summary').setAttribute('aria-expanded', 'true');
  item.querySelector('.session-peek').hidden = false;
  openCard = item;
}

function sessionDetailContent(session,tasks,floating=false,includeReferences=true){
  const head = element('div', 'session-detail-meta');
  if(!floating)head.append(element('span','status-badge '+displayState(session,tasks),labels[displayState(session,tasks)]),
    element('p','','计划 '+session.date+' · '+session.start+'–'+session.end));
  head.append(element('p','',floating?'地点：'+(session.place||'待确认'):session.place||'地点待确认'));
  if(protocolVersion===3){
    head.append(element('p','','已确认预计结束：'+(session.confirmedForecast?beijingParts(session.confirmedForecast.estimatedEnd).time:'尚未确认')));
    for(const run of session.runs||[])head.append(element('p','','实际开拍：'+(run.startedAt?beijingParts(run.startedAt).time:'未发生')+'；实际完成：'+(run.completedAt?beijingParts(run.completedAt).time:'未发生')));
  }
  const sections = tasks.map(task => {
    const section = element('section', 'detail-task');
    const text=element('div','detail-task-copy');
    if(!floating||tasks.length>1)text.append(element('h3','',publicLabel(task.name)));
    text.append(element('p','muted',[taskType(task),task.sku].filter(Boolean).join(' · ')));
    const description = element('dl', 'detail-list');
    const request = task.request;
    const pairs = [['拍摄要求', task.deliver], ['客户', task.client], ['任务状态', { live:'拍摄中', blocked:'受阻', pending: '待排期', scheduled: '已排期', blocked:'受阻', completed: '已完成', cancelled: '已取消' }[task.status] || '未标记']];
    if (request) pairs.push(['提报人', request.requestedBy], ['期望日期', request.desiredDate], ['交付', [request.deliverableCount ? request.deliverableCount + ' 份' : '', request.aspectRatio, request.durationSeconds ? request.durationSeconds + ' 秒' : '', request.audioRequirement].filter(Boolean).join(' · ')], ['补充说明', request.note]);
    for (const [label, value] of pairs) {
      if (value) description.append(element('dt', '', label), element('dd', '', value));
    }
    text.append(description);
    section.append(text);
    if(includeReferences&&task.references?.length){
      const media=element('div','detail-task-media');
      if(floating){
        const h=element('h4','','拍摄参考');
        if(task.references.length>1)h.append(element('small','detail-media-count',task.references.length+' 张'));
        media.append(h);
      }
      const gallery=referenceGallery(task.references,()=>token,publicBoard,{inline:floating&&publicBoard,ordered:floating});
      if(floating&&task.references.length>1){
        gallery.classList.add('detail-media-scroll');
        gallery.tabIndex=0;
        gallery.setAttribute('role','region');
        gallery.setAttribute('aria-label','拍摄参考（'+task.references.length+' 张，可滚动查看）');
      }
      media.append(gallery);
      section.classList.add('has-references');
      if(floating)section.prepend(media);
      else section.append(media);
    }
    return section;
  });
  const list=floating?[...sections,head]:[head,...sections];
  if(session.note)list.push(element('h3','','场次备注'),element('p','preserve-lines',session.note));
  return list;
}

function showDetails(session,tasks){
  const dialog=$('#session-dialog'),target=$('#session-dialog-content');
  const editorial=publicBoard;
  const version=editorial?JSON.stringify([session,tasks]):'';
  if(editorial&&dialog.open&&dialog.dataset.version===version)return;
  dialog.dataset.sessionId=session.id;dialog.dataset.version=version;
  dialog.classList.toggle('session-editorial-dialog',editorial);
  closeCard();
  if(editorial){
    const wrapper=element('div','reference-three');
    wrapper.append(editorialContent(session,tasks,tasks.map(t=>publicLabel(t.name)).join(' / '),displayState(session,tasks),'session-modal-editorial'));
    target.replaceChildren(wrapper);
  }else target.replaceChildren(...sessionDetailContent(session,tasks));
  if(studioEnabled)studioImpact?.(target,session.id,studioProtectedRequest);
  if(!dialog.open)dialog.showModal();
}

function sessionElement(session, taskById, mode = 'week') {
  const tasks = session.ids.map(id => taskById.get(id)).filter(Boolean);
  const names = session.ids.map(id => { const name=taskById.get(id)?.name || id; return publicBoard?publicLabel(name):name; }).join(' / ');
  const state = displayState(session, tasks);
  const types = new Set(tasks.map(task => task.request?.productionType));
  const item = element('article', 'session-card ' + mode + '-session ' + (types.has('视频') ? 'video' : 'print') + ' state-' + state);
  item.dataset.sessionId = session.id;
  const summary = element('button', 'session-summary');
  summary.type = 'button';
  summary.setAttribute('aria-label', session.start + '至' + session.end + '，' + names + '，' + labelForCard(state) + '，展开详情');
  summary.setAttribute('aria-expanded', 'false');
  const top = element('span', 'session-top');
  top.append(element('time', '', session.start + '–' + session.end));
  const badge = element('span', 'status-badge ' + state, labelForCard(state));
  if (protocolVersion!==3&&state === 'live') badge.title = '按排班时间显示，不代表实际开拍确认';
  if (publicBoard) {
    item.classList.add('session-ticket');
    if (state === 'blocked') badge.textContent = '暂缓';
    const grid = element('span', 'session-ticket-grid');
    const title = element('strong', 'session-name', names);
    const type = mode === 'agenda' ? [...new Set(tasks.map(task => task.publicType).filter(Boolean))].join(' / ') : '';
    grid.append(title, badge);
    if (mode === 'agenda') grid.prepend(element('time', 'ticket-time', session.start + '–' + session.end));
    if (type) grid.append(element('span', 'ticket-type', type));
    summary.append(grid);
  } else summary.append(top, element('strong', 'session-name', names), badge);
  if(!item.classList.contains('session-ticket')&&protocolVersion===3&&session.confirmedForecast)summary.append(element('small','','预计 '+beijingParts(session.confirmedForecast.estimatedEnd).time));
  const peek = element('div', 'session-peek');
  peek.hidden = true;
  const detail = element('div', 'peek-meta');
  detail.append(element('span', 'peek-label', '拍摄详情'), element('p', '', [...new Set(tasks.map(taskType))].join(' / ')), element('p', 'muted', session.place || '地点待确认'));
  const more = element('button', 'text-button', '查看完整详情 ↗');
  more.type = 'button';
  more.addEventListener('click', () => showDetails(session, tasks));
  peek.append(detail, more);
  item.append(summary, peek);
  if(publicBoard&&mode!=='agenda')item.append(buildFloat(item,session,tasks,names,state));
  // Compact public lists open the same details on click, not a hover panel over the next card.
  const listDetails=publicBoard&&mode==='agenda';
  item.addEventListener('pointerenter', event => {
    if(event.pointerType!=='mouse'||mobile.matches||listDetails)return;
    if(canFloat(item)){
      clearTimeout(closeTimer);clearTimeout(openTimer);
      if(!pinnedCard&&openCard!==item)openTimer=setTimeout(()=>{if(item.isConnected)expandCard(item);},110);
    }else expandCard(item);
  });
  item.addEventListener('pointerleave', () => {
    if(canFloat(item)){
      clearTimeout(openTimer);
      if(openCard===item)deferFloatClose(item);
    }else if(openCard===item&&pinnedCard!==item&&!item.contains(document.activeElement))closeCard();
  });
  summary.addEventListener('focus', () => { if (!mobile.matches&&!listDetails) expandCard(item); });
  item.addEventListener('focusout', event => {
    if(!item.contains(event.relatedTarget)&&openCard===item){if(canFloat(item))deferFloatClose(item);else closeCard();}
  });
  summary.addEventListener('click', () => {
    if(publicBoard&&!canFloat(item)){showDetails(session,tasks);return;}
    if (pinnedCard === item) closeCard();
    else { expandCard(item); pinnedCard = item; }
  });
  return item;
}

function selectDay(date) {
  anchorDate = date;
  renderCalendar();
  const selected = calendar.querySelector('[aria-pressed="true"]');
  selected?.focus({ preventScroll: true });
}

function dayButton(date, className, text) {
  const button = element('button', className, text);
  button.type = 'button';
  const key = dateKey(date);
  button.setAttribute('aria-label', key + '，查看当日场次');
  button.setAttribute('aria-pressed', String(key === dateKey(anchorDate)));
  if (key === dateKey(today())) {
    button.classList.add('today');
    button.setAttribute('aria-current', 'date');
  }
  button.addEventListener('click', () => selectDay(date));
  return button;
}

function renderAgenda(taskById, sessionsByDate) {
  const sessions = sessionsByDate.get(dateKey(anchorDate)) || [];
  const title = element('div', 'section-title');
  title.append(element('h2', '', (anchorDate.getMonth() + 1) + '月' + anchorDate.getDate() + '日'), element('span', 'muted', sessions.length + ' 场拍摄'));
  agenda.replaceChildren(title, ...sessions.map(session => sessionElement(session, taskById, 'agenda')));
  if (!sessions.length) agenda.append(element('p', 'empty-state', '当天暂无拍摄安排'));
}

function renderWeek(taskById, sessionsByDate) {
  $('#calendar-weekdays').hidden = true;
  calendar.className = 'week-calendar';
  const start = mondayOf(anchorDate);
  const dates = Array.from({ length: 7 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
  $('#calendar-title').textContent = start.getFullYear() + '年' + (start.getMonth() + 1) + '月' + start.getDate() + '日 — ' + (dates[6].getMonth() + 1) + '月' + dates[6].getDate() + '日';
  const sessions = dates.flatMap(date => sessionsByDate.get(dateKey(date)) || []);
  const startHour = Math.min(9, ...sessions.map(session => Math.floor(minutes(session.start) / 60)));
  const endHour = publicBoard
    ? Math.max(18, ...sessions.map(session => Math.ceil(minutes(session.end) / 60)))
    : Math.max(19, ...sessions.map(session => Math.ceil(Math.max(minutes(session.end), minutes(session.start) + 60) / 60)));
  const offsetHour = hour => publicBoard ? 'calc(var(--board-hour, 64px) * '+hour+')' : hour * 64 + 'px';
  calendar.style.setProperty('--timeline-height', offsetHour(endHour-startHour));
  const corner = element('div', 'week-corner', '时间');
  const heads = dates.map((date, index) => {
    const button = dayButton(date, 'week-dayhead');
    const inner = element('span', 'dayhead-inner');
    inner.append(element('span', '', '周' + '一二三四五六日'[index]), element('strong', '', date.getDate()));
    const count = (sessionsByDate.get(dateKey(date)) || []).length;
    if (count) inner.append(element('small', 'day-count', count + ' 场'));
    button.append(inner);
    return button;
  });
  const hours = element('div', 'week-hours');
  for (let hour = startHour; hour < endHour + Number(publicBoard); hour += 1) {
    const label = element('span', '', String(hour).padStart(2, '0') + ':00');
    label.style.top = offsetHour(hour-startHour);
    if(publicBoard&&hour===endHour)label.classList.add('week-hour-end');
    hours.append(label);
  }
  const lanes = dates.map(date => {
    const lane = element('div', 'week-lane');
    layoutSessions(sessionsByDate.get(dateKey(date)) || [], publicBoard?20:60).forEach(({ session, column, columns }) => {
      const item = sessionElement(session, taskById);
      const length = minutes(session.end) - minutes(session.start);
      const startOffset = (minutes(session.start) - startHour * 60) / 60;
      item.style.top = publicBoard ? 'calc('+offsetHour(startOffset)+' + 1px)' : startOffset * 64 + 5 + 'px';
      item.style.height = publicBoard ? 'max(16px, calc('+offsetHour(length/60)+' - 2px))' : Math.max(54, length * 64 / 60 - 10) + 'px';

      item.style.left = 'calc(' + column * 100 / columns + '% + 5px)';
      item.style.width = 'calc(' + 100 / columns + '% - 10px)';
      if (minutes(session.end) - minutes(session.start) < 75) item.classList.add('short-session');
      if (columns > 1) item.classList.add('overlap-session');
      lane.append(item);
    });
    return lane;
  });
  calendar.replaceChildren(corner, ...heads, hours, ...lanes);
  $('#period-summary').textContent = sessions.length ? '本周 ' + sessions.length + ' 场拍摄' : '本周暂无拍摄安排';
}

const monthDayDialog = $('#month-day-dialog');
const monthInlineLimit = 2;
let monthDialogKey, monthDialogSignature;

function updateMonthDayDialog(key, sessions, taskById) {
  const signature = JSON.stringify([sessions, sessions.map(session => session.ids.map(id => taskById.get(id)))]);
  if (monthDialogKey === key && monthDialogSignature === signature) return;
  monthDialogKey = key;
  monthDialogSignature = signature;
  const [, month, day] = key.split('-');
  $('#month-day-title').textContent = Number(month) + '月' + Number(day) + '日 · ' + sessions.length + ' 场拍摄';
  $('#month-day-sessions').replaceChildren(...sessions.map(session => sessionElement(session, taskById, 'agenda')));
}

function renderMonth(taskById, sessionsByDate) {
  $('#calendar-weekdays').hidden = false;
  calendar.className = 'calendar-grid';
  const year = anchorDate.getFullYear();
  const month = anchorDate.getMonth();
  $('#calendar-title').textContent = year + '年' + (month + 1) + '月';
  const start = mondayOf(new Date(year, month, 1));
  const cells = [];
  let total = 0;
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    const sessions = sessionsByDate.get(dateKey(date)) || [];
    const cell = element('section', 'calendar-day' + (date.getMonth() !== month ? ' outside-month' : ''));
    const number = dayButton(date, 'calendar-date', date.getDate());
    number.setAttribute('aria-label', dateKey(date) + '，' + sessions.length + ' 场拍摄');
    cell.append(number);
    if (date.getMonth() === month) total += sessions.length;
    const list = element('div', 'month-sessions');
    const visible = publicBoard ? sessions.slice(0, monthInlineLimit) : sessions;
    list.append(...visible.map(session => sessionElement(session, taskById, 'month')));
    if (publicBoard && sessions.length > monthInlineLimit) {
      const key = dateKey(date);
      const count = sessions.length - monthInlineLimit;
      const more = element('button', 'secondary-button month-more', '另 ' + count + ' 场');
      more.type = 'button';
      more.dataset.monthMore = key;
      more.setAttribute('aria-label', key + '：另 ' + count + ' 场，查看当天全部场次');
      more.setAttribute('aria-haspopup', 'dialog');
      more.setAttribute('aria-controls', monthDayDialog.id);
      more.addEventListener('click', () => {
        closeCard();
        updateMonthDayDialog(key, sessions, taskById);
        monthDayDialog.showModal();
      });
      list.append(more);
    }
    cell.append(list);
    if (sessions.length) cell.append(element('span', 'month-count', sessions.length + ' 场'));
    cells.push(cell);
  }
  calendar.replaceChildren(...cells);
  $('#period-summary').textContent = total ? '本月 ' + total + ' 场拍摄' : '本月暂无拍摄安排';
}

function renderCalendar() {
  if (!currentSnapshot) return;
  closeCard();
  const { taskById, sessionsByDate } = maps(currentSnapshot);
  $('#view-week').setAttribute('aria-pressed', String(viewMode === 'week'));
  $('#view-month').setAttribute('aria-pressed', String(viewMode === 'month'));
  $('#previous-period').setAttribute('aria-label', viewMode === 'week' ? '上一周' : '上一月');
  $('#next-period').setAttribute('aria-label', viewMode === 'week' ? '下一周' : '下一月');
  if (viewMode === 'week') renderWeek(taskById, sessionsByDate);
  else renderMonth(taskById, sessionsByDate);
  renderAgenda(taskById, sessionsByDate);
  if (monthDayDialog.open) {
    const sessions = sessionsByDate.get(monthDialogKey) || [];
    if (sessions.length > monthInlineLimit) updateMonthDayDialog(monthDialogKey, sessions, taskById);
    else monthDayDialog.close();
  }
}

function renderPending(snapshot) {
  const scheduled = new Set(snapshot.sessions.flatMap(session => session.ids));
  const tasks = snapshot.tasks.filter(task => !scheduled.has(task.id) && task.status !== 'cancelled');
  const validIds=new Set(tasks.map(task=>task.id));
  for(const id of expandedPending)if(!validIds.has(id))expandedPending.delete(id);
  $('#pending-count').textContent = tasks.length;
  const cards = tasks.map(task => {
    const item = element('article', 'pending-task');
    const button = element('button', 'pending-summary');
    button.type = 'button';
    button.append(element('strong', '', task.name), element('span', 'muted', taskType(task)));
    if (task.request?.desiredDate) button.append(element('small', '', '期望 ' + task.request.desiredDate.slice(5).replace('-', '月') + '日'));
    const detail = element('div', 'pending-detail');
    detail.hidden = !expandedPending.has(task.id);
    detail.append(element('p', '', 'SKU · ' + task.sku), element('p', 'preserve-lines', task.deliver), element('p', 'muted', task.request?.requestedBy || task.client));
    button.setAttribute('aria-expanded', String(!detail.hidden));
    button.addEventListener('click', () => {
      detail.hidden = !detail.hidden;
      if(detail.hidden)expandedPending.delete(task.id);else expandedPending.add(task.id);
      button.setAttribute('aria-expanded', String(!detail.hidden));
    });
    detail.append(referenceGallery(task.references,()=>token,publicBoard));
    item.append(button, detail);
    return item;
  });
  $('#pending').replaceChildren(...cards);
  if (!tasks.length) $('#pending').append(element('p', 'empty-state', '暂无待排任务'), element('a', 'text-link', '提交拍摄需求 →'));
  const link = $('#pending .text-link');
  if (link) link.href = protocolVersion===3?'/manage':'/submit';
}

function clearBoardReadView(){
  board.hidden=true;currentSnapshot=null;clearReferenceImages();expandedPending.clear();clearInterval(clockTimer);
  monthDayDialog.close();$('#month-day-sessions').replaceChildren();monthDialogSignature=undefined;
  $('#session-dialog').close();$('#session-dialog-content').replaceChildren();$('#pending').replaceChildren();calendar.replaceChildren();agenda.replaceChildren();
}

async function loadBoard() {
  let epoch=authEpoch;
  $('#retry').hidden=true;showMessage(message,'正在读取排班…');
  try{
    const profile=await fetch('/api/client-profile',{credentials:'omit',cache:'no-store'});if(!profile.ok)throw Error('服务暂时不可用，请稍后重试。');
    const profileResult=await profile.json();if(epoch!==authEpoch)return;protocolVersion=profileResult.protocolVersion;
    const nextPublicBoard=protocolVersion===3&&profileResult.publicBoard===true;
    if(publicBoard!==nextPublicBoard){
      authEpoch++;epoch=authEpoch;token='';clearBoardReadView();$('#board-token').value='';$('#board-login').hidden=true;$('#board-logout').hidden=true;
    }
    publicBoard=nextPublicBoard;
    document.body.toggleAttribute('data-public-board',publicBoard);
    await setStudioEnabled(publicBoard&&profileResult.studioCoordination===true,epoch,profileResult.studioCoordinationSubmit===true);
    if(epoch!==authEpoch)return;
    if(protocolVersion===3){
      $('#create-order-link').href='/manage';$('#create-order-link').textContent='＋ 新建订单';$('#create-order-link').hidden=publicBoard;document.querySelector('.pending-panel').hidden=publicBoard;
      document.querySelector('.legend').textContent='北京时间 · 实际进度以开拍和完成记录为准';
      if(!token&&!publicBoard){clearBoardReadView();$('#board-login').hidden=false;showMessage(message,'请使用 Jenn 业务身份登录。');return;}
    }
    const response=await fetch(protocolVersion===3?(publicBoard?'/api/v3/public/board':'/api/v3/business/board'):'/api/v1/snapshot',{credentials:publicBoard?'omit':'same-origin',cache:'no-store',headers:!publicBoard&&token?{Authorization:'Bearer '+token}:{}});
    if(!response.ok)throw Error(response.status===401?'登录失效或令牌无效，请重新登录。':response.status===403?'没有此看板的访问权限。':'排班读取失败，请刷新重试。');
    const result=await response.json();if(epoch!==authEpoch)return;const detailId=$('#session-dialog').open?$('#session-dialog').dataset.sessionId:null;
    currentSnapshot=protocolVersion===3?boardView(result):result.snapshot;
    retainReferenceImages(currentSnapshot.tasks.flatMap(task=>task.references||[]));
    if(protocolVersion===3&&!board.dataset.loaded)anchorDate=today();
    board.dataset.loaded='yes';renderCalendar();if(publicBoard)$('#pending').replaceChildren();else renderPending(currentSnapshot);if(detailId){const selected=currentSnapshot.sessions.find(s=>s.id===detailId);if(selected)showDetails(selected,currentSnapshot.tasks.filter(t=>selected.ids.includes(t.id)));else $('#session-dialog').close();}
    $('#revision').textContent='数据版本 '+currentSnapshot.revision+' · 看板只读';board.hidden=false;
    $('#board-login').hidden=true;$('#board-logout').hidden=protocolVersion!==3||publicBoard;showMessage(message,'');
    clearInterval(clockTimer);clockTimer=setInterval(protocolVersion===3?loadBoard:updateLiveStates,30000);
  }catch(e){if(epoch!==authEpoch)return;clearBoardReadView();if(protocolVersion===3&&!publicBoard)$('#board-login').hidden=false;showMessage(message,e.message,'error');$('#retry').hidden=false;}
}
$('#board-login').addEventListener('submit',e=>{e.preventDefault();authEpoch++;clearReferenceImages();expandedPending.clear();token=$('#board-token').value;$('#board-token').value='';loadBoard();});
$('#board-logout').addEventListener('click',()=>{authEpoch++;token='';clearBoardReadView();$('#board-login').hidden=false;$('#board-logout').hidden=true;showMessage(message,'已退出。');});

function updateLiveStates() {
  if (!currentSnapshot) return;
  const { taskById } = maps(currentSnapshot);
  currentSnapshot.sessions.forEach(session => {
    const state = displayState(session, session.ids.map(id => taskById.get(id)).filter(Boolean));
    document.querySelectorAll('.session-card').forEach(item => {
      if (item.dataset.sessionId !== session.id) return;
      Object.keys(labels).forEach(key => item.classList.toggle('state-' + key, key === state));
      const badge = item.querySelector('.status-badge');
      badge.className = 'status-badge ' + state;
      badge.textContent = labelForCard(state);
      badge.title = state === 'live' ? '按排班时间显示，不代表实际开拍确认' : '';
      const names = session.ids.map(id => { const name=taskById.get(id)?.name || id; return publicBoard?publicLabel(name):name; }).join(' / ');
      item.querySelector('.session-summary').setAttribute('aria-label', session.start + '至' + session.end + '，' + names + '，' + labelForCard(state) + '，展开详情');
    });
  });
}

$('#view-week').addEventListener('click', () => { viewMode = 'week'; renderCalendar(); });
$('#view-month').addEventListener('click', () => { viewMode = 'month'; renderCalendar(); });
function movePeriod(direction) {
  anchorDate = viewMode === 'month'
    ? new Date(anchorDate.getFullYear(), anchorDate.getMonth() + direction, Math.min(anchorDate.getDate(), new Date(anchorDate.getFullYear(), anchorDate.getMonth() + direction + 1, 0).getDate()))
    : new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate() + direction * 7);
  renderCalendar();
}
$('#previous-period').addEventListener('click', () => movePeriod(-1));
$('#next-period').addEventListener('click', () => movePeriod(1));
$('#current-period').addEventListener('click', () => { anchorDate = today(); renderCalendar(); });
$('#retry').addEventListener('click', loadBoard);
$('#close-month-day').addEventListener('click', () => monthDayDialog.close());
monthDayDialog.addEventListener('close', () => {
  // The board can refresh while the dialog is open, replacing its originating button.
  if (board.hidden) return;
  const more = Array.from(calendar.querySelectorAll('[data-month-more]'))
    .find(button => button.dataset.monthMore === monthDialogKey && button.getClientRects().length);
  (more || $('#view-month')).focus({ preventScroll: true });
});
$('#close-session').addEventListener('click', () => $('#session-dialog').close());
$('#session-dialog').addEventListener('click', event => {
  const rect = event.currentTarget.getBoundingClientRect();
  if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) event.currentTarget.close();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && openCard && !$('.reference-lightbox[open]')) {
    openCard.querySelector('.session-summary').focus({ preventScroll: true });
    closeCard();
  }
});
document.addEventListener('click', event => { if (openCard && !openCard.contains(event.target) && !event.target.closest?.('.reference-lightbox')) closeCard(); });
mobile.addEventListener('change', closeCard);
function adjustOpenCard() {
  if (!openCard) return;
  if (!openCard.getClientRects().length) { closeCard(); return; }
  expandCard(openCard);
}
// ResizeObserver also covers the calendar column resizing without a viewport change.
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => { if (publicBoard) adjustOpenCard(); }).observe($('.calendar-area'));
}
window.addEventListener('resize', adjustOpenCard);
window.addEventListener('scroll',()=>{
 if(publicBoard&&openCard&&canFloat(openCard)){
  const rect=openCard.getBoundingClientRect();
  if(rect.bottom<0||rect.top>innerHeight)closeCard();
  else placeFloat(openCard,openCard.querySelector('.session-float'));
 }
},{passive:true});
loadBoard();
