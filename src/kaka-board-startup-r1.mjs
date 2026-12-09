import {createHash} from 'node:crypto';
import {isAbsolute,resolve,dirname} from 'node:path';
import {lstatSync,realpathSync,openSync,closeSync} from 'node:fs';
import {createOrderChatClient} from './order-chat-core-client.mjs';
import {createKakaBoardRuntime} from './kaka-board-r1a.mjs';

export function kakaBoardConfig(env) {
  if(env.JSO_KAKA_BOARD_RUNTIME===undefined||env.JSO_KAKA_BOARD_RUNTIME==='disabled')return null;
  if(env.JSO_KAKA_BOARD_RUNTIME!=='enabled')throw Error('KAKA_BOARD_MODE_INVALID');
  const origin=new URL(env.JSO_KAKA_BOARD_ORIGIN);
  if(origin.protocol!=='https:'||origin.origin!==env.JSO_KAKA_BOARD_ORIGIN)throw Error('KAKA_BOARD_HTTPS_ORIGIN_REQUIRED');
  const {JSO_KAKA_CORE_STORAGE_ID:storageId,JSO_KAKA_STATE_DB:filename,JSO_ORDER_CHAT_KEY:credential,JSO_ORDER_CHAT_AUTH_KEY:authorityKey}=env;
  const core=new URL(env.JSO_ORDER_CHAT_CORE_ORIGIN);
  if(!(core.protocol==='https:'||core.protocol==='http:'&&core.hostname==='127.0.0.1')||core.origin!==env.JSO_ORDER_CHAT_CORE_ORIGIN ||
    ![credential,authorityKey].every(key=>/^[A-Za-z0-9_-]{43,128}$/.test(key??''))||credential===authorityKey)throw Error('ORDER_CHAT_PRIVATE_LINK_REQUIRED');
  if(!/^[A-Za-z0-9_.:-]{1,160}$/.test(storageId??'')||!filename?.endsWith('.sqlite')||
    !isAbsolute(filename)||resolve(filename)!==filename||filename.length>=220)throw Error('KAKA_BOARD_PATHS_REQUIRED');
  return {origin:origin.origin,storageId,coreOrigin:core.origin,filename,credential,authorityKey};
}
export function kakaBoardConfigDigest(env) {
  const config=kakaBoardConfig(env);
  if(!config)return null;
  const {credential,authorityKey,...binding}=config;
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex');
}
export function openKakaBoardFromEnv(env,{store,databasePath,clock,authenticateOperator}) {
  const config=kakaBoardConfig(env);
  if(!config)return null;
  if(!store.db.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get())throw Error('KAKA_BOARD_SCHEMA12_REQUIRED');
  if(config.filename===resolve(databasePath))throw Error('KAKA_STATE_MUST_BE_SEPARATE');
  const stateDir=dirname(config.filename);
  const directory=lstatSync(stateDir);
  if(!directory.isDirectory()||directory.isSymbolicLink()||realpathSync(stateDir)!==stateDir||(directory.mode&0o007)!==0)throw Error('KAKA_PRIVATE_STATE_DIR_REQUIRED');
  const existing=lstatSync(config.filename,{throwIfNoEntry:false});
  if(existing&&(!existing.isFile()||existing.nlink!==1||existing.isSymbolicLink()||(existing.mode&0o007)!==0))throw Error('KAKA_PRIVATE_STATE_DB_REQUIRED');
  if(!existing)closeSync(openSync(config.filename,'wx',0o600));
  return createKakaBoardRuntime({...config,orderDb:store.db,core:createOrderChatClient(config),clock:()=>clock().getTime(),authenticateOperator});
}
