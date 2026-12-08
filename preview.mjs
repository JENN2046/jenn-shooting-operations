import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import bridgeFactory from './kaka-core.cjs';
const port=Number(process.env.JSO_KAKA_PORT||42828);
if(![42828,42829].includes(port))throw Error('INVALID_ISOLATED_PORT');
const origin='http://127.0.0.1:'+port;
const data=await mkdtemp(fileURLToPath(new URL('./run-',import.meta.url)));
const bridge=await bridgeFactory.createBridge(data,process.env.JSO_KAKA_TRIAL_CONFIG);
const sessions=new Map();
let remainingLiveTurns=12;
const roles=new Set(['customer','collaborator']);
function json(res,status,value){
 res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}).end(JSON.stringify(value));
}
async function readBody(req){
 if(req.headers['content-type']!=='application/json')throw Error('bad content');
 const chunks=[]; let size=0;
 for await (const chunk of req){size+=chunk.length;if(size>4096)throw Error('too large');chunks.push(chunk)}
 return JSON.parse(Buffer.concat(chunks));
}
async function conversation(req,res,url){
 const sid=/(?:^|;\s*)jso_kaka_preview=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
 const session=sessions.get(sid);
 if(!session)return json(res,401,{code:'OPEN_PREVIEW_FIRST'});
 if(req.method==='POST'&&url.pathname==='/api/demo/ask'){
  if(req.headers.origin!==origin)return json(res,403,{code:'ORIGIN_REJECTED'});
  let b;try{b=await readBody(req)}catch{return json(res,400,{code:'INVALID_MESSAGE'})}
  if(!b||!roles.has(b.role)||Object.keys(b).sort().join(',')!=='requestId,role,text'||
     typeof b.requestId!=='string'||!(/^[a-f0-9-]{36}$/.test(b.requestId))||
     typeof b.text!=='string'||!b.text.trim()||b.text.length>240)
   return json(res,400,{code:'INVALID_MESSAGE'});
  const k=b.role+':'+b.requestId;
  if(session.has(k)){
   if(session.get(k)!==b.text)return json(res,409,{code:'REQUEST_CONFLICT'});
   return json(res,202,bridge.read(sid,b.role,b.requestId)||{state:'unknown'});
  }
  if(session.size>=20)return json(res,429,{code:'DEMO_LIMIT'});
  if(bridge.mode==='isolated-kaka' && remainingLiveTurns<=0)return json(res,429,{code:'TRIAL_LIMIT'});
  if(bridge.mode==='isolated-kaka')remainingLiveTurns--;
  session.set(k,b.text);
  try{await bridge.send(sid,b.role,b.requestId,b.text)}
  catch{return json(res,202,{state:'unknown'})}
  return json(res,202,bridge.read(sid,b.role,b.requestId)||{state:'unknown'});
 }
 if(req.method!=='GET')return json(res,405,{code:'METHOD_NOT_ALLOWED'});
 const role=url.searchParams.get('role'),id=url.searchParams.get('requestId');
 if(!roles.has(role)||!session.has(role+':'+id))return json(res,404,{code:'NOT_FOUND'});
 if(url.pathname==='/api/demo/ask/sticker'){
  const rawIndex=url.searchParams.get('index');
  if(!/^\d{1,2}$/.test(rawIndex||''))return json(res,404,{code:'NOT_FOUND'});
  const asset=bridge.sticker(sid,role,id,Number(rawIndex));
  if(!asset)return json(res,404,{code:'STICKER_UNAVAILABLE'});
  return res.writeHead(200,{'content-type':asset.type,'content-length':asset.bytes.length,
   'cache-control':'private, no-store','x-content-type-options':'nosniff'}).end(asset.bytes);
 }
 return json(res,200,bridge.read(sid,role,id)||{state:'unknown'});
}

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
  if(req.headers.host!==new URL(origin).host){res.writeHead(403).end();return;}
  const url=new URL(req.url,origin);
  if(url.pathname==='/api/demo/ask-mode'&&req.method==='GET')return json(res,200,{mode:bridge.mode});
  if(['/api/demo/ask','/api/demo/ask/sticker'].includes(url.pathname))return await conversation(req,res,url);
  if(req.method==='GET'&&['/','/board'].includes(url.pathname)){
   const sid=randomUUID(); sessions.set(sid,new Map());
   if(sessions.size>100)sessions.delete(sessions.keys().next().value);
   res.setHeader('Set-Cookie','jso_kaka_preview='+sid+'; HttpOnly; SameSite=Strict; Path=/api/demo/ask');
  }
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
server.listen(port,'127.0.0.1',()=>console.log('JSO Board isolated mode: '+bridge.mode));
function close(){server.closeAllConnections();server.close(()=>bridge.close().then(()=>process.exit(0)))}
process.once('SIGINT',close);process.once('SIGTERM',close);
