import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const load=name=>readFile(new URL(name,import.meta.url));
const profile=await load('./fixtures/board-ref3-preview/profile.json');
const snapshot=JSON.parse(await load('./fixtures/board-ref3-preview/board.json'));
if(!snapshot.orderFacts.length||snapshot.orderFacts.some(o=>!o.submission?.sku?.startsWith('SYNTHETIC-')))throw Error('Not a synthetic fixture');
for(const [i,order] of snapshot.orderFacts.entries()){
 const code=String.fromCharCode(65+i);
 order.client='样例客户 '+code;
 order.submission.requestedBy='样例提报人 '+code;
 if(i===0){order.submission.coreBriefSummary='正侧轮廓；帽檐走线；侧标特写';order.previewPreparation='先确认样品到位，保留布纹和帽檐走线。';}
}
for(const session of snapshot.sessions)session.previewPlace='一号摄影棚（示例）';
const internalData=JSON.stringify(snapshot);
// Visitor payload contains only public names, times and state; no private order details or reference IDs.
const publicData=JSON.stringify({ok:true,protocolVersion:3,revisions:snapshot.revisions,
 orderFacts:snapshot.orderFacts.map(({id,name,lifecycle})=>({id,name,lifecycle,kind:'',shootingSubtype:'',submission:{deliverables:{}},references:[]})),
 sessions:snapshot.sessions.map(({id,plannedStart,plannedEnd,status,requestIds,runs})=>({id,plannedStart,plannedEnd,status,requestIds,runs:(runs||[]).map(({status})=>({status}))}))
});
const files=new Map([
 ['/','board.html'],['/board','board.html'],...['app.css','board-ask-preview.css','board-ask-preview.js','board.js','board-model.js','common.js','references.js','_preview-fonts/xihei.ttf'].map(f=>['/'+f,f])
]);
const references=new Map();
for(const order of snapshot.orderFacts)for(const [i,ref] of order.references.entries())references.set('/api/demo/internal/references/'+encodeURIComponent(ref.id),i===0?'synthetic-cap.png':'synthetic-cap-stitch.png');
if(references.size!==2)throw Error('Expected exactly two synthetic images');
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',ttf:'font/ttf',png:'image/png',json:'application/json; charset=utf-8'};
const server=createServer(async(req,res)=>{
 try {
  if(req.headers.host!=='127.0.0.1:42828'){res.writeHead(403).end();return;}
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
  const path=new URL(req.url,'http://127.0.0.1:42828').pathname;
  let body,type;
  if(path==='/api/client-profile'||path==='/api/v3/public/board'||path==='/api/demo/internal/board'){
    body=path==='/api/client-profile'?profile:path==='/api/v3/public/board'?publicData:internalData;type='json';
  }
  else if(references.has(path)){body=await load('./'+references.get(path));type='png';}
  else if(files.has(path)){const f=files.get(path);body=await load('./public/'+f);type=f.split('.').at(-1);}
  else {res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':types[type],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(500).end();}
});
server.listen(42828,'127.0.0.1',()=>console.log('JSO R18 read-only synthetic Board ready'));
setTimeout(()=>server.close(),3*60*60*1000).unref();
