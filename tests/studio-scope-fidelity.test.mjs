import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectStudioScope as inspect, studioScopeCanResume} from '../public/studio-scope-fidelity.js';

function expectBlocked(kind, examples) {
  for(const text of examples) {
    const result=inspect(text);
    assert.equal(result.blocked,true,text);
    assert.equal(result.kind,kind,text);
    assert.ok(result.message,text);
  }
}

test('date ranges are not silently reduced to one day or widened to the default horizon',()=>{
  expectBlocked('date_span',[
    '明后两天都行，找够480分钟，可以拆三段','明后天都行','今明后3天内找90分钟',
    '今天到大后天找三小时','10月14日到16日拍四小时','10月14日～10月16号',
    '2026-12-24 至 2026-12-27','12/24-12/27','下周一到周五找90分钟',
    '从下个星期开始','下周找90分钟','这个月哪天方便','12月内都行',
    '截至周五能拍一小时吗','后天以后拍','未来两周内排三小时','工作日找半小时',
    '未来几天找90分钟','未来2-3天找三小时','下半周排三小时'
  ]);
  const both=inspect('明后两天都行，找够480分钟，可以拆三段');
  assert.match(both.message,/拆分/u);
  assert.match(both.message,/未改查更大的范围/u);
});

test('alternatives, exclusions and unsupported date aliases do not become arbitrary dates',()=>{
  expectBlocked('date_choice',[
    '周三或周五都可以','周三下午、周五上午','明天或大后天',
    '10月14或15日','10月14日不行，其他都行','除了周三哪天都行',
    '明天9点或后天10点'
  ]);
  expectBlocked('date_unresolved',['礼拜三拍两小时','三天后拍','中秋节后再找']);
});

test('window search and time-zone recognition keep these constraints distinct from exact checks',()=>{
  expectBlocked('clock_window',[
    '明天下午两点到四点之间找90分钟','明天14:00–16:00找45分钟',
    '明天14:00以后能拍60分钟吗','明天下午五点之前拍完',
    '明天上午或下午都行','明天不要晚上','明天下午两到四之间找一小时'
  ]);
  expectBlocked('time_zone',[
    '按东京时间明天15:00-19:00','明天 JST 15:00-19:00','今天按东京18:00',
    '明天东京九点开拍','纽约当地时间14:00到16:00','明天 UTC+09:00 一小时',
    '明天 Asia/Tokyo 15:00开始','我的时间今天下午四点','明天美国东部时间15:00'
  ]);
  assert.match(inspect('东京时间下午两点').message,/北京时间/u);
});

test('recognizes a zone declaration without enumerating cities or guessing an offset',()=>{
  expectBlocked('time_zone',[
    '温哥华时间明天下午三点到四点','明天下午3点到4点，温哥华时间',
    '明天按温哥华时间拍90分钟','温哥华时间','明天按惠灵顿时间拍90分钟',
    '明天Vancouver时间15:00-17:00','按Montréal的时间本周五15:00',
    'Vancouver time 明天15:00到16:00','15:00 to 17:00 Vancouver time',
    'バンクーバー時間 明天15:00到16:00','몬트리올 시간 오후 3시',
    'hora de Bogotá 下午三点','heure de Montréal 15:00','São Paulo time 星期五15:00',
    '辛辛那提当地时间','明天三点到四点温哥华时间','明天下午三点，按顾客当地时间',
    '明天2026-12-15T15:00-07:00','明天15:00+09:00','明天15:00Z',
    'UTC0900 15:00','明天 America/Vancouver 15:00','明天北京和温哥华时间都对照一下',
    '不是北京时间，明天15:00到17:00','明天不用中国时间，15:00到17:00','明天15:00不按北京时间'
  ]);
  for(const text of [
    '明天用北京时间下午三点','中国时间明天下午三点到五点','China Standard Time 明天15:00',
    '明天按北京当地的时间下午三点到五点','按中国的时间明天下午三点',
    '明天 Shanghai time 15:00','明天 09:00-11:00','明天15:00-17:00 Asia/Shanghai',
    '拍摄时间明天下午三点到五点','明天开拍时间14:30，拍90分钟','开始时间明天13:30',
    '看看明天还有时间拍90分钟吗','我还有时间','时间够不够','有空时间','我想了解拍摄时间',
    '明天三点我有时间','换个时间查','上报时间是明天9:00','送样时间明天下午三点',
    '预计收样时间是明天下午三点','shooting time 15:00 tomorrow','have time tomorrow?',
    '还有其他时间吗','其他时间','空闲时间明天下午三点还有吗','缓冲时间','周三的时间','下午时间再确认',
    'Seattle时间款明天拍90分钟','温哥华款的拍摄时间明天15:00'
  ]) assert.ok(!inspect(text).kinds.includes('time_zone'),text);
  const pending=['time_zone'];
  const resolve=text=>studioScopeCanResume(pending,{text,exactComplete:true,guard:inspect(text)});
  assert.equal(resolve('改用中国标准时间，明天15:00到17:00'),true);
  assert.equal(resolve('改用Beijing time，明天15:00到17:00'),true);
  assert.equal(resolve('改用温哥华时间，明天15:00到17:00'),false);
  assert.equal(resolve('不按北京时间，明天15:00到17:00'),false);
});

