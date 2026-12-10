import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createStudioAuthorityHandler} from './studio-coordination-submit.mjs';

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
  try { authorityKey=readFileSync(keyFile,'utf8').trim(); }
  catch { throw Error('STUDIO_CLOSED_AUTHORITY_KEY_UNAVAILABLE'); }
  return {filename,authorityKey,matterId};
}

export function openClosedStudioAuthority({filename,authorityKey,matterId},orderDb,clock) {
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
