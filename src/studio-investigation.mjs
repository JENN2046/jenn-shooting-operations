import {randomBytes} from 'node:crypto';

const denied=()=>Object.assign(Error('STUDIO_INVESTIGATION_FORBIDDEN'),{status:403,code:'STUDIO_INVESTIGATION_FORBIDDEN'});

// Only the authenticated owner request can lend a short-lived read capability.
// It captures the original decision, not the bearer, browser cookie or write API.
export function studioInvestigation({db,core,clock}) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_investigation(
    version TEXT PRIMARY KEY REFERENCES studio_decision(version),
    observed TEXT, created INTEGER NOT NULL) STRICT`);
  const find=db.prepare('SELECT observed FROM studio_investigation WHERE version=?');
  const grants=new Map(),active=new Set();
  let closed=false;
  async function probe({grant,requestId,version,action}) {
    const scope=grants.get(grant);
    if(!scope||scope.requestId!==requestId||scope.version!==version||closed||clock()>scope.until)throw denied();
    await scope.reauthorize();
    if(closed||grants.get(grant)!==scope||clock()>scope.until)throw denied();
    return {requestId,version,action,observation:scope.read(action)};
  }
  async function run(ctx) {
    const {version,requestId,guard,inspect}=ctx;
    guard();
    const previous=find.get(version);
    if(previous?.observed||active.has(version))return;
    db.prepare('INSERT OR IGNORE INTO studio_investigation VALUES(?,NULL,?)').run(version,clock());
    const grant=randomBytes(32).toString('base64url');
    const reads=[],observations={};
    let revision;
    const read=action=>{
      guard();
      if(action==='AUTHORIZE')return 'authorized';
      const mismatch=observations.CURRENT!=='matches'||observations.RECEIPT!=='verified';
      if(reads.includes(action)||!(['CURRENT','RECEIPT'].includes(action)||
        action==='TRACE'&&reads.length===2&&mismatch))throw denied();
      revision??=ctx.revision();
      if(ctx.revision()!==revision)throw denied();
      const value=inspect(action);
      reads.push(action);
      observations[action]=value;
      return value;
    };
    active.add(version);
    grants.set(grant,{requestId,version,until:clock()+15000,read,reauthorize:ctx.reauthorize});
    try {
      let response;
      try{response=await core.investigate(requestId,version,grant);}
      catch{return;} // No replay. The native receipt remains readable independently.
      await ctx.reauthorize();
      if(closed||ctx.revision()!==revision)return;
      guard();
      const expected=observations.CURRENT==='matches'&&observations.RECEIPT==='verified'?2:3;
      if(reads.length!==expected||!['agent','rules'].includes(response?.source)||
        JSON.stringify(response.order)!==JSON.stringify(reads)||
        reads.some(action=>observations[action]!==response.observations?.[action]))return;
      // Do not substitute the agent's conclusion for the owner's own observations.
      db.prepare('UPDATE studio_investigation SET observed=? WHERE version=? AND observed IS NULL')
        .run(JSON.stringify({source:response.source,order:reads,observations,revision}),version);
    }finally{active.delete(version);grants.delete(grant);}
  }
  function report(ctx) {
    const row=find.get(ctx.version);
    ctx.guard();
    const saved=row?.observed&&JSON.parse(row.observed);
    const {recovery:now,...receipt}=ctx.snapshot();
    const same=saved&&saved.revision===ctx.revision()&&saved.observations.CURRENT===now.goal&&saved.observations.RECEIPT===now.operation;
    return {...receipt,recovery:{...now,source:same?saved.source:'rules',...(same&&{order:saved.order}),
      ...(same&&saved.observations.TRACE&&{trace:saved.observations.TRACE}),
      ...(saved&&!same&&{changedSinceCheck:true}),waiting:!saved&&Boolean(row||now.operation==='unknown')}};
  }
  return {probe,run,report,close(){closed=true;grants.clear();}};
}
