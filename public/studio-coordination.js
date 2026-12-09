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
  const input=panel.querySelector('input'), submit=form.querySelector('button');
  const log=panel.querySelector('.studio-thread'), status=panel.querySelector('.studio-status');
  const options=panel.querySelector('.studio-options'), jump=document.getElementById('studio-jump');
  jump?.addEventListener('click',()=>input.focus());
  let context={},epoch=0,controller;
  const append=(text,who)=>{const p=node('p',text);if(who==='user')p.className='studio-user';log.append(p);while(log.children.length>10)log.firstChild.remove();log.scrollTop=log.scrollHeight;};
  const clear=()=>{epoch++;controller?.abort();context={};log.replaceChildren();options.replaceChildren();status.textContent='';input.value='';submit.disabled=false;};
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
      if(!result.options.length){append('这段时间放不下这次拍摄和拍后缓冲。可以换一天或缩短时长再查。');return;}
      append('目前有这些可申请的时段，已留 '+result.bufferMinutes+' 分钟拍后缓冲。只是估算，未排期。');
      for(const item of result.options){
        const label=bj.format(new Date(item.start))+'–'+hour.format(new Date(item.end));
        const button=node('button',label);button.type='button';button.className='secondary-button';button.setAttribute('aria-pressed','false');
        button.addEventListener('click',()=>{for(const b of options.children)b.setAttribute('aria-pressed',String(b===button));status.textContent='已选 '+label+'，未提交，也未改排期。';});
        options.append(button);
      }
    }catch{if(gen===epoch)append('刚才没有查到结果，请再试。没有提交或改排期。');}
    finally{if(gen===epoch){submit.disabled=false;if(!status.textContent.startsWith('已选'))status.textContent='';}}
  });
  return {enable(on){if(!on&&!panel.hidden)clear();panel.hidden=!on;if(jump)jump.hidden=!on;},clear};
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
