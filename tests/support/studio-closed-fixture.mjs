import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {businessInitialConfigV3,businessInitialResource} from '../../src/business-defaults-v1.mjs';
import {normalizeSchedulingConfig} from '../../src/scheduling-admin-contract-v2.mjs';
import {initializeWritableSchema} from '../../src/sqlite-schema-v2.mjs';
import {createStudioCoordinationRuntime} from '../../src/studio-coordination-submit.mjs';

export const matter='11111111-1111-4111-8111-111111111111';
export const other='22222222-2222-4222-8222-222222222222';
export function seedStudioCalendar(db,date) {
  const {ok,config,configDigest}=normalizeSchedulingConfig(businessInitialConfigV3(businessInitialResource('Jenn'),date));
  if(!ok)throw Error('FIXTURE_CALENDAR_INVALID');
  db.prepare(`INSERT INTO scheduling_config_versions VALUES
    ('synthetic-v3',3,'deterministic-scheduler-v2','calendar-compiler-v3','estimate-policy-v1',?,?,'synthetic',?,'publish')`)
    .run(JSON.stringify(config),configDigest,date);
  db.prepare("INSERT INTO scheduling_active_config VALUES (1,'synthetic-v3',?,'activate',0)").run(date);
}

export function seedClosedStudio(dir) {
  const tomorrow=new Date(Date.now()+32*3600000); // Next Beijing calendar date.
  if(tomorrow.getUTCDay()===0)tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
  const date=tomorrow.toISOString().slice(0,10),startsAt=date+'T05:30:00.000Z';
  const key=randomBytes(32).toString('base64url');
  writeFileSync(join(dir,'authority.key'),key+'\n',{mode:0o600});
  writeFileSync(join(dir,'schedule.sqlite'),'',{flag:'wx',mode:0o600});
  const orderDb=new DatabaseSync(join(dir,'schedule.sqlite'));
  orderDb.exec('PRAGMA foreign_keys=ON;');
  initializeWritableSchema(orderDb);
  seedStudioCalendar(orderDb,date);
  const filename=join(dir,'studio.sqlite');
  const runtime=createStudioCoordinationRuntime({filename,origin:'http://127.0.0.1:1',
    orderDb,authorityKey:key,allowLoopback:true,
    core:{submit(){throw Error('FIXTURE_MODEL_FORBIDDEN');},receipt(){throw Error('FIXTURE_MODEL_FORBIDDEN');}}});
  runtime.issueVerifiedInvite({subject:'synthetic',label:'Synthetic only'});
  const db=new DatabaseSync(filename);
  const insert=db.prepare('INSERT INTO studio_matter VALUES(?,?,?,?,?)');
  for(const id of [matter,other])insert.run(id,'synthetic',JSON.stringify({
    kind:'insert',orderId:null,date,startsAt,duration:60,urgency:'normal',reason:'Synthetic only'
  }),'Synthetic only',Date.now());
  db.close();runtime.close();orderDb.close();
  // A closed synthetic fixture is mounted read-only and must not need WAL sidecars.
  const sealed=new DatabaseSync(filename);
  sealed.exec('PRAGMA journal_mode=DELETE;');
  sealed.close();
  return {key,date,startsAt};
}
