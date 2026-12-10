import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {initializeWritableSchema} from '../../src/sqlite-schema-v2.mjs';
import {createStudioCoordinationRuntime} from '../../src/studio-coordination-submit.mjs';

export const matter='11111111-1111-4111-8111-111111111111';
export const other='22222222-2222-4222-8222-222222222222';
export const startsAt='2026-12-22T05:30:00.000Z';

export function seedClosedStudio(dir) {
  const key=randomBytes(32).toString('base64url');
  writeFileSync(join(dir,'authority.key'),key+'\n',{mode:0o600});
  const orderDb=new DatabaseSync(join(dir,'schedule.sqlite'));
  orderDb.exec('PRAGMA foreign_keys=ON;');
  initializeWritableSchema(orderDb);
  const filename=join(dir,'studio.sqlite');
  const runtime=createStudioCoordinationRuntime({filename,origin:'http://127.0.0.1:1',
    orderDb,authorityKey:key,allowLoopback:true,
    core:{submit(){throw Error('FIXTURE_MODEL_FORBIDDEN');},receipt(){throw Error('FIXTURE_MODEL_FORBIDDEN');}}});
  runtime.issueVerifiedInvite({subject:'synthetic',label:'Synthetic only'});
  const db=new DatabaseSync(filename);
  const insert=db.prepare('INSERT INTO studio_matter VALUES(?,?,?,?,?)');
  for(const id of [matter,other])insert.run(id,'synthetic',JSON.stringify({
    kind:'insert',orderId:null,date:'2026-12-22',startsAt,duration:30,urgency:'normal',reason:'Synthetic only'
  }),'Synthetic only',Date.now());
  db.close();runtime.close();orderDb.close();
  // A closed synthetic fixture is mounted read-only and must not need WAL sidecars.
  const sealed=new DatabaseSync(filename);
  sealed.exec('PRAGMA journal_mode=DELETE;');
  sealed.close();
  return key;
}