test('a marked named clock frame cannot become Beijing merely by omitting 时间',()=>{
  expectBlocked('time_zone',[
    '明天按温哥华14:00到17:00','明天用雷克雅未克14:00到17:00',
    '以蒙特利尔下午两点到五点核对明天','明天按照Vancouver 14:00到17:00',
    '明天按新喀里多尼亚两点半到五点','用Malmö 3pm查明天',
    '明天按ヴァンクーバー14:00到17:00'
  ]);
  for(const text of [
    '明天用北京时间14:00到17:00','明天按北京14:00到17:00','明天以中国下午两点到五点为准',
    '明天用Vancouver时间款的拍摄时间14:00到17:00',
    '明天按原来的14:00到17:00','明天用之前的下午两点到五点',
    '明天以固定14:00到17:00为准','明天按实际14:00到17:00',
    '明天按预约14:00到17:00','明天以预留14:00到17:00为准',
    '明天按拍摄14:00到17:00','明天按时长14:00到17:00',
    '明天按原计划的拍摄时间14:00到17:00','按明天下午两点到五点',
    '明天按十四点整开始拍90分钟','用下午两点到四点','按14:00到17:00查'
  ]) assert.ok(!inspect(text).kinds.includes('time_zone'),text);
});

test('split permission and split constraints are not treated as equivalents',()=>{
  expectBlocked('split_scope',[
    '拍480分钟，可以拆三段','拆成3个场次','最多分两天','分开拍也可以',
    '我想拍480分钟，允不允许跨天','能不能跨天','跨天可以吗',
    '可以跨天，但是不超过三段','跨两天拍'
  ]);
  expectBlocked('split_conflict',['不允许跨天，但跨天也行','必须连续拍，但我允许跨天']);
  for(const text of ['不能拆开','只要一天拍完，别跨天','只要连续四小时','不接受分段']) {
    assert.equal(inspect(text).blocked,false,text);
    assert.equal(inspect(text).denySplit,true,text);
    assert.equal(inspect(text).allowSplit,false,text);
  }
  for(const text of ['可以跨天','跨天也行','允许分几天','我想拍480分钟，可以跨天']) {
    assert.equal(inspect(text).blocked,false,text);
    assert.equal(inspect(text).allowSplit,true,text);
  }
});

test('known normal requests and genuinely absent dates remain eligible for normal parsing',()=>{
  for(const text of [
    '这款要拍90分钟','哪天能拍90分钟','不指定日期，拍摄三小时','帮我查接下来能拍四小时的空档',
    '下 周 三 下午拍 90 分钟','今天15:00-19:00','今天下午三点到七点',
    '明天14:00-16:00，拍120分钟','北京时间下周三15:00到17:00',
    '明天15:00-17:00 Asia/Shanghai','东京款拍半小时','12月14日拍90分钟','后天呢','明天下午'
  ]) assert.equal(inspect(text).blocked,false,text);
  for(const text of ['明天15点到19点，别加班','这个时段不接受加班','不要超过下班时间'])
    assert.equal(inspect(text).denyOvertime,true,text);
  assert.equal(inspect('明天15点到19点').denyOvertime,false);
});


