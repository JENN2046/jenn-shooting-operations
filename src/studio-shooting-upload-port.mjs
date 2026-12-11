import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs';
import {join} from 'node:path';
// Preserve the existing JSO signature checks, quota, disk layout and write admission.
export function studioShootingUploadPort(store) {
  if (!store?.uploadRoot || !store.db || typeof store.saveUpload !== 'function')
    throw Error('STUDIO_SHOOTING_UPLOAD_STORE_REQUIRED');
  const db=store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS studio_shooting_retained_upload (
    upload_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL
  ) STRICT`);
  const owns=db.prepare(`SELECT 1 FROM uploads
    WHERE id=? AND operation_id=? AND claimed_task_id IS NULL AND stored_name IS NOT NULL`);
  const asset=db.prepare('SELECT original_name,stored_name,size FROM uploads WHERE id=? AND operation_id=?');
  return {
    read({attachmentId,operationId}) {
      const row=asset.get(attachmentId,operationId);
      if(!row||!row.stored_name||!(/^[a-f0-9]{64}\.[a-z0-9]{1,8}$/u.test(row.stored_name)))return null;
      let fd;
      try{
        fd=openSync(join(store.uploadRoot,row.stored_name),constants.O_RDONLY|constants.O_NOFOLLOW);
        const stat=fstatSync(fd);
        if(!stat.isFile()||stat.size!==row.size||stat.size>20*1024*1024)return null;
        return {fileName:row.original_name,bytes:readFileSync(fd)};
      }catch{return null;}
      finally{if(fd!==undefined)closeSync(fd);}
    },
    save: file=>store.saveUpload({...file,role:'submitter',deduplicate:true,requireUnsubmittedOperation:true}),
    owns: ({attachmentId,operationId})=>Boolean(owns.get(attachmentId,operationId)),
    retain({operationId,attachmentIds}) {
      if (!attachmentIds.length) return true;
      // Commit the protection before the separate intake DB commits its receipt.
      // A crash can conservatively retain an unreferenced file, but cannot delete an accepted one.
      db.exec('BEGIN IMMEDIATE');
      try {
        const insert=db.prepare('INSERT INTO studio_shooting_retained_upload VALUES(?,?) ON CONFLICT(upload_id) DO NOTHING');
        for(const attachmentId of attachmentIds) {
          if(!owns.get(attachmentId,operationId)){db.exec('ROLLBACK');return false;}
          insert.run(attachmentId,operationId);
        }
        db.exec('COMMIT');
        return true;
      } catch(e) {db.exec('ROLLBACK');throw e;}
    }
  };
}
