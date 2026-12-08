const assert=require('node:assert/strict');
const path=require('node:path');
const home=require('node:os').homedir();
const puppeteer=require(path.join(home,'AGENTS_OS_Workspace/worktrees/novav2-stage4-linux-20261206/apps/desktop/node_modules/puppeteer'));
(async()=>{
 const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  for(const [width,height] of [[1920,1080],[394,734]]){
   const page=await browser.newPage();await page.setViewport({width,height});
   await page.goto('http://127.0.0.1:42828/board',{waitUntil:'networkidle0'});
   await page.waitForSelector('#ask-jso',{visible:true});
   await page.type('#ask-jso-input','我这单什么时候拍？');
   await page.click('#ask-jso-form button[type=submit]');
   await page.waitForFunction(()=>document.querySelector('#ask-jso-log').textContent.includes('已处理客户样例消息'));
   await page.click('[data-ask-role=collaborator]');
   assert.ok(!(await page.$eval('#ask-jso-log',el=>el.textContent)).includes('我这单什么时候拍'));
   await page.type('#ask-jso-input','今天有什么交接？');
   await page.click('#ask-jso-form button[type=submit]');
   await page.waitForFunction(()=>document.querySelector('#ask-jso-log').textContent.includes('已处理协作者样例消息'));
   const rect=await page.evaluate(()=>{const r=document.querySelector('#ask-jso').getBoundingClientRect();return {left:r.left,right:r.right,overflow:document.documentElement.scrollWidth-innerWidth}});
   assert.ok(rect.left>=-1&&rect.right<=width+1&&rect.overflow<=1,JSON.stringify(rect));
   await page.screenshot({path:'board-'+width+'.png',fullPage:true});
   console.log('PASS Chrome '+width+'×'+height+': roles, send, readback, no horizontal overflow');
   await page.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
