import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir=await mkdtemp(join(tmpdir(),'jso-board-'));
const browser=spawn(process.env.JSO_TEST_CHROME||'/usr/bin/google-chrome',['--headless','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:'ignore'});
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

const origin='http://127.0.0.1:42828';
async function openCard(width,height,mobile,view){
 await CDP('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
 await CDP('Page.navigate',{url:origin+'/board?view='+view});
 await until(()=>ev("!document.querySelector('#board').hidden&&!!document.querySelector('.week-session .session-summary')"));
 if(mobile){
  await ev("document.querySelector('.agenda-session .session-summary').click()");
  await until(()=>ev("!!document.querySelector('#session-dialog[open]')"));
  return '#session-dialog[open]';
 }
 const move=(x,y)=>CDP('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,pointerType:'mouse'});
 await move(2,2);
 const point=await ev("(()=>{const r=document.querySelector('.week-session .session-summary').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
 await move(...point);
 await until(()=>ev("!!document.querySelector('.session-float:popover-open')"));
 return '.session-float:popover-open';
}
for(const [width,height,mobile] of [[1920,1080,false],[1536,820,false],[1366,768,false],[1280,660,false],[394,734,true],[360,600,true]]){
 const scope=JSON.stringify(await openCard(width,height,mobile,'internal'));
 const run=code=>ev('(()=>{const p=document.querySelector('+scope+');'+code+'})()');
 await until(()=>run('return p?.querySelector(".reference-zoom img")?.naturalWidth>0;'));
 await wait(200);
 const sizes=await run('const info=p.querySelector(".session-editorial-info");const rect=s=>p.querySelector(s).getBoundingClientRect();const last=rect(".session-editorial-line:last-child");const photo=rect(".session-cover");return {fields:[...info.querySelectorAll("dt")].map(x=>x.textContent),text:info.innerText,disclosure:!!p.querySelector("details"),lines:info.querySelectorAll("li").length,end:last.bottom,viewport:Math.min(innerHeight,p.getBoundingClientRect().top+p.clientTop+p.clientHeight),left:rect(".prev").right,photoLeft:photo.left,photoRight:photo.right,right:rect(".next").left,fit:getComputedStyle(p.querySelector(".reference-zoom img")).objectFit};');
 assert.deepEqual(sizes.fields,['拍摄类型','客户','提报人','拍摄地点']);
 assert.match(sizes.text,/一号摄影棚/);assert.match(sizes.text,/准备提醒/);
 assert.equal(sizes.lines,3);assert.equal(sizes.disclosure,false);assert.equal(sizes.fit,'contain');
 assert.ok(sizes.end<=sizes.viewport+1,JSON.stringify(sizes));assert.ok(sizes.left<sizes.photoLeft&&sizes.photoRight<sizes.right);
 await run('p.querySelector(".next").click()');
 assert.equal(await run('return p.querySelector(".session-cover-count").textContent;'),'2 / 2');
 await run('p.querySelector(".prev").click()');
 assert.equal(await run('return p.querySelector(".session-cover-count").textContent;'),'1 / 2');
 console.log(width+'x'+height+' details visible, no image or control overlap');
}
const visitor=JSON.stringify(await openCard(1366,768,false,'public'));
assert.equal(await ev('!!document.querySelector('+visitor+').querySelector(".session-editorial-info,.session-cover")'),false);
const visitorStyle=await ev('(()=>{const p=document.querySelector('+visitor+'),ticket=document.querySelector(".week-session.session-ticket"), title=ticket.querySelector(".session-name"),g=ticket.querySelector(".session-ticket-grid"),r=title.getBoundingClientRect(),outer=g.getBoundingClientRect();return {paper:getComputedStyle(p).backgroundColor,inner:getComputedStyle(p.querySelector(".visitor-card")).backgroundColor,icon:getComputedStyle(g,"::after").backgroundImage,gradient:getComputedStyle(ticket).backgroundImage,time:!!g.querySelector("time"),center:(r.left+r.right-outer.left-outer.right)/2};})()');
assert.equal(visitorStyle.paper,'rgb(246, 244, 241)');
assert.equal(visitorStyle.inner,visitorStyle.paper);
assert.match(visitorStyle.gradient,/radial-gradient/);
assert.match(visitorStyle.icon,/image\/svg\+xml/);
assert.equal(visitorStyle.time,false);assert.ok(Math.abs(visitorStyle.center)<1);
const publicPayload=await (await fetch(origin+'/api/v3/public/board')).text();
assert.doesNotMatch(publicPayload,/requestedBy|SYNTHETIC-|previewPreparation|previewPlace|样例客户|样例提报人/);
assert.equal((await fetch(origin+'/api/v3/public/board',{method:'POST'})).status,405);
console.log('Visitor data remains a read-only public subset.');
} finally {ws?.close();browser.kill();if(browser.exitCode===null && browser.signalCode===null) await new Promise(r=>{browser.once('exit',r);setTimeout(r,1500).unref()});await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:120});}
