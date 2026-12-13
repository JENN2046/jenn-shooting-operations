import {sqliteFilenamePath} from './sqlite-file-identity.mjs';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {checkStudioDatabase,checkStudioFile,readPrivateStudioFile} from './studio-private-files.mjs';
import {isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createStudioAuthorityHandler,createStudioCoordinationCoreClient,createStudioCoordinationRuntime} from './studio-coordination-submit.mjs';

export function closedStudioAuthorityBinding(env) {
  const {JSO_STUDIO_AUTHORITY_MODE:mode, JSO_STUDIO_AUTHORITY_DB:filename,
    JSO_STUDIO_AUTHORITY_KEY_FILE:keyFile, JSO_STUDIO_AUTHORITY_MATTER:matterId}=env;
  if(mode===undefined&&filename===undefined&&keyFile===undefined&&matterId===undefined)return null;
  if(mode!=='closed'||env.HOST!=='127.0.0.1'||!filename||!isAbsolute(filename)||
    !keyFile||!isAbsolute(keyFile)||!matterId)throw Error('STUDIO_CLOSED_AUTHORITY_CONFIG_REQUIRED');
  return {mode,filename,keyFile,matterId};
}

export function closedStudioAuthorityConfig(env) {
  const binding = closedStudioAuthorityBinding(env);
  if(!binding)return null;
  const {filename,keyFile,matterId} = binding;
  let authorityKey;
  try { authorityKey=readPrivateStudioFile(keyFile).trim(); }
  catch { throw Error('STUDIO_CLOSED_AUTHORITY_KEY_UNAVAILABLE'); }
  checkStudioDatabase(filename);
  return {filename,authorityKey,matterId};
}

export function openClosedStudioAuthority({filename,authorityKey,matterId},orderDb,clock) {
  checkStudioDatabase(filename);
  const db=new DatabaseSync(filename,{readOnly:true});
  try {
    const handle=createStudioAuthorityHandler({db,orderDb,authorityKey,
      onlyMatterId:matterId,clock:()=>clock().getTime(),
      // This lane can only verify a pre-existing unlinked synthetic matter.
      // It never substitutes for the real collaborator→order authorization source.
      validOrder:(_subject,orderId)=>orderId===null});
    return {handle,close:()=>db.close()};
  }catch(error){db.close();throw error;}
}

// The server composition exposes only investigations of already-confirmed
// decisions. Never derive order grants from a browser, model, or submitted ID.
export function recoveryBinding(env) {
  const path=env.JSO_STUDIO_RECOVERY_FILE;
  if(path===undefined)return null;
  if(!isAbsolute(path)||env.HOST!=='127.0.0.1'||env.JSO_PUBLIC_BOARD!=='enabled'||
    env.JSO_BUSINESS_RUNTIME!=='enabled'||closedStudioAuthorityBinding(env))
    throw Error('STUDIO_RECOVERY_CONFIG_INVALID');
  try{
    const raw=readPrivateStudioFile(path);
    const c=JSON.parse(raw);
    const {origin,coreOrigin,storageId,filename,authorityKeyFile,coreKeyFile,grants}=c;
    const url=new URL(origin),core=new URL(coreOrigin);
    const local=u=>u.hostname==='127.0.0.1'&&['http:','https:'].includes(u.protocol);
    if(Object.keys(c).length!==7||url.origin!==origin||!(local(url)||url.protocol==='https:')||
      core.origin!==coreOrigin||!local(core)||origin===coreOrigin||
      typeof storageId!=='string'||!/^[A-Za-z0-9._:-]{1,120}$/.test(storageId)||
      new Set([path,filename,authorityKeyFile,coreKeyFile]).size!==4||
      !Array.isArray(grants)||!grants.length||grants.some(g=>Object.keys(g).length!==2||
        ![g.subject,g.orderId].every(v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,120}$/.test(v))))
      throw Error();
    checkStudioDatabase(filename);
    checkStudioFile(coreKeyFile);
    checkStudioFile(authorityKeyFile);
    return {config:c,digest:createHash('sha256').update(raw).digest('hex')};
  }catch{throw Error('STUDIO_RECOVERY_CONFIG_INVALID');}
}

export function openStudioRecovery(binding,orderDb,clock,databasePath) {
  const {filename,origin,coreOrigin,storageId,coreKeyFile,authorityKeyFile,grants}=binding.config;
  const credential=readPrivateStudioFile(coreKeyFile).trim();
  const authorityKey=readPrivateStudioFile(authorityKeyFile).trim();
  if(credential===authorityKey)throw Error('STUDIO_RECOVERY_KEYS_NOT_DISTINCT');
  // Refuse missing/foreign databases before any DDL, including the scheduling DB.
  checkStudioDatabase(filename);
  checkStudioDatabase(sqliteFilenamePath(databasePath));
  const existing=new DatabaseSync(filename,{readOnly:true});
  try{
    if(realpathSync(filename)===realpathSync(sqliteFilenamePath(databasePath)))throw Error('STUDIO_RECOVERY_DB_INVALID');
    existing.prepare(`SELECT m.id,d.version,c.subject FROM studio_matter m
      JOIN studio_decision d ON d.matter_id=m.id JOIN studio_collaborator c ON c.subject=m.subject LIMIT 0`).all();
  }finally{existing.close();}
  const core=createStudioCoordinationCoreClient({origin:coreOrigin,storageId,credential});
  const mayUseOrder=(subject,id)=>grants.some(g=>g.subject===subject&&g.orderId===id);
  return createStudioCoordinationRuntime({filename,origin,core,authorityKey,orderDb,
    clock:()=>clock().getTime(),mayUseOrder,allowLoopback:true,enableDecisions:true,enableRecovery:true,recoveryOnly:true});
}
