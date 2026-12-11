// Colleague intake is not a formal order or a reservation.
// The HTTP boundary supplies the verified collaborator, never the form body.
const id = /^[A-Za-z0-9._:-]{1,120}$/u;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const control = /[\u0000-\u001f\u007f]/u;
const types = new Set(['3D图', '细节图', '场景图', '功能图']);
const exact = (v, keys) => v && Object.getPrototypeOf(v) === Object.prototype
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const field = (s, max) => typeof s === 'string' && s.trim().length > 0
  && s.length <= max && !control.test(s) && s.isWellFormed();
const noteText = value => {
  if(typeof value!=='string'||value.length>600||!value.isWellFormed())fail(400,'STUDIO_SHOOTING_INVALID');
  const normalized=value.replace(/\r\n?/gu,'\n');
  if(control.test(normalized.replaceAll('\n','')))fail(400,'STUDIO_SHOOTING_INVALID');
  return normalized.trim();
};
const date = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const fail = (status, code) => { throw Object.assign(new Error(code), {status,code}); };

function validate(b) {
  if (!exact(b, ['id','sku','variants','desiredDate','note','attachmentIds']) || typeof b.id !== 'string' || !uuid.test(b.id)
      || !field(b.sku, 100) || !date(b.desiredDate)
      || !Array.isArray(b.variants) || b.variants.length < 1 || b.variants.length > 12
      || !Array.isArray(b.attachmentIds) || b.attachmentIds.length > 12
      || new Set(b.attachmentIds).size !== b.attachmentIds.length
      || b.attachmentIds.some(a => typeof a !== 'string' || !id.test(a))) fail(400,'STUDIO_SHOOTING_INVALID');
  const colors = new Set();
  const variants = b.variants.map(item => {
    if (!exact(item, ['color','shots','sample','sampleEta']) || !field(item.color, 60)
        || !Array.isArray(item.shots) || !item.shots.length || item.shots.length > types.size
        || new Set(item.shots).size !== item.shots.length || item.shots.some(s => !types.has(s))
        || !['ready','pending','unknown'].includes(item.sample)
        || !(item.sampleEta === null || item.sample === 'pending' && date(item.sampleEta))) fail(400,'STUDIO_SHOOTING_INVALID');
    const color = item.color.trim();
    const key = color.normalize('NFKC').toLowerCase();
    if (colors.has(key)) fail(400,'STUDIO_SHOOTING_INVALID');
    colors.add(key);
    return {color, shots: [...item.shots].sort(), sample: item.sample, sampleEta: item.sampleEta};
  });
  return {sku:b.sku.trim(), variants, desiredDate:b.desiredDate, note:noteText(b.note), attachmentIds:[...b.attachmentIds]};
}

export function createStudioShootingIntake({db, clock = Date.now, writeAdmission = () => false,
  mayAttach = () => false, uploadStore = null}) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_shooting_intake (
    id TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES studio_collaborator(subject),
    payload TEXT NOT NULL, created INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS studio_shooting_draft (
    id TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES studio_collaborator(subject),
    created INTEGER NOT NULL
  ) STRICT;`);
  const currentSubject = subject => {
    if (typeof subject !== 'string' || !db.prepare('SELECT 1 FROM studio_collaborator WHERE subject=? AND revoked=0').get(subject))
      fail(401,'STUDIO_COLLEAGUE_REQUIRED');
  };
  function get(subject, intakeId) {
    currentSubject(subject);
    if (typeof intakeId !== 'string' || !uuid.test(intakeId)) fail(400,'STUDIO_SHOOTING_INVALID');
    const row=db.prepare('SELECT payload,created FROM studio_shooting_intake WHERE id=? AND subject=?').get(intakeId,subject);
    if (!row) fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    return {ok:true,id:intakeId,state:'received',submittedAt:new Date(row.created).toISOString(),request:JSON.parse(row.payload)};
  }
  const operation = intakeId => 'coffer-intake:' + intakeId;
  function upload(subject, intakeId, file) {
    if (!uploadStore) fail(404,'NOT_FOUND');
    if (typeof intakeId !== 'string' || !uuid.test(intakeId)) fail(400,'STUDIO_SHOOTING_INVALID');
    if (!field(file.originalName, 240) || !['image','attachment'].includes(file.kind)) fail(400,'STUDIO_SHOOTING_INVALID');
    currentSubject(subject);
    if (writeAdmission()!==true) fail(503,'WRITE_ADMISSION_DISABLED');
    db.prepare('INSERT INTO studio_shooting_draft VALUES(?,?,?) ON CONFLICT(id) DO NOTHING').run(intakeId,subject,clock());
    if (db.prepare('SELECT subject FROM studio_shooting_draft WHERE id=?').get(intakeId).subject!==subject) fail(404,'STUDIO_SHOOTING_NOT_FOUND');
    const saved=db.prepare('SELECT subject FROM studio_shooting_intake WHERE id=?').get(intakeId);
    if (saved) fail(saved.subject===subject?409:404,saved.subject===subject?'STUDIO_SHOOTING_ALREADY_SUBMITTED':'STUDIO_SHOOTING_NOT_FOUND');
    const result=uploadStore.save({...file,operationId:operation(intakeId)});
    if (!result?.ok) fail(result?.status>=400&&result.status<=499?result.status:503,result?.code??'STUDIO_SHOOTING_UPLOAD_FAILED');
    const {id:uploadId,name,kind,size}=result.upload;
    return {ok:true,upload:{id:uploadId,name,kind,size}};
  }
  function submit(subject, body) {
    const data = validate(body);
    const frozen = JSON.stringify(data);
    db.exec('BEGIN IMMEDIATE');
    try {
      currentSubject(subject);
      const previous=db.prepare('SELECT subject,payload FROM studio_shooting_intake WHERE id=?').get(body.id);
      if (previous) {
        if (previous.subject!==subject) fail(404,'STUDIO_SHOOTING_NOT_FOUND');
        if (previous.payload!==frozen) fail(409,'STUDIO_SHOOTING_CHANGED');
      } else {
        if (writeAdmission()!==true) fail(503,'WRITE_ADMISSION_DISABLED');
        const draft=db.prepare('SELECT subject FROM studio_shooting_draft WHERE id=?').get(body.id);
        if (draft && draft.subject!==subject) fail(404,'STUDIO_SHOOTING_NOT_FOUND');
        const owned = attachmentId => uploadStore
          ? draft?.subject===subject && uploadStore.owns({operationId:operation(body.id),attachmentId})===true
          : mayAttach({subject,intakeId:body.id,attachmentId})===true;
        if (data.attachmentIds.some(attachmentId => !owned(attachmentId)))
          fail(403,'STUDIO_SHOOTING_ATTACHMENT_FORBIDDEN');
        if (uploadStore && data.attachmentIds.length &&
            uploadStore.retain({operationId:operation(body.id),attachmentIds:data.attachmentIds})!==true)
          fail(403,'STUDIO_SHOOTING_ATTACHMENT_FORBIDDEN');
        db.prepare('INSERT INTO studio_shooting_intake(id,subject,payload,created) VALUES(?,?,?,?)').run(body.id,subject,frozen,clock());
      }
      const receipt=get(subject, body.id);
      db.exec('COMMIT');
      return receipt;
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  return {get,submit,upload};
}
