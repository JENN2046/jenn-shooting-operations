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
    const prior=previous?.observed&&JSON.parse(previous.observed);
    if((prior&&prior.status!=='unavailable')||active.has(version))return;
    db.prepare('INSERT OR IGNORE INTO studio_investigation VALUES(?,NULL,?)').run(version,clock());
    const record=value=>db.prepare('UPDATE studio_investigation SET observed=? WHERE version=? AND observed IS ?')
      .run(JSON.stringify(value),version,previous?.observed??null);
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
      let response,exhausted=false;
      try{response=await core.investigate(requestId,version,grant);}
      catch(e){exhausted=e.code==='INVESTIGATION_BUDGET_EXHAUSTED';}
      await ctx.reauthorize();
      if(closed)return;
      guard();
      const expected=observations.CURRENT==='matches'&&observations.RECEIPT==='verified'?2:3;
      if(ctx.revision()!==revision||reads.length!==expected||!['agent','rules'].includes(response?.source)||
        JSON.stringify(response.order)!==JSON.stringify(reads)||
        reads.some(action=>observations[action]!==response.observations?.[action])){
        // A lost response cannot erase an observed, already-budgeted read.
        // Unreachable Core or denied admission consumes no *observed* round.
        const rounds=(prior?.rounds??0)+Number(reads.length>0);
        record({status:exhausted||rounds>=4?'exhausted':'unavailable',rounds,observations:{}});
        return;
      }
      // Never substitute the model's conclusion for the owner's own observations.
      record({source:response.source,order:reads,observations,revision});
    }finally{active.delete(version);grants.delete(grant);}
  }
  function report(ctx) {
    const row=find.get(ctx.version);
    ctx.guard();
    const saved=row?.observed&&JSON.parse(row.observed);
    const {recovery:now,...receipt}=ctx.snapshot();
    const same=saved?.source&&saved.revision===ctx.revision()&&saved.observations.CURRENT===now.goal&&saved.observations.RECEIPT===now.operation;
    const status=active.has(ctx.version)?'checking':saved?.status??
      (now.operation==='unknown'||now.goal==='unknown'?'insufficient_evidence':
        now.goal==='matches'?'verified':'changed');
    return {...receipt,recovery:{...now,status,source:same?saved.source:'rules',...(same&&{order:saved.order}),
      ...(same&&saved.observations.TRACE&&{trace:saved.observations.TRACE}),
      ...(saved?.source&&!same&&{changedSinceCheck:true}),
      waiting:status==='unavailable'||(!saved&&status==='insufficient_evidence')}};
  }
  return {probe,run,report,close(){closed=true;grants.clear();}};
}
