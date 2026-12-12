import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStudioScope} from '../public/studio-scope-fidelity.js';
import {
  emptyStudioRestrictions, studioRestrictionsForTurn, studioSplitDatePin, projectStudioRestrictions
} from '../public/studio-query-restrictions.js';

const turn=(prev,text)=>studioRestrictionsForTurn(prev,text,inspectStudioScope(text));
const empty=emptyStudioRestrictions();

test('one order keeps explicit overtime refusal over time/date/band edits, until explicit reversal',()=>{
  const refusal=turn(empty,'不考虑加班');
  assert.deepEqual(refusal.restrictions,{overtime:'deny',split:null});
  assert.equal(refusal.onlyRestrictions,true);
  let state=refusal.restrictions;
  for(const text of ['后天呢','那下午呢','再改成90分钟','可以加班吗','可以加班？','如果可以加班']){
    const next=turn(state,text);
    assert.equal(next.restrictions.overtime,'deny',text);
    assert.equal(next.spoken.overtime,null,text);
    state=next.restrictions;
  }
  const reversal=turn(state,'可以加班，后天下午三点到七点');
  assert.equal(reversal.restrictions.overtime,'allow');
  assert.equal(reversal.lookupText,'后天下午三点到七点');
  assert.equal(turn(empty,'后天呢').restrictions.overtime,null,'new order / reset has no inherited preference');
});

test('split and overtime are independent and are projected on actual request shape',()=>{
  let state=turn(empty,'不加班，也不跨天').restrictions;
  assert.deepEqual(state,{overtime:'deny',split:'deny'});
  assert.equal(turn(state,'改成七小时').restrictions.split,'deny');
  assert.equal(turn(state,'是否可以跨天？').restrictions.split,'deny');
  state=turn(state,'允许跨天').restrictions;
  assert.deepEqual(state,{overtime:'deny',split:'allow'});
  assert.equal(projectStudioRestrictions({range:true,duration:420},state).allowSplit,true);
  const exact=projectStudioRestrictions({range:false,startsAt:'2026-10-14T07:00:00.000Z',duration:180},state);
  assert.equal(exact.allowSplit,false,'cross-day permission must not broaden an exact clock request');
  assert.equal(exact.noOvertime,true);
  state=turn(state,'这单不跨天了').restrictions;
  assert.equal(projectStudioRestrictions({range:true,duration:420},state).allowSplit,false);
});

test('contradiction is not permission; an explicit rejection is not accidentally stripped into an action',()=>{
  const keep=turn(empty,'不申请加班');
  assert.equal(keep.lookupText,'');
  assert.equal(keep.restrictions.overtime,'deny');
  const contradictory=turn(keep.restrictions,'不考虑加班，也可以加班');
  assert.equal(contradictory.conflict,'overtime');
  assert.equal(contradictory.restrictions.overtime,'deny');
  const split=turn({overtime:null,split:'deny'},'允许跨天，又要求不跨天');
  assert.equal(split.conflict,'split');
  assert.equal(split.restrictions.split,'deny');
});


test('an explicit day stays scoped across a follow-up even with older split permission',()=>{
  const day='2026-10-14';
  const allowed={overtime:null,split:'allow'};
  assert.equal(studioSplitDatePin({text:'只查10月14日',explicitDate:day,spokenSplit:'allow'}),true);
  assert.equal(studioSplitDatePin({text:'10月14日拍三小时',explicitDate:day}),true);
  assert.equal(studioSplitDatePin({text:'改拍四小时',previousPin:true}),true);
  assert.equal(studioSplitDatePin({text:'10月14日拍480分钟，允许跨天',explicitDate:day,spokenSplit:'allow'}),false);
  assert.equal(projectStudioRestrictions({range:true,splitDayPin:true},allowed).allowSplit,false);
});


test('contradictory single-day plus split message cannot mutate old permission',()=>{
 const previous={overtime:null,split:'deny'};
 const next=turn(previous,'只能10月14日下午，拍180分钟，也接受跨天');
 assert.deepEqual(next.restrictions,previous);
 assert.equal(next.spoken.split,null);
 assert.equal(next.conflict,'split');
});
