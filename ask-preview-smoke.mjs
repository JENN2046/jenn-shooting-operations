import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
const dir=await mkdtemp('/tmp/jso-r4-browser-');
const browser=spawn('/usr/bin/google-chrome',['--headless','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:'ignore'});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<100;i++){try{const x=await fn();if(x)return x}catch{}await wait(100)}throw Error('Timed out waiting for fixture state')}
let ws;
try {
const port=(await until(()=>readFile(dir+'/DevToolsActivePort','utf8'))).split('\n')[0];
const pg=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page');
ws=new WebSocket(pg.webSocketDebuggerUrl);
await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no});
const pending=new Map();let next=0;
ws.onmessage=e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result)};
const CDP=(method,params={})=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{const r=await CDP('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};
await CDP('Network.enable');
const outbound=[];
ws.addEventListener('message',e=>{
 const m=JSON.parse(e.data);
 if(m.method==='Network.requestWillBeSent')outbound.push(m.params.request);
});
await CDP('Emulation.setDeviceMetricsOverride',{width:394,height:734,deviceScaleFactor:1,mobile:true});
await CDP('Page.navigate',{url:'http://127.0.0.1:42827/board'});
await until(()=>ev("!document.querySelector('#ask-jso').hidden&&!document.querySelector('#board').hidden"));
assert.equal(await ev("document.querySelector('#ask-jso').tagName"),'ASIDE');
const comp=await ev(`(() => {
 const box=s=>document.querySelector(s).getBoundingClientRect();
 return {brand:document.querySelector('.brand strong').textContent,
 foot:!!document.querySelector('.ask-foot'),
 gap:box('#ask-jso-prompts').top-box('#ask-jso-log .ask-bubble').bottom,
 input:document.querySelector('#ask-jso-input').tagName,
 inputHeight:box('#ask-jso-input').height};
})()`);
assert.deepEqual({...comp,gap:undefined,inputHeight:undefined},{brand:'拍摄排班',foot:false,gap:undefined,input:'TEXTAREA',inputHeight:undefined});assert.ok(comp.inputHeight>=66);
assert.ok(comp.gap>=0&&comp.gap<=14);

assert.match(await ev("document.querySelector('#calendar-title').innerText"),/10月12日/);
assert.equal(await ev("document.querySelector('#ask-jso-launch')===null&&document.querySelector('#ask-jso-close')===null"),true);
assert.match(await ev("document.querySelector('#ask-jso-scope').innerText"),/骑行小帽/);
await ev("document.querySelector('#ask-jso-prompts button').click()");
const transcript=()=>ev("document.querySelector('#ask-jso-log').innerText");
assert.match(await transcript(),/10 月 12 日 09:00–09:30/);
const shot=(name)=>CDP('Page.captureScreenshot',{format:'png'}).then(x=>writeFile(name,Buffer.from(x.data,'base64')));
await ev("document.querySelector('#ask-jso').scrollIntoView({block:'start'})");
await shot('ask-hover-mobile.png');
await ev('scrollTo(0,0)');
await shot('board-hover-mobile.png');
await ev("document.querySelector('[data-ask-role=collaborator]').click()");
assert.doesNotMatch(await transcript(),/我这单|骑行小帽/);
await ev("document.querySelector('#ask-jso-prompts button').click()");
assert.match(await transcript(),/还有 2 场/);
await ev("document.querySelector('#ask-jso-input').value='帮我取消';document.querySelector('#ask-jso-form').requestSubmit()");
assert.match(await transcript(),/不能改期或取消/);
await ev("document.querySelector('#ask-jso-input').value='其他客户电话';document.querySelector('#ask-jso-form').requestSubmit()");
assert.match(await transcript(),/不提供他人订单/);
await ev("document.querySelector('[data-ask-role=customer]').click()");
assert.match(await transcript(),/我这单什么时候拍/);
assert.doesNotMatch(await transcript(),/其他客户电话|还有 2 场/);
const check=()=>ev(`(() => {
 const ask=document.querySelector('#ask-jso'), r=ask.getBoundingClientRect(), c=document.querySelector('.calendar-area').getBoundingClientRect();
 return {right:r.left>=c.right,below:r.top>=c.bottom,sameTop:Math.abs(r.top-c.top)<2,
         fits:r.left>=0&&r.right<=innerWidth&&ask.scrollWidth<=ask.clientWidth,
         color:getComputedStyle(ask).backgroundColor,
         font:getComputedStyle(ask).fontFamily};
})()`);
for(const [width,height,mobile] of [[320,568,true],[394,734,true],[1440,900,false]]){
 await CDP('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
 await ev('scrollTo(0,0)');await wait(150);
 const x=await check();
 assert.equal(x.fits,true);assert.equal(x.color,'rgb(242, 237, 230)');assert.match(x.font,/Board XiHei/);
 if(mobile) assert.ok(x.below&&!x.right);
 else assert.ok(x.right&&x.sameTop&&!x.below);
 console.log(width,JSON.stringify(x));
}
await ev("document.querySelector('[data-ask-role=collaborator]').click()");
const height=()=>ev(`(() => {
 const r=s=>document.querySelector(s).getBoundingClientRect();
 const panel=r('#ask-jso'), cal=r('.calendar-scroll'), form=r('#ask-jso-form');
 const log=document.querySelector('#ask-jso-log');
 return {panel:panel.height,cal:cal.height,top:panel.top-cal.top,bottom:panel.bottom-cal.bottom,composerInside:form.bottom<panel.bottom,logScroll:log.scrollHeight>log.clientHeight};
})()`);
await until(async()=>Math.abs((await height()).bottom)<1);
const measureScreen=()=>ev(`(() => {
 const y=s=>document.querySelector(s).getBoundingClientRect().bottom;
 const h=s=>document.querySelector(s).getBoundingClientRect().height;
 return {officeEnd:y('.week-hour-end'),end:document.querySelector('.week-hour-end').textContent,
         composer:y('#ask-jso-form'),calendar:y('.calendar-scroll'),height:h('.calendar-scroll'),viewport:innerHeight};
})()`);
for(const [width,height] of [[1920,960],[1440,900],[1536,820]]){
 await CDP('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await ev('scrollTo(0,0)');
 await until(async()=>Math.abs((await heightCheck()).bottom)<1);
 const d=await measureScreen();
 assert.equal(d.end,'18:00');assert.ok(d.officeEnd<=height&&d.composer<=height&&d.calendar<=height,JSON.stringify(d));
 console.log('fit',width,height,JSON.stringify(d));
 if(width===1440){
  const gap=await ev("document.querySelector('#ask-jso').getBoundingClientRect().left-document.querySelector('.calendar-scroll').getBoundingClientRect().right");
  assert.equal(gap,32);

  const card=await ev(`(() => {
   const item=document.querySelector('.week-session');
   return {single:!item.classList.contains('overlap-session'),status:getComputedStyle(item.querySelector('.status-badge')).display};
  })()`);
  assert.ok(card.single&&card.status!=='none');
  await ev('document.fonts.ready.then(()=>true)');
  const legible=await ev(`(() => {
    const head=document.querySelector('.week-dayhead.today'), tally=head.querySelector('.day-count');
    const c=document.querySelector('.calendar-scroll').getBoundingClientRect();
    const cards=[...document.querySelectorAll('.week-session')].map(e=>{
      const name=e.querySelector('.session-name'),time=e.querySelector('.session-top');
      return {name:name.textContent, size:getComputedStyle(name).fontSize, fits:name.scrollWidth<=name.clientWidth,
       nameFirst:name.getBoundingClientRect().bottom<=time.getBoundingClientRect().top+.5};
    });
    return {headerBottom:head.getBoundingClientRect().bottom,tallyBottom:tally.getBoundingClientRect().bottom,
      leadSpace:c.top,grid:getComputedStyle(document.querySelector('.calendar-scroll')).getPropertyValue('--grid').trim(),cards};
  })()`);
  assert.ok(legible.headerBottom-legible.tallyBottom>=3&&legible.leadSpace<215);
  assert.equal(legible.grid,'#e5dbd0');
  assert.ok(legible.cards.length===2&&legible.cards.every(c=>c.nameFirst&&c.fits&&Number.parseFloat(c.size)>=13),JSON.stringify(legible));
  console.log('legibility',JSON.stringify(legible));await shot('ask-hover-1440x900.png');
 }
}
async function heightCheck(){return height();}

await CDP('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});
await until(async()=>Math.abs((await height()).bottom)<1);
const week=await height();assert.ok(Math.abs(week.top)<1&&Math.abs(week.panel-week.cal)<1&&week.composerInside);
await CDP('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});
await wait(180);await shot('ask-hover-desktop-week.png');
await ev("for(let i=0;i<18;i++)document.querySelector('#ask-jso-prompts button').click()");
const long=await height();assert.ok(Math.abs(long.bottom)<1&&long.logScroll&&long.composerInside);
console.log('week and extended conversation',JSON.stringify({week,long}));

await ev("document.querySelector('#view-month').click()");
await until(()=>ev("document.querySelector('#view-month').getAttribute('aria-pressed')==='true'&&!document.querySelector('#ask-jso').hidden"));
await until(async()=>{const m=await height();return Math.abs(m.bottom)<1&&Math.abs(m.cal-week.cal)>1;});
const month=await height();assert.ok(Math.abs(month.top)<1&&Math.abs(month.panel-month.cal)<1&&month.composerInside);
console.log('month',JSON.stringify(month));
assert.equal(await ev("getComputedStyle(document.querySelector('.calendar-day:not(.outside-month)')).backgroundColor"),'rgb(245, 240, 233)');
await shot('ask-hover-desktop-month.png');
const move=async (x,y)=>CDP('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
const center=s=>ev(`(() => {const r=document.querySelector(${JSON.stringify(s)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
await move(2,2);
await move(...await center('.month-session .session-summary'));
await until(()=>ev("document.querySelector('.month-session .session-float:popover-open')"));
await move(2,2);
await until(()=>ev("!document.querySelector('.session-float:popover-open')"));
await ev("document.querySelector('#view-week').click()");
await until(()=>ev("document.querySelector('.week-session .session-summary')"));
await CDP('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
await wait(200);
const before=await height();
await move(...await center('.week-session .session-summary'));
await until(()=>ev("document.querySelector('.week-session .session-float:popover-open')"));
const pos=await ev(`(() => {
 const f=document.querySelector('.session-float:popover-open'),r=f.getBoundingClientRect(),a=f.closest('.session-card').getBoundingClientRect();
 return {title:f.querySelector('h3').textContent,clear:r.left>=a.right||r.right<=a.left,inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight};
})()`);
assert.match(pos.title,/骑行小帽/);assert.ok(pos.clear&&pos.inside);
await move(...await center('.session-float:popover-open .session-hero-eyebrow'));
await wait(320);
assert.ok(await ev("document.querySelector('.session-float:popover-open')!==null"));
assert.ok(Math.abs((await height()).cal-before.cal)<1);
await until(()=>ev("document.querySelector('.session-float:popover-open img')?.naturalWidth>0"));
const preview=await ev(`(() => {
 const f=document.querySelector('.session-float:popover-open'),d=f.querySelector('details'),media=f.querySelector('.session-cover'),title=f.querySelector('h3'),pill=f.querySelector('.session-hero-zoom');
 return {open:d.open,detailsText:f.innerText,infoHeight:d.querySelector('.session-editorial-info').getBoundingClientRect().height,
  width:f.offsetWidth,photoWidth:media.offsetWidth,photoHeight:media.offsetHeight,titleY:title.getBoundingClientRect().bottom,photoTop:media.getBoundingClientRect().top,
  coverBottom:media.getBoundingClientRect().bottom,summaryTop:d.getBoundingClientRect().top,
  fit:getComputedStyle(f.querySelector('img')).objectFit,frameWidth:getComputedStyle(f).borderTopWidth,titleAlign:getComputedStyle(title).textAlign,
  titleSize:parseFloat(getComputedStyle(title).fontSize),pillY:pill.getBoundingClientRect().bottom,pill:getComputedStyle(pill).backgroundColor};
})()`);
assert.equal(preview.open,false);assert.equal(preview.infoHeight,0);assert.doesNotMatch(preview.detailsText,/拍摄要求/);
assert.ok(preview.titleY<preview.pillY&&preview.pillY<preview.photoTop&&preview.coverBottom<preview.summaryTop&&preview.width>=650);
assert.ok(preview.photoWidth/preview.width>.9&&preview.photoWidth/preview.photoHeight>1.5);
assert.equal(preview.fit,'contain');assert.equal(preview.frameWidth,'7px');assert.equal(preview.titleAlign,'center');assert.ok(preview.titleSize>=40);
assert.equal(preview.pill,'rgb(30, 27, 24)');console.log('reference 3 spacing and initially collapsed details',JSON.stringify(preview));
const coverState=()=>ev(`(() => {
 const f=document.querySelector('.session-float:popover-open'),c=f.querySelector('.session-cover');
 const img=[...c.querySelectorAll('.reference-item:not([hidden]) img')];
 return {names:img.map(i=>i.alt),ready:img[0]?.naturalWidth>0,count:c.querySelector('.session-cover-count').innerText,
 width:c.offsetWidth,height:c.offsetHeight,bodyScroll:window.scrollY,cardScroll:f.scrollTop};
})()`);
const click=async selector=>{
 const [x,y]=await center(selector);await move(x,y);
 for(const type of ['mousePressed','mouseReleased'])await CDP('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
};
const matte=()=>ev("document.querySelector('.session-float:popover-open .session-cover').style.getPropertyValue('--cover-matte')");
const initial=await coverState();
const firstMatte=await matte();assert.match(firstMatte,/^url\("blob:/);
assert.deepEqual(initial.names,['小帽轮廓示意.png']);assert.equal(initial.count,'1 / 2');

await click('.session-float:popover-open .session-cover-nav.next');
await until(async()=>{const s=await coverState();return s.ready&&s.count==='2 / 2'});
const second=await coverState();
assert.deepEqual(second.names,['帽檐走线示意.png']);assert.notEqual(await matte(),firstMatte);
for(const k of ['width','height','bodyScroll','cardScroll'])assert.equal(second[k],initial[k]);
await wait(220);await shot('JSO-Board-第二张-1920x1080.png');
await ev("document.querySelector('.session-float:popover-open .session-hero-zoom').click()");
await until(()=>ev("document.querySelector('.reference-lightbox[open]')?.getAttribute('aria-label')==='帽檐走线示意.png'"));
await ev("document.querySelector('.reference-lightbox[open]').close()");
await click('.session-float:popover-open .session-cover-nav.prev');
assert.equal((await coverState()).count,'1 / 2');
await ev("document.querySelector('.session-float:popover-open .session-cover-nav.prev').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
assert.equal((await coverState()).count,'2 / 2');
await click('.session-float:popover-open .session-editorial-summary');
await until(()=>ev("document.querySelector('.session-float:popover-open details')?.open"));
const expanded=await ev("document.querySelector('.session-float:popover-open details').innerText");
assert.match(expanded,/拍摄要求/);assert.match(expanded,/实际开拍/);
assert.equal((await coverState()).count,'2 / 2');await shot('JSO-Board-详情展开-1920x1080.png');
await ev("document.querySelector('.session-float:popover-open summary').click()");
await until(()=>ev("!document.querySelector('.session-float:popover-open details')?.open"));
console.log('next/previous, keyboard, current-image zoom and reversible bottom details verified');
await ev("document.activeElement?.blur();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.activeElement?.blur()");
await move(3,3);
await move(...await center('.week-session:nth-child(2) .session-summary'));
await until(()=>ev("document.querySelector('.session-float:popover-open h3')?.textContent.includes('皮革收纳盒')"));
assert.equal(await ev("!!document.querySelector('.session-float:popover-open .detail-task-media')"),false);
assert.ok(await ev("document.querySelector('.session-float:popover-open').offsetWidth<=485"));
assert.equal(await ev("!!document.querySelector('.session-float:popover-open .session-cover')"),false);
assert.equal(await ev("document.querySelector('.session-float:popover-open details').open"),false);
console.log('no-reference task renders without a spare column');
await move(2,2);
await until(()=>ev("!document.querySelector('.session-float:popover-open')"));
const tones=await ev(`(() => {
 const bg=s=>getComputedStyle(document.querySelector(s)).backgroundColor;
 return {grid:bg('.week-lane'), detail:bg('#session-dialog'), chat:bg('#ask-jso'), blocked:bg('.status-badge.blocked'), light:getComputedStyle(document.body).backgroundImage};
})()`);
assert.equal(tones.grid,'rgb(245, 240, 233)');assert.equal(tones.chat,'rgb(242, 237, 230)');assert.equal(tones.detail,tones.chat);assert.notEqual(tones.blocked,tones.chat);assert.match(tones.light,/radial-gradient/);
const blush=await ev(`(() => {
  const x=getComputedStyle(document.body,'::before');
  return {paint:x.backgroundImage,position:x.position,pointer:x.pointerEvents};
})()`);
assert.match(blush.paint,/at 3% 98%.*249, 194, 217, 0.36/);
assert.equal(blush.position,'fixed');assert.equal(blush.pointer,'none');
console.log('lower-left blush',JSON.stringify(blush));
console.log('whole Board palette',JSON.stringify(tones));
await shot('ask-hover-detail.png');
await CDP('Emulation.setDeviceMetricsOverride',{width:394,height:734,deviceScaleFactor:1,mobile:true});
await wait(260);
await ev("document.querySelector('.agenda-session .session-summary').click()");
await until(()=>ev("document.querySelector('#session-dialog[open] .reference-zoom img')?.naturalWidth>0"));
assert.equal(await ev("document.querySelector('#session-dialog details').open"),false);
assert.ok(await ev("document.querySelector('#session-dialog').getBoundingClientRect().right<=innerWidth"));
const dialogStyle=await ev(`(() => {
 const dialog=document.querySelector('#session-dialog'),frame=dialog.querySelector('.reference-three'),heading=dialog.querySelector('.dialog-heading'),close=dialog.querySelector('#close-session');
 return {edge:getComputedStyle(dialog).borderTopWidth,inner:getComputedStyle(frame).borderTopWidth,position:getComputedStyle(heading).position,closeWidth:close.offsetWidth,label:close.getAttribute('aria-label')};
})()`);
assert.deepEqual(dialogStyle,{edge:'6px',inner:'0px',position:'absolute',closeWidth:44,label:'关闭拍摄详情'});
const [mx,my]=await center('#session-dialog .session-cover .reference-zoom');
const finger=(x,y)=>({x,y});
await CDP('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[finger(mx+42,my)]});
await CDP('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[finger(mx,my)]});
await CDP('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[finger(mx-42,my)]});
await CDP('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
await until(()=>ev("document.querySelector('#session-dialog .session-cover-count').innerText==='2 / 2'"));
await wait(220);await shot('JSO-Board-R17-手机.png');
await ev("document.querySelector('#session-dialog summary').click()");
assert.match(await ev("document.querySelector('#session-dialog details').innerText"),/拍摄要求/);
await ev("document.querySelector('#close-session').click()");
assert.equal(await ev("document.querySelector('#session-dialog').open"),false);
console.log('394px mobile opens directly; swipe, details and close verified');
// A fresh desktop frame shows the preview without the scripted chat dialogue.
await CDP('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
await CDP('Page.reload',{ignoreCache:true});
await until(()=>ev("!document.querySelector('#ask-jso').hidden&&!document.querySelector('#board').hidden"));
await move(2,2);await move(...await center('.week-session .session-summary'));
await until(()=>ev("document.querySelector('.session-float:popover-open .session-cover').style.getPropertyValue('--cover-matte')"));
await wait(220);await shot('JSO-Board-R17-桌面.png');
assert.ok(outbound.every(r=>r.method==='GET'&&(r.url.startsWith('http://127.0.0.1:42827/')||r.url.startsWith('blob:http://127.0.0.1:42827/'))),JSON.stringify(outbound.filter(r=>r.method!=='GET'||!(r.url.startsWith('http://127.0.0.1:42827/')||r.url.startsWith('blob:http://127.0.0.1:42827/')))));
console.log('Board visible; customer/collaborator replies, separate history, declined writes and cross-scope requests, mobile column, desktop right rail and calendar interaction verified. No outgoing model or write requests.');
} finally {ws?.close();browser.kill();if(browser.exitCode===null && browser.signalCode===null) await new Promise(r=>{browser.once('exit',r);setTimeout(r,1500).unref()});await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:120});}
