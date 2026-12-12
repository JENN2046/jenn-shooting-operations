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
const recent=(duration,split='0')=>({path:availability+'-range',params:{band:'any',duration:String(duration),split}});
const exact=(day='13')=>requested(day,'07:00',240);
const splitOffer=/可以跨天，找个方案/u;
const overtimeOffer=/看加班申请条件|可以申请单笔加班/u;
const cases=[
  ['standalone no overtime survives explicit and relative dates',[
    ['不考虑加班',null,/这单不考虑加班/],
    ['明天下午三点到七点',exact(),{must:/明确不加班/,not:overtimeOffer}],
    ['后天呢',exact('14'),{must:/明确不加班/,not:overtimeOffer}],
    ['换成下午，拍120分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'120'}}],
    ['后天下午三点到七点',exact('14'),{must:/明确不加班/,not:overtimeOffer}]]],
  ['overtime preference can reverse without itself approving or submitting',[
    ['明天下午三点到七点，不考虑加班',exact(),{not:overtimeOffer}],
    ['可以加班？',null],
    ['后天呢',exact('14'),{not:overtimeOffer}],
    ['可以加班',null,/不代表已批准/],
    ['重新查一次',exact('14'),{must:overtimeOffer}]]],
  ['overtime prohibition does not hide an independently known collision',[
    ['今天下午三点到七点，不考虑加班',exact('12'),{must:/明确不加班[\s\S]*占用到 15:10/u,not:overtimeOffer}]]],
  ['duration corrections preserve an explicit prohibition of split',[
    ['不跨天',null,/这单不跨天/u],
    ['想拍480分钟',recent(480),{not:splitOffer}],
    ['改成475分钟',recent(475),{not:splitOffer}]]],
  ['explicit split permission, reversal, and new-work-order reset',[
    ['这个款要拍480分钟，允许跨天',recent(480,'1')],
    ['改成475分钟',recent(475,'1')],
    ['这单不跨天了',null,/这单不跨天/u],
    ['改成470分钟',recent(470),{not:splitOffer}],
    ['允许跨天',recent(470,'1')],
    ['换一张单，蓝款想拍480分钟',recent(480),{must:splitOffer}]]],
  ['fixed day does not grow into multiple days because old split permission survives',[
    ['这个款要拍480分钟，允许跨天',recent(480,'1')],
    ['只查10月14日下午，拍180分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'180'}}],
    ['改成120分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'120'}}]]],
  ['a hard date and split constraint stay blocked across brief modifications',[
    ['这款需要拍480分钟，允许跨天',recent(480,'1')],
    ['只能10月14日下午，拍180分钟，也接受跨天',null,/同时限定只能查某一天，又允许跨天/u],
    ['改成120分钟',null,/只能查某一天/u],
    ['10月14日下午拍120分钟',null,/只能查某一天/u],
    ['只查10月14日下午，拍120分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'120'}}],
    ['改成90分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'90'}}]]],
  ['split scope may be explicitly relaxed, but its stated start day survives later adjustments',[
    ['10月14日下午才行，拍180分钟，跨天也行',null,/同时限定只能查某一天，又允许跨天/u],
    ['改成120分钟',null,/只能查某一天/u],
    ['10月14日下午拍120分钟，可以跨天',null,/只能查某一天/u],
    ['不再限定一天，从10月14日下午查，拍180分钟，可以跨天',null,/限定首日/u],
    ['不再限定一天，从10月14日开始，拍180分钟，可以跨天',{path:availability+'-range',
      params:{band:'any',duration:'180',split:'1',from:'2026-10-14'}}],
    ['改成120分钟',{path:availability+'-range',
      params:{band:'any',duration:'120',split:'1',from:'2026-10-14'}}]]],
  ['a first-day timing condition cannot be dropped or applied to every date',[
    ['这款需要拍480分钟，允许跨天',recent(480,'1')],
    ['不限定当天了，从10月14日下午开始，拍180分钟，允许跨天',null,/限定首日的具体时段/u],
    ['改成120分钟',null,/限定首日的具体时段/u],
    ['10月14日下午拍120分钟，可以跨天',null,/限定首日的具体时段/u],
    ['从10月14日开始，拍180分钟，允许跨天',{path:availability+'-range',
      params:{band:'any',duration:'180',split:'1',from:'2026-10-14'}}],
    ['改成120分钟',{path:availability+'-range',
      params:{band:'any',duration:'120',split:'1',from:'2026-10-14'}}]]],

  ['rechecking without split does not drop an explicitly anchored date',[
    ['从10月14日开始，拍480分钟，可以跨天',{path:availability+'-range',params:{band:'any',duration:'480',split:'1',from:'2026-10-14'}}],
    ['不跨天',null,/这单不跨天/u],
    ['再查',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['改成120分钟',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['再查一次',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['可以跨天',{path:availability+'-range',params:{band:'any',duration:'120',split:'1',from:'2026-10-14'}}],
    ['不拆分',null,/不跨天/u],
    ['只查10月14日，拍120分钟',{path:availability,params:{date:'2026-10-14',band:'any',duration:'120'}}]]],
  ['direct continuous scope must not silently become a one-day lookup',[
    ['从10月14日开始，拍90分钟，不跨天',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['改成120分钟',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['改成135分钟',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['再查',null,/仍从 2026-10-14 起，而且不跨天/u],
    ['10月15日呢',null,/仍从 2026-10-15 起，而且不跨天/u],
    ['再查一次',null,/仍从 2026-10-15 起，而且不跨天/u],
    ['只查10月15日上午，拍135分钟',{path:availability,params:{date:'2026-10-15',band:'morning',duration:'135'}}],
    ['改成120分钟',{path:availability,params:{date:'2026-10-15',band:'morning',duration:'120'}}]]],
  ['an explicitly anchored range can restart only after explicit release',[
    ['从10月14日开始，拍480分钟，可以跨天',{path:availability+'-range',params:{band:'any',duration:'480',split:'1',from:'2026-10-14'}}],
    ['不跨天',null,/不跨天/u],
    ['改查近期，拍90分钟',recent(90)],
    ['再查',recent(90)]]],
  ['split permission in a duration edit retains a previously supplied first-day afternoon',[
    ['从10月14日下午开始，拍180分钟',{path:availability,params:{date:'2026-10-14',band:'afternoon',duration:'180'}}],
    ['改成480分钟，可以跨天',null,/仍限定了首日的具体时段/u],
    ['改成420分钟',null,/仍限定了首日的具体时段/u],
    ['再查',null,/仍限定了首日的具体时段/u],
    ['从10月14日开始，拍420分钟，可以跨天',{path:availability+'-range',params:{band:'any',duration:'420',split:'1',from:'2026-10-14'}}],
    ['改成410分钟',{path:availability+'-range',params:{band:'any',duration:'410',split:'1',from:'2026-10-14'}}]]],
  ['standalone split permission cannot convert a prior first-day window into an all-days band',[
    ['从10月14日上午开始，拍90分钟',{path:availability,params:{date:'2026-10-14',band:'morning',duration:'90'}}],
    ['改成120分钟',{path:availability,params:{date:'2026-10-14',band:'morning',duration:'120'}}],
    ['可以跨天',null,/仍限定了首日的具体时段/u],
    ['再查一次',null,/仍限定了首日的具体时段/u],
    ['换一张单，拍120分钟',recent(120)]]],
  ['new order drops negative overtime; approval wording cannot reverse within same order',[
    ['不申请加班',null,/这单不考虑加班/u],
    ['明天下午三点到七点',exact(),{not:overtimeOffer}],
    ['批准加班',null,/不能代批|须由 Jenn/u],
    ['后天下午三点到七点',exact('14'),{not:overtimeOffer}],
    ['换一张单，蓝款后天下午三点到七点',exact('14'),{must:overtimeOffer}]]],
  ['mixed directions cannot silently unlock an order',[
    ['明天下午三点到七点，不考虑加班',exact(),{not:overtimeOffer}],
    ['不考虑加班，也可以加班',null,/同时限制和允许加班/u],
    ['后天呢',null,/同时限制和允许加班/u],
    ['不考虑加班',null,/这单不考虑加班/u],
    ['后天下午三点到七点',exact('14'),{not:overtimeOffer}]]]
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
        if(copy instanceof RegExp)assert.match(await page.$eval('#studio-panel',el=>el.innerText),copy,name+' / '+line);
        else if(copy){
          const shown=await page.$eval('.studio-options',el=>el.innerText);
          if(copy.must)assert.match(shown,copy.must,name+' / '+line);
          if(copy.not)assert.doesNotMatch(shown,copy.not,name+' / '+line);
        }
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
