// Optional browser regression. A synthetic read-only loopback only, no saved data.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {createHttpApp} from '../src/http-app.mjs';
import {publicFixture} from '../tests/support/public-board-fixture.mjs';

const chrome=createRequire(import.meta.url)(process.env.JSO_PUPPETEER_MODULE||'puppeteer-core');
const fixture=await publicFixture();
const now=Date.parse('2026-10-12T07:00:00+08:00');
const store=fixture.server.store;
const app=createHttpApp({store,publicBoardEnabled:true,studioCoordinationEnabled:true,studioClock:()=>now,
  studioCapBufferAtBlockEnd:true,studioOvertimePreview:true});
const before=store.db.prepare('SELECT count(*) n FROM schedule_items').get().n;
const writes=[];
const server=createServer((req,res)=>{
  if(req.method==='GET')return void app(req,res);
  writes.push(req.url);res.writeHead(405).end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const availability='/api/v3/studio-coordination/availability';
const requested=(day,utc,duration)=>({path:availability,params:{date:'2026-10-'+day,band:'any',
  duration:String(duration),startsAt:'2026-10-'+day+'T'+utc+':00.000Z'}});
const recent=duration=>({path:availability+'-range',params:{band:'any',duration:String(duration),split:'0'}});
const seed=['明天下午两点到五点',requested('13','06:00',180)];
const blockedZone=['后天伦敦时间14:00至17:00',null,/时区/];
const conflict=['后天下午四点到七点，拍两小时',null,/180 分钟.*120 分钟/];
const cases=[
  ['date edits preserve a pending duration and do not accept an unchosen boundary',[
    seed,['改成两小时',null,/保留开始时间/],['后天呢',null,/2026-10-14.*120 分钟/],
    ['是',null,/120 分钟/],['保留开始时间',requested('14','06:00',120)]]],
  ['polite explicit object change discards the pending boundary',[
    seed,['改成两小时',null],['想改成另外一款要90分钟',recent(90)],
    ['保留开始时间',null],['后天下午三点到四点',requested('14','07:00',60)]]],
  ['stopping the old subject in the previous clause cannot revive its clock',[
    seed,['改成两小时',null],['先不要继续，另外一个工单要90分钟',recent(90)],
    ['保留开始时间',null]]],
  ['the active new clause never borrows the old clause date or clock',[
    seed,['明天下午那个先放一放，另一个工单要90分钟',recent(90)],
    ['另一个时间呢',null]]],
  ['explicit paused subject cannot restart from a later date-only turn',[
    seed,['这个先放一放',null,/停止/],['后天呢',null,/新工单/],
    ['后天下午三点到四点',requested('14','07:00',60)]]],
  ['object descriptors start over, but its later date-only edit remains precise',[
    seed,['换成蓝款，10月15日下午四点开始，拍45分钟',requested('15','08:00',45)],
    ['后天呢',requested('14','08:00',45)],['白款呢',null,/拍多久/],['拍一小时',recent(60)]]],
  ['ordinary natural-language submissions are not a lookup or a real write',[
    seed,['我想提交后天下午两点开始拍三小时的申请',null,/没有替你提交申请.*没有占档/],
    ['后天呢',null,/上一条不是查档请求/],['后天下午三点到四点',requested('14','07:00',60)]]],
  ['marked foreign clock without the word timezone never reaches the calendar',[
    seed,['明天按温哥华14:00到17:00',null,/时区/],
    ['改成两小时',null,/时区/],['明天用北京时间14:00到16:00',requested('13','06:00',120)]]],
  ['an open-ended place-time label cannot become a Beijing lookup',[
    seed,['后天内罗毕时间14:00至16:00',null,/时区/],
    ['改成两小时',null,/时区/],['后天用北京时间16:00到18:00',requested('14','08:00',120)]]],
  ['explicitly denying Beijing time cannot be interpreted as confirming it',[
    seed,['后天14:00到16:00，不按北京时间',null,/时区/],
    ['是',null,/时区/],['后天按北京当地的时间16:00到18:00',requested('14','08:00',120)]]],
  ['unresolved zone independent of duration',[seed,blockedZone,['改成两小时',null,/时区/],['是',null,/时区/],
    ['后天下午四点到六点',null,/时区/],['后天用北京时间16:00到18:00',requested('14','08:00',120)]]],
  ['new order replaces unresolved scope',[seed,blockedZone,['另外一款要90分钟',recent(90)]]],
  ['two hard constraints resolve together',[
    ['10月14日到10月16日下午两点到五点，拆成三段',null,/日期范围/],
    ['只查10月14日下午两点到五点',null],
    ['只查10月14日下午两点到五点，不跨天',requested('14','06:00',180)]]],
  ['explicitly rejected order cannot inherit',[seed,['不是这张单，别帮我操作',null,/停止/],
    ['后天呢',null,/新工单/],['后天下午三点到五点',requested('14','07:00',120)]]],
  ['conflicting duration cannot resurrect previous interval',[seed,conflict,['改成两小时',null,/不同/],
    ['保留开始时间',null,/不同/],['后天下午四点到六点',requested('14','08:00',120)]]],
  ['explicit whole-interval selection uses only the contested new date',[seed,conflict,
    ['按整段查',requested('14','08:00',180)]]],
  ['time-zone correction keeps unrelated explicit rejection',[
    ['明天下午三点到七点，不考虑加班',requested('13','07:00',240)],
    blockedZone,['后天用北京时间15:00到19:00',requested('14','07:00',240),/明确不加班/]]]
];
let browser;
try{
  browser=await chrome.launch({headless:true,executablePath:process.env.JSO_CHROME_EXECUTABLE||'/usr/bin/google-chrome',
    args:['--disable-background-networking','--disable-sync','--no-first-run']});
  for(const [name,turns] of cases){
    const ctx=await browser.createBrowserContext();
    try{
      const page=await ctx.newPage(),reads=[];
      page.setDefaultTimeout(5500);
      await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
      await page.evaluateOnNewDocument(stamp=>{
        window.Date=new Proxy(Date,{construct(target,args,newTarget){
          return Reflect.construct(target,args.length?args:[stamp],newTarget);
        },get(target,key){return key==='now'?()=>stamp:Reflect.get(target,key);}});
      },now);
      await page.setRequestInterception(true);
      page.on('request',request=>{
        const url=new URL(request.url());
        if(request.method()!=='GET'){writes.push(url.pathname);return request.abort().catch(()=>{});}
        if(url.origin!==base&&!request.url().startsWith('data:'))return request.abort().catch(()=>{});
        if(url.pathname.startsWith(availability))reads.push({path:url.pathname,params:Object.fromEntries(url.searchParams)});
        return request.continue().catch(()=>{});
      });
      await page.goto(base+'/board',{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#studio-panel',{visible:true});
      const selector='.studio-ask button[type=submit]:not(:disabled)';
      for(const [line,expected,copy] of turns){
        const count=reads.length;
        const response=expected?page.waitForResponse(r=>new URL(r.url()).pathname.startsWith(availability)):null;
        await page.waitForSelector(selector);
        await page.$eval('.studio-ask textarea',(el,value)=>{el.value=value;el.form.requestSubmit();},line);
        if(response){assert.equal((await response).status(),200);await page.waitForSelector(selector);}
        // Allow an improperly fired asynchronous frontend fetch to be observed.
        await new Promise(resolve=>setTimeout(resolve,150));
        assert.deepEqual(reads.slice(count),expected?[expected]:[],name+' / '+line);
        if(copy)assert.match(await page.$eval('#studio-panel',el=>el.innerText),copy,name+' / '+line);
      }
      console.log('PASS '+name);
    }finally{await ctx.close();}
  }
  assert.deepEqual(writes,[]);
  assert.equal(store.db.prepare('SELECT count(*) n FROM schedule_items').get().n,before);
  console.log('PASS '+cases.length+' browser groups; no write requests or schedule changes');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await fixture.close();
}