test('pending hard scope cannot evaporate when another field changes',()=>{
 const previous=inspect('后天伦敦时间14:00至17:00');
 const check=(kinds,text,exactComplete=false,datedDuration=false)=>studioScopeCanResume(kinds,
   {text,exactComplete,datedDuration,guard:inspect(text)});
 assert.ok(previous.kinds.includes('time_zone'));
 for(const partial of ['改成两小时','是','后天呢','改成北京时间','后天下午四点到六点'])
   assert.equal(check(previous.kinds,partial,partial.endsWith('到六点')),false,partial);
 assert.equal(check(previous.kinds,'后天用北京时间16:00到18:00',true),true);
 assert.equal(check(previous.kinds,'后天改按北京时间找两小时',false,true),true);
 const layers=inspect('明后两天都行，找够480分钟，可以拆三段');
 assert.ok(layers.kinds.includes('date_span'));
 assert.ok(layers.kinds.includes('split_scope'));
 assert.equal(check(layers.kinds,'只查明天，拍480分钟',false,true),false);
 assert.equal(check(layers.kinds,'明天拍480分钟，不跨天',false,true),false);
 assert.equal(check(layers.kinds,'只查明天，拍480分钟，不跨天',false,true),true);
 assert.equal(check(['clock_window'],'明天下午两点到四点',true),false);
 assert.equal(check(['clock_window'],'只查明天下午两点到四点',true),true);
 assert.equal(check(['context_rejected'],'后天呢'),false);
 assert.equal(check(['context_rejected'],'后天下午两点到四点',true),true);
 assert.equal(check(['duration_conflict'],'改成两小时'),false);
 assert.equal(check(['duration_conflict'],'保留开始时间'),false);
 assert.equal(check(['duration_conflict'],'后天下午四点到六点',true),true);
 assert.equal(check(['duration_conflict','time_zone'],'后天下午四点到六点',true),false);
 assert.equal(check(['duration_conflict','time_zone'],'后天按北京时间16:00到18:00',true),true);
});


test('hard single-day variants conflict with positive split permission but ordinary starts do not',()=>{
  for(const text of ['只能10月14日下午，拍180分钟，也接受跨天','必须在10月14日下午拍180分钟，可以跨天',
    '限定在2026-10-14下午，拍180分钟，也允许跨天','10月14日下午才行，拍180分钟，跨天也行',
    '仅能周三上午拍90分钟，可以跨天']){
    const got=inspect(text);
    assert.ok(got.kinds.includes('day_split_conflict'),text);
    assert.equal(got.allowSplit,false,text);
  }
  for(const text of ['10月14日下午拍180分钟，也接受跨天','只能从10月14日开始，拍180分钟，也接受跨天',
    '只能拍180分钟，10月14日下午查，也接受跨天','不只查10月14日下午，拍180分钟，可以跨天']){
    const got=inspect(text);
    assert.ok(!got.kinds.includes('day_split_conflict'),text);
    assert.equal(got.allowSplit,true,text);
  }
});

test('mixed single-day/split scope requires both a full query and an explicit choice',()=>{
 const can=(text,datedDuration=true)=>studioScopeCanResume(['day_split_conflict'],{text,datedDuration,exactComplete:false,guard:inspect(text)});
 assert.equal(can('10月14日下午拍120分钟'),false);
 assert.equal(can('10月14日下午拍120分钟，可以跨天'),false);
 assert.equal(can('不再限定一天，可以跨天',false),false);
 assert.equal(can('只查10月14日下午拍120分钟'),true);
 assert.equal(can('10月14日下午拍120分钟，不跨天'),true);
 assert.equal(can('不再限定一天，从10月14日下午查，拍180分钟，可以跨天'),false);
 assert.equal(can('不再限定一天，从10月14日开始，拍180分钟，可以跨天'),true);
});


test('a first-day-only band or clock in a split search does not widen or apply to all days',()=>{
 const first='不限定当天了，从10月14日下午开始，拍180分钟，允许跨天';
 for(const text of [first,'从10月14日15:00开始拍180分钟，同意跨天',
   '以10月14日上午为起点，拍两小时，允许跨天','从10月14日开始，首日下午才可以，拍180分钟，允许跨天']){
   assert.ok(inspect(text).kinds.includes('first_day_window'),text);
   assert.equal(inspect(text).allowSplit,false,text);
 }
 assert.equal(inspect('从10月14日下午开始，拍180分钟',{inheritedSplit:true}).kind,'first_day_window');
 assert.equal(inspect('明天下午三点开始拍90分钟',{inheritedSplit:true}).blocked,false);
 const ok='从10月14日开始，拍180分钟，允许跨天';
 assert.equal(inspect(ok).blocked,false);
 const next=(text,datedDuration)=>studioScopeCanResume(['first_day_window'],
   {text,exactComplete:false,datedDuration,guard:inspect(text)});
 assert.equal(next('改成120分钟',false),false);
 assert.equal(next('只查10月14日下午120分钟，允许跨天',true),false);
 assert.equal(next(ok,true),true);
 assert.equal(next('只查10月14日下午拍120分钟，不跨天',true),true);
 assert.equal(next('只查10月14日下午拍120分钟',true),true);
});
