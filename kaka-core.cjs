'use strict';
// Isolated bridge, no HTTP listener or desktop token on the Core side.
const {randomUUID,createHash} = require('node:crypto');
const {join} = require('node:path');
const {openSync, fstatSync, readdirSync, readFileSync, closeSync, constants} = require('node:fs');
const box = join(__dirname, 'core-src/apps/server');
process.env.VCP_TEST_SERVER = box;
const {host, localProvider} = require('./native-harness.cjs');
const {CoreService} = require(join(box, 'core/service'));
const {projectMessage,readSticker}=require(join(box,'modules/nativeStickers'));
const stickerSource={root:join(__dirname,'private/stickers')};
const stickerContent=content=>content.replace(/(\bsrc\s*=\s*['"])[/]pw=[/]images[/]DS表情包[/]/gi,'$1/images/DS表情包/');
const {localTopicKey} = require(join(box, 'core/localWorkspace'));

function readProtected(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const st=fstatSync(fd);
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size>65536)throw Error('isolation config permissions required');
    return readFileSync(fd,'utf8');
  } catch { throw Error('INVALID_ISOLATED_KAKA_CONFIG'); } finally {closeSync(fd)}
}
function readTrialConfig(configPath) {
  const v=JSON.parse(readProtected(configPath));
  if(v.gateway!=='local-test' || v.model!=='doubao-seed-2.0-mini' ||
    !/^[a-f0-9]{64}$/.test(v.sourceDigest)) throw Error('INVALID_ISOLATED_KAKA_CONFIG');
  const source=readProtected(join(__dirname,'private/kaka-source.txt'));
  if(createHash('sha256').update(source).digest('hex')!==v.sourceDigest)throw Error('KAKA_ASSET_DIGEST_CHANGED');
  const {readLocalTrust}=require(join(box,'modules/localTrustVault'));
  const vault=readLocalTrust({vaultDir:v.vaultDir,configPath:join(box,'config.env')});
  if(vault.API_URL!=='http://127.0.0.1:3000')throw Error('ISOLATED_TEST_GATEWAY_REQUIRED');
  const stickerNames=readdirSync(join(stickerSource.root,'DS表情包'),{withFileTypes:true})
    .filter(f=>f.isFile()&&/^[^<>"'\\/\r\n]+\.(?:gif|png|jpe?g|webp)$/i.test(f.name)).map(f=>f.name).sort();
  if(!stickerNames.includes('ok.jpg'))throw Error('KAKA_STICKER_ASSETS_REQUIRED');
  const prompt=source.replaceAll('{{DS表情包}}',stickerNames.join('、'))
    .replace(/\{\{[^{}\n]{1,200}\}\}/g,'')
    .replaceAll('/pw=/images/DS表情包/打招呼.jpg','/images/DS表情包/打招呼.jpg');
  if(prompt.includes('{{')||!prompt.trim())throw Error('UNRESOLVED_KAKA_PLACEHOLDER');
  return {origin:vault.API_URL,key:vault.API_Key,kakaPrompt:prompt+
    '\n\n当前为 JSO 看板隔离试用：只用本会话收到的样例场次事实回答。不得将样例当真实业务。没有工具、记忆、现场控制或改期权限，不承诺执行任何动作。场次时间按北京时间，简洁回答。表情包只用上面真实列表的文件名，格式 <img src="/images/DS表情包/ok.jpg">，不要拼接域名或访问键。',model:v.model};
}
async function createBridge(directory,configPath) {
  const trial=configPath?readTrialConfig(configPath):null;
  const cleanups = [];
  const provider = trial?null:await localProvider({after: fn => cleanups.push(fn)});
  provider?.setReply((body,res) => {
    const latest = JSON.stringify(body.messages.findLast(m=>m.role==='user')?.content || '');
    if (!latest.includes('样本范围：协作者') && !latest.includes('样本范围：客户')) { res.statusCode=400; res.end(); return; }
    const scope = latest.includes('样本范围：协作者') ? '协作者' : '客户';
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:
      '联调回执（非 Kaka）：原生 Core 已处理'+scope+'样例消息。'},finish_reason:'stop'}]}));
  });
  const {chat} = host(provider||{url:trial.origin});
  if(trial) {
    chat.config.apiKey=trial.key;
    chat.config.apiRetries=0;
    chat.config.apiConnectionTimeoutMs=15000;
  }
  const workspace = 'board-kaka-isolated';
  const core = new CoreService({directory,workspace,chat,gameEnabled:false,jevService:null,
    ...(trial&&{agentManager:{isAgent:alias=>alias==='Kaka',
      getAgentPrompt:async alias=>alias==='Kaka'?trial.kakaPrompt:null}})});
  const actor = core.local.actor;
  const ownerId=trial?'Kaka':'kaka-fixture', topicId='seed';
  const key = localTopicKey('agent',ownerId,topicId);
  await core.local.define(key,{ownerType:'agent',ownerId,topicId,name:trial?'Kaka 隔离试用':'Kaka 接线夹具（不含正式人格）',
    config:{name:trial?'Kaka':'联调夹具',model:trial?.model||'synthetic',
      systemPrompt:trial?'{{agent:Kaka}}':'Synthetic transport test only.',streamOutput:false,
      maxOutputTokens:500,executionPolicy:{enableVcpToolInjection:false,enableContextCompaction:false}}},()=>false);
  const topicKeys = new Map();
  function topicFor(session, role) {
    const scope = session + ':' + role;
    if (!topicKeys.has(scope)) {
      const created = core.createMobileTopic(actor,workspace,{sourceKey:key,requestId:randomUUID(),name:'JSO 样例 · '+role});
      if (created.ownerType!=='agent' || created.ownerId!==ownerId) throw Error('unexpected topic owner');
      topicKeys.set(scope,created.key);
    }
    return core.topic(actor,workspace,topicKeys.get(scope),'execute');
  }
  async function send(session, role, requestId, text){
    const topic=topicFor(session,role);
    const scope=role==='customer'
      ? '客户；骑行小帽 10月12日 09:00–09:30（北京时间），等待样品确认。'
      : '协作者；首场 09:00–09:30，第二场 09:50–10:20（北京时间）；拍完交接选片备注。';
    await core.send(topic,actor.principal,{requestId,text:'样本范围：'+scope+'\n问题：'+text},
      ()=>{ if(topicFor(session,role).key!==topic.key)throw Error('invalid topic binding'); },actor);
  }
  function readOriginal(session,role,requestId) {
    const scopedKey=topicKeys.get(session+':'+role);
    if(!scopedKey)return null;
    const topic=core.topic(actor,workspace,scopedKey,'read');
    const receipt=core.receipt(topic,actor.principal,requestId);
    if(!receipt)return null;
    const work=core.store.work(receipt.id);
    const row=work.status==='completed'&&core.store.db.prepare(
      "SELECT * FROM messages WHERE id=? AND conversation_id=? AND role='assistant'").get(work.reply_message_id,topic.key);
    return {id:receipt.id,state:receipt.state,message:row&&core.store.message(row)};
  }
  function read(session,role,requestId){
    const result=readOriginal(session,role,requestId);
    if(!result)return null;
    const {id,state,message}=result;
    if(!message)return {id,state};
    const content=stickerContent(message.content);
    const projected=projectMessage({...message,content},stickerSource);
    return {id,state,text:projected.content,...(projected.nativeStickerParts&&{
      parts:projected.nativeStickerParts.map(part=>part.text!==undefined?{text:part.text}:
        {sticker:Number.isInteger(part.sticker)&&readSticker(content,part.sticker,stickerSource,'assistant')?part.sticker:null})
    })};
  }
  function sticker(session,role,requestId,index){
    const message=readOriginal(session,role,requestId)?.message;
    return message?readSticker(stickerContent(message.content),index,stickerSource,'assistant'):null;
  }
  return {mode:trial?'isolated-kaka':'core-fixture',send,read,sticker,close:async()=>{await core.close();for(const fn of cleanups)await fn();}};
}
module.exports={createBridge};
