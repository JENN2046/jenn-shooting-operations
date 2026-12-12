import {inspectStudioScope,studioScopeCanResume} from './studio-scope-fidelity.js?v=studio-r20-first-day-window';
import {emptyStudioRestrictions,studioRestrictionsForTurn,studioSplitDatePin,projectStudioRestrictions} from './studio-query-restrictions.js?v=studio-r20-first-day-window';
const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const bj=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const isoDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const hour=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const days=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const cnDigits='零一二三四五六七八九';
function cnNumber(value){
  if(!value)return NaN;
  if(/^\d+$/.test(value))return +value;
  if(value==='两')return 2;
  if(value.length===1&&cnDigits.includes(value))return cnDigits.indexOf(value);
  const parts=value.split('十');
  if(parts.length===2){const [h,l]=parts;return (h?cnDigits.indexOf(h):1)*10+(l?cnDigits.indexOf(l):0);}
  return NaN;
}
const numericDate=/(?<![A-Za-z0-9])(?:(?<year>[0-9]{4})\s*(?<sep>[-/.])\s*(?<month>[0-9]{1,2})\s*\k<sep>\s*(?<day>[0-9]{1,2})|(?<shortMonth>[0-9]{1,2})\s*[-/]\s*(?<shortDay>[0-9]{1,2}))(?![0-9]|\s*[-/.]\s*[0-9])(?!\s*(?:小时|分钟|秒))/g;
const writtenYear='[0-9]{4}|[零〇○一二三四五六七八九]{4}';
const dateDigit='[零〇○一二三四五六七八九十两廿卅0-9]';
const writtenDate=new RegExp('(?<![A-Za-z0-9零〇○一二三四五六七八九十两廿卅])'
  +'(?:(?<year>'+writtenYear+')\\s*年\\s*|(?<yearOffset>今|明|去)\\s*年\\s*)?'
  +'(?<month>'+dateDigit+'{1,3})\\s*月\\s*(?<day>'+dateDigit+'{1,3})(?!'+dateDigit+')(?:\\s*[日号])?','g');
const calendarWeek=/(?:(这|本|下)\s*(?:个\s*)?)?(?:周|星期)\s*([一二三四五六日天1-7])/g;
const relative={大后天:3,后天:2,明天:1,明早:1,明晚:1,明日:1,今天:0,今日:0,今早:0,今晚:0,昨天:-1,昨晚:-1,前天:-2,大前天:-3};
const relativeDate=/大\s*后\s*天|后\s*天|明\s*[天早晚日]|今\s*[天日早晚]|昨\s*[天晚]|大\s*前\s*天|前\s*天/g;
const looseDate=new RegExp(
  dateDigit+'+\\s*[年月日号]|[0-9]{4}\\s*[-/.]\\s*[0-9]+|'
  +'(?:[上下]\\s*(?:个\\s*)?){1,2}(?:周|星期|月)|[本这]\\s*(?:个\\s*)?(?:周|星期|月)|'
  +'上\\s*$|下\\s*$|(?:周|星期)\\s*[0-9]|(?:周|星期)末|月(?:底|初|中旬)|[今明去后前]年|'
  +'[哪几]\\s*(?:年|月|日|号|天)|换\\s*(?:一|个|另)?\\s*天|'
  +dateDigit+'+\\s*(?:个\\s*)?(?:天|周|星期)\\s*(?:以|之)?\\s*[前后]');
const normalizeQuestion=text=>text.normalize('NFKC').replace(/[−–—]/g,'-');
function datePart(value){
  if(/^\d{1,2}$/.test(value))return +value;
  value=value.replace(/[〇○]/g,'零').replace(/^廿/u,'二十').replace(/^卅/u,'三十');
  return /^(?:[零一二三四五六七八九两]|[二三]?十[一二三四五六七八九]?)$/u.test(value)?cnNumber(value):NaN;
}
const dateYear=value=>/^\d{4}$/.test(value)?Number(value):Number([...value.replace(/[〇○]/g,'零')].map(d=>cnDigits.indexOf(d)).join(''));
function concreteDate(year,month,day){
  if(!Number.isInteger(year)||year<1000||year>9999||!Number.isInteger(month)||month<1||month>12||!Number.isInteger(day)||day<1||day>31)return null;
  const value=year+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
  return days(value,0)===value?value:null;
}
function questionDate(text,today) {
  const dates=[],year=Number(today.slice(0,4)),last=days(today,31);
  const record=(m,d,y=null)=>{
    const date=concreteDate(y??year,datePart(m),datePart(d));
    if(y!==null||date&&date>=today&&date<=last){dates.push(date);return;}
    const next=concreteDate(year+1,datePart(m),datePart(d));
    dates.push(next&&next>=today&&next<=last?next:date);
  };
  // Consume complete date tokens first, then check the leftover for any other
  // date intention. An unsupported alternative cannot disappear behind a valid date.
  const undecidedPrefix=/(?:上|下|本|这)\s*(?:个\s*)?$/u;
  const stripped=text.replace(writtenDate,(...match)=>{
    const {year:y,yearOffset,month,day}=match.at(-1);
    record(month,day,y?dateYear(y):yearOffset?year+({今:0,明:1,去:-1}[yearOffset]):null);
    return '◇';
  }).replace(numericDate,(...match)=>{
    const {year:y,month,day,shortMonth,shortDay}=match.at(-1);
    record(month??shortMonth,day??shortDay,y?Number(y):null);
    return '◇';
  }).replace(relativeDate,(term,index,source)=>{
    // No silent prefix matches in phrases like "后天以后"/"前天后的某一天".
    if(/^\s*(?:起|[以之]?[前后])/u.test(source.slice(index+term.length)))dates.push(null);
    else dates.push(days(today,relative[term.replace(/\s/g,'')]));
    return '◇';
  }).replace(calendarWeek,(token,week,name,index,source)=>{
    if(undecidedPrefix.test(source.slice(0,index))||/^\s*(?:起|[以之]?[前后])/u.test(source.slice(index+token.length))){
      dates.push(null);return '◇';
    }
    const weekday=new Date(today+'T00:00:00Z').getUTCDay()||7;
    const target=/^[1-7]$/.test(name)?Number(name):('一二三四五六日天'.indexOf(name)%7)+1;
    const offset=target-weekday;
    dates.push(days(today,offset+(week==='下'||!week&&offset<0?7:0)));
    return '◇';
  });
  // "12月15/16日", "15号", or "下下周" aren't another verified single date.
  if(looseDate.test(stripped)||new RegExp('◇\\s*(?:[-/、~～]|至|到)\\s*'+dateDigit).test(stripped)
    ||/上\s*(?:个\s*)?(?:周|星期)/u.test(text)||dates.includes(null)||new Set(dates).size>1)return {date:null,remainder:stripped};
  return {date:dates[0],remainder:stripped};
}
const durationNumber='[0-9]+|[零一二三四五六七八九十两]+';
const amount='('+durationNumber+')';
const hourTerm='\\s*(?:个\\s*)?小时';
const minuteTerm='\\s*分(?:钟)?';
const durationWords=new RegExp(amount+'\\.5'+hourTerm+'|'+amount+'\\s*(?:个\\s*)?半\\s*小时|'
  +amount+hourTerm+'\\s*半|'+amount+hourTerm+'\\s*'+amount+minuteTerm+'|半'+hourTerm+'|'
  +amount+hourTerm+'|'+amount+minuteTerm,'g');
const clock=/(?<![0-9])(?:[0-9]{1,2}\s*:\s*[0-9]{0,2}(?![0-9])|[0-9零一二三四五六七八九十两]+\s*(?:点(?:钟)?|时(?!长))(?:\s*(?:半|一刻|三刻|[0-9零一二三四五六七八九十两]+\s*分(?!钟)))?)/g;
const exactDaypart=/(凌晨|早上|上午|中午|下午|傍晚|晚上|晚间)\s*$/u;
function clockMinutes(raw,part){
  const colon=raw.match(/^(\d{1,2})\s*:\s*(\d{2})$/u);
  const spoken=raw.match(/^([0-9零一二三四五六七八九十两]+)\s*(?:点(?:钟)?|时)(?:\s*(半|一刻|三刻|[0-9零一二三四五六七八九十两]+)\s*(?:分)?)?$/u);
  if(!colon&&!spoken)return null;
  let h=cnNumber((colon||spoken)[1]);
  const tail=(colon||spoken)[2]?.replace(/^零(?=[一二三四五六七八九]$)/u,'');
  const m=tail==='半'?30:tail==='一刻'?15:tail==='三刻'?45:tail===undefined?0:cnNumber(tail);
  if(!Number.isInteger(h)||!Number.isInteger(m)||h>23||h<0||m>59||m<0)return null;
  if(part){
    if(h===0&&/中午|下午|傍晚|晚上|晚间/u.test(part))return null;
    if(h>12&&/凌晨|早上|上午/u.test(part))return null;
    if(h<12&&(/下午|傍晚|晚上|晚间/u.test(part)||part==='中午'&&h<=2))h+=12;
    if(h===12&&part==='凌晨')h=0;
    if(h===12&&m!==0&&/早上|上午/u.test(part))return null;
  } else if(!colon&&h>0&&h<13)return null;
  return h*60+m;
}
// Clock intent is explicit: either two endpoints, or a start plus a fresh duration.
export function readStudioExactClock(text,today,{explain=false}={}){
  const literals=[];
  const masked=normalizeQuestion(text).replace(clock,value=>{literals.push(value);return '◈';});
  const {date,remainder:maskedRemainder}=questionDate(masked,today);
  let index=0;
  const remainder=maskedRemainder.replace(/◈/g,()=>literals[index++]??'');
  const hits=[...remainder.matchAll(clock)];
  if(!hits.length)return undefined;
  if(hits.length>2||/(?:大约|大概|左右|前后|差不多|(?:^|[^以])之后|之前)/u.test(remainder))return null;
  const a=hits[0], b=hits[1], prefix=remainder.slice(0,a.index);
  const first=prefix.match(exactDaypart)?.[1]??(/(?:今|明)早/u.test(text)?'上午':/(?:今|明)晚/u.test(text)?'晚上':undefined);
  const start=clockMinutes(a[0].trim(),first);
  if(start===null)return null;
  const stated=questionDuration(remainder);
  let duration=stated;
  if(b){
    const between=remainder.slice(a.index+a[0].length,b.index);
    if(!/^\s*(?:到|至|[-—–~～])\s*(?:(?:凌晨|早上|上午|中午|下午|傍晚|晚上|晚间)\s*)?$/u.test(between))return null;
    const end=clockMinutes(b[0].trim(),between.match(exactDaypart)?.[1]??first);
    if(end===null||end<=start)return null;
    duration=end-start;
    if(stated!==undefined&&stated!==duration)return explain&&Number.isInteger(stated)
      ?{durationConflict:{date,start,interval:duration,requested:stated}}:null;
  }else{
    const tail=remainder.slice(a.index+a[0].length);
    if(!/^\s*(?:开始|开拍|[、，,；;。]|拍|要拍|需要)/u.test(tail)||!Number.isInteger(duration))return null;
  }
  return {date,start,duration};
}
export function studioExactFollowup(text,today,previous,uncertain=false){
  if(!previous?.startsAt)return undefined;
  const value=normalizeQuestion(text);
  const {date,remainder}=questionDate(value,today);
  if(date===undefined)return undefined;
  const short=remainder.replace(/[\s、，,。.!！?？]/gu,'');
  const onlyDate=/^(?:(?:那|如果|那如果|改查|查|换成|换到|再查|改成))*◇(?:呢|呀|啊|怎么样)?$/u.test(short);
  if(!onlyDate&&(statedBand(value)||questionDuration(remainder)!==undefined))return undefined;
  const formatted=hour.format(new Date(previous.startsAt));
  const [h,m]=formatted.split(':').map(Number);
  const candidate=typeof date==='string'?{date,start:h*60+m,duration:previous.duration}:null;
  return {candidate,confirm:!onlyDate||uncertain||!candidate};
}
function questionDuration(text) {
  text=text.replace(clock,' ');
  const hits=[...text.matchAll(durationWords)];
  if(!hits.length)return /小时|钟头|分钟|刻钟|半天|时长|[0-9]秒/.test(text)?null:undefined;
  if(hits.length!==1)return null;
  const [token,decimal,halfBefore,halfAfter,hours,minutes,hourOnly,minuteOnly]=hits[0];
  const index=hits[0].index, before=text.slice(0,index), after=text.slice(index+token.length);
  if(/(?:[\d.\-–~～至到]|不超过|至少|最多|不到|超过)$/.test(before.trimEnd())||/^(?:[\d.\-–~～至到]|半|多|后|之后|钟头|秒)/.test(after.trimStart())
    ||/小时|钟头|分钟|刻钟|半天|[0-9]秒/.test(before+after))return null;
  if(decimal||halfBefore||halfAfter)return cnNumber(decimal||halfBefore||halfAfter)*60+30;
  if(hours)return cnNumber(minutes)<60?cnNumber(hours)*60+cnNumber(minutes):null;
  if(hourOnly)return cnNumber(hourOnly)*60;
  return minuteOnly?cnNumber(minuteOnly):30;
}
function statedBand(text){
  if(/工作时段|全天|不限(?:时段)?|任意时段|随时/.test(text))return 'any';
  return /下午/.test(text)?'afternoon':/上午|早上|明早|今早/.test(text)?'morning':/晚上|晚间|今晚|明晚|昨晚/.test(text)?'evening':null;
}
// An explicit subject change starts a fresh lookup; a different date or slot
// does not. User-supplied identifiers remain outside the public lookup.
const subjectNoun='(?:工单|订单|项目|产品|款式|款|单子|单|任务|需求)';
const subjectQualifier='(?:这个|那个|这张|那张|这一|那一|前面(?:那)?|刚才(?:那)?|上一|另一)';
const subjectLead=/^(?:(?:好|那|然后|接下来|现在|接着|先|再(?!开)|我(?:想要|想|要|打算|准备)?(?:查|问|拍)?|想要|想|打算|准备|帮我(?:查|看)|这是)[\s、，,：:]*)*/u;
const newUnnamedSubject=new RegExp('^(?:(?:另外|另|新|下一)\\s*(?:[一1]\\s*)?(?:个|张|批|款|组|笔)?\\s*'+subjectNoun+
  '|(?:另外|另|换|新|下)\\s*[一1]\\s*(?:款|批|张单)|(?:换|新建|新增|再开)\\s*(?:[一1]\\s*)?(?:个|张|笔)?\\s*'+subjectNoun+')','u');
const subjectTransition='(?:换(?:成|为|到|给|个|一)|切(?:换)?到|改(?:成|为|给|聊|问|查|看|说)|转(?:到|去)|说回|另(?:查|看|问))';
const namedNewSubject='(?!同(?:一|个|款)|这(?:一|款|个|张|单)|那(?:一|款|个|张|单)|原来|刚才|之前|(?:今|明|后)天|[上下本这]周|周|星期|上午|下午|晚上|中午|早上|[0-9]+[月日号点时])(?:[\\p{L}0-9_-]{1,14}?(?:的)?)?'+subjectNoun;
const subjectEnd='(?=[，,。；;：:\\s]|$|想|还|的|呢|明|后|今|要|需|拍|查|找|预|了|[0-9])';
const describedSubject=new RegExp('^'+subjectTransition+'\\s*'+namedNewSubject+subjectEnd,'u');
const explicitMedialSubject=new RegExp('(?:给|替|针对)(?:另外|另|新|下一)\\s*(?:[一1]\\s*)?(?:个|张|批|款|组|笔)?\\s*'+subjectNoun+subjectEnd,'u');
const colorSubject=/^(?:[黑白红蓝灰粉绿黄紫橙棕银金青米咖藏青]{1,3}(?:色)?(?:的)?(?:这)?款|(?:SKU|款号)\s*[A-Za-z0-9][A-Za-z0-9_-]{0,25})(?=[，,。；;：:\s]|$|想|还|的|呢|明|后|今|要|需|拍|预)/iu;
export function studioSubjectTurn(text){
  const value=normalizeQuestion(text).trim();
  const starts=[];
  // A deliberate new subject may appear after an old-order stop or other
  // complete clause. Only conditions on its side of the boundary apply to it.
  for(const clause of value.matchAll(/[^，,。；;！？!?\n]+/gu)){
    const head=clause[0].trim().replace(subjectLead,'');
    const unnamed=head.match(newUnnamedSubject);
    const named=colorSubject.test(head);
    if(!(unnamed||describedSubject.test(head)||named||explicitMedialSubject.test(head)))continue;
    if(starts.at(-1)?.unnamedOnly&&named){starts.at(-1).unnamedOnly=false;continue;}
    starts.push({index:clause.index,unnamedOnly:unnamed?.[0]===head});
  }
  if(!starts.length)return {newSubject:false,text:value,previousText:'',ambiguous:false};
  const start=starts[0].index;
  return {newSubject:true,text:value.slice(start).trim(),previousText:value.slice(0,start).trim(),ambiguous:starts.length>1};
}
export function startsNewStudioSubject(text){return studioSubjectTurn(text).newSubject;}

// Pausing/rejecting the subject is distinct from a command to change a real order.
const rejectedSubject=new RegExp('(?:不是|不查|不聊|别查|别排|不要查|不要排|不看)\\s*'+subjectQualifier+
  '(?:张|个|款|笔)?'+subjectNoun+'|(?:'+subjectQualifier+'(?:张|个|款|笔)?'+subjectNoun+
  '|'+subjectNoun+')(?:先)?(?:暂停|停一下|先停|先放一放|先放着|先搁置|不(?:查|拍|安排)(?:了)?|别(?:继续)?查)|'
  +'(?:别|不要|不用)(?:再)?(?:帮我|替我)?(?:操作|继续查|再查|查这个|查那个|查了)|'
  +'^(?:(?:这个|那就|我们|先|暂时)\\s*)*(?:暂停|停一下|先停|放一放|放着|搁置|不(?:要|用|再)?继续|不查了|不聊了|暂停查档)(?=[，,。.!！]|$)','u');
export function pausesStudioSubject(text){
  const value=normalizeQuestion(text).trim();
  const namedDenial=/^(?:(?:先|那|不是说|我说的)\s*)*(?:不是|不查|不聊)\s*/u;
  const bareName=value.replace(namedDenial,'');
  return rejectedSubject.test(value)||bareName!==value&&colorSubject.test(bareName);
}
const politerTail='[。！!？?]*$';
const recheckRequest=new RegExp(
  '^(?:(?:请|帮我|麻烦)\\s*)?(?:(?:再(?:重新)?|重|重新)\\s*(?:查|核对)(?:查|一遍|一次|一下|一下子)?|再看看)(?:\\s*(?:原时段|同一时段|原来的时段|刚才那段))?(?:[吧呢])?'+politerTail,'u');
const releasedClock=/(?:几点都行|什么时间都行|哪个时段都行|时间不限|不(?:限|指定|用按原来的)(?:时段|时间|钟点)|(?:任意|不限|放宽到)(?:一个)?(?:时间|时段)|按全天|全天找|换成(?:上午|下午|晚上))/u;
const noSplitRequest=/(?:不|别)(?:要|允许|考虑|接受|可以)?(?:跨天|跨日|跨日期)|只能当天拍/u;
const rejectedTime=/(?:不要|别|不考虑|排除|避开)\s*(?:查|排|约|拍|选)(?!摄时长)|(?:这个|该|这段|上述)\s*(?:时段|时间|空档)?\s*(?:不要|不考虑|不行)|(?:点(?:半)?|时(?:半)?|分|\d:\d{2})\s*(?:不要|不考虑|不行)(?=[$，,、。.!！]|$)/u;
const chooseWholeInterval=/^(?:(?:请|就|那|只)\s*)*(?:(?:查|核对)整(?:段|个时段)|按整(?:段|个时段)(?:查|核对)|按(?:原|给定)?起止(?:时间)?(?:查|核对))[。！!]?$/u;
const followupLead=/^(?:那|再查|改(?:成|查|到)|换(?:成|到)|还是|同样|保留|维持)/u;
const yesOnly=/^(?:是|是的|对|对的|好|好的|可以|按原时段)[。！!]?$/u;
export function studioNonLookupIntent(text){
  const value=normalizeQuestion(text).trim();
  if(/(?:取消|撤回|作废)(?:刚才|这个|那个|这笔|上一条|原来|它|申请|提交|预约|工单)|^(?:算了|不用了|取消|撤回|别(?:提交|申请|排))(?=[，,。.!！]|$)|不(?:要|想|再)?(?:提交|申请)|不申报/u.test(value))return 'cancel';
  if(/(?:批准|审批|代批|帮我批|替我批|同意加班|签字|授权放行|拍板|确认排期|确认排班)/u.test(value))return 'approve';
  const submitVerb=/(?:提交|递交|送交|发起|发送|提报)[^。！？?]{0,54}(?:申请|申请单|请求|工单|需求)/u;
  const asksToSubmit=/^(?:(?:现在|接下来|先|之后)\s*)?(?:我(?:想|要|想要|打算|准备|希望)|(?:能不能|可以|请|麻烦)?(?:你|帮我|替我))\s*(?:提交|递交|送交|发起|提报|预订|预约|占档|锁档)/u;
  if(submitVerb.test(value)||asksToSubmit.test(value)||
    /(?:帮我|请你|现在|替我|直接|就|先|然后)\s*(?:提交|预订|预约|占档|锁档|申请|安排|排上|排到)|(?:按|用|照|选|定)[^。！？?]{0,30}(?:提交|申请|预订|预约|占档|排上)|(?:提交申请|提交这个|就提交|给我排上|帮我排进去|就定这个|就排这个)/u.test(value))return 'submit';
  if(/^(?:(?:就|那|我)\s*)*(?:用|选|选中|要|考虑)(?:你(?:刚才|推荐|建议)的?|刚才|上一条|原来)?(?:的)?(?:第[一二三四五六七八九十\d]+个|第一项|第二项|第三项|这个|那个|一条|那段|这个时段|你建议的那个)/u.test(value)||/^第[一二三四五六七八九十\d]+(?:个|项|条)[。！!]?$/u.test(value))return 'select';
  if(/(?:查|看|核对)(?:一下|一下子)?(?:原)?回执|(?:申请|审批|工单)(?:现在)?(?:到哪了|结果呢|通过了吗|有回执吗)/u.test(value))return 'receipt';
  if(recheckRequest.test(value))return 'recheck';
  return null;
}
function requestedBoundary(text){
  const value=normalizeQuestion(text).trim();
  const start=/^(?:(?:那|就|还是|请)\s*)*(?:保留|保持|按|用|从)?\s*(?:原来(?:的)?|原)?(?:开拍|开始|起点|起始)(?:时间)?(?:不变)?[吧呀。！!]?$/u.test(value);
  const end=/^(?:(?:那|就|还是|请)\s*)*(?:保留|保持|按|用|到)?\s*(?:原来(?:的)?|原)?(?:结束|终点|收工)(?:时间)?(?:不变)?[吧呀。！!]?$/u.test(value);
  return start===end?null:start?'start':'end';
}
function readStudioQuestion(text,today,defaults) {
  const subject=studioSubjectTurn(text);
  text=subject.text;
  if(subject.newSubject)defaults={};
  const {date,remainder}=questionDate(text,today);
  const duration=questionDuration(remainder), exactTime=Boolean(remainder.match(clock)), band=statedBand(text);
  // A complete new day + duration request is not constrained by a previous daypart.
  const fresh=typeof date==='string'&&Number.isFinite(duration);
  return {fresh,band,explicitDate:date,explicitDuration:duration,query:{date:date===undefined?defaults.date:date,band:band||(fresh?'any':defaults.band)||'any',
    duration:duration===undefined?defaults.duration:duration,...(exactTime&&{exactTime:true})}};
}
export function parseStudioQuestion(text,today,defaults={}) {
  return readStudioQuestion(text,today,defaults).query;
}
export function acceptsStudioSplit(text){
  const value=normalizeQuestion(text);
  if(/不能|不可以|不许|不允许|不想|不要|不接受|别|只(?:能|要)|必须|是否|能否|允不允许|可不可以|行不行|[吗么？?]/u.test(value))return false;
  return /(?:允许|接受|可以|同意)\s*(?:跨(?:天|日|日期)|分(?:开|成)?\s*(?:两|2|几|多)天(?:拍)?)/u.test(value);
}
function studioLookupScope(text,parsed,previous,restrictions,spokenSplit){
  const value=normalizeQuestion(text);
  const dateQuestion=parsed.explicitDate;
  const splitDayPin=studioSplitDatePin({text:value,explicitDate:dateQuestion,previousPin:previous.splitDayPin,spokenSplit});
  const split=restrictions.split==='allow'&&!splitDayPin;
  const followup=/^(?:那|改成|换成|再查|还是|同样)/u.test(value);
  const naturalNew=/想(?:要)?拍|(?:想|需要|要)拍|帮我查|查空档|这款|什么时候|哪天|往后|接下来|不(?:限|指定)日期/u.test(value);
  const open=!splitDayPin&&dateQuestion===undefined&&((!previous.date)||previous.range||naturalNew&&!followup);
  return {range:open||split,splitDayPin};
}
const bandLabel={any:'工作时段',morning:'上午',afternoon:'下午',evening:'晚上'};
const queryScope=({date,duration,band})=>(date||'近期可预约日期')+' · '+duration+' 分钟 · 北京时间 · '+bandLabel[band];
export function bindStudioPanel({getDate=()=>isoDay.format(new Date()),getToday=()=>isoDay.format(new Date())}={}) {
  const panel=document.getElementById('studio-panel'), form=panel.querySelector('form');
  const input=form.elements.question, submit=form.querySelector('button');
  input.addEventListener('keydown',event=>{
    // Enter used to query from the single-line field. Keep it, without interrupting IME composition.
    if(event.key!=='Enter'||event.shiftKey||event.altKey||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(!event.repeat&&!submit.disabled)form.requestSubmit();
  });
  const log=panel.querySelector('.studio-thread'), status=panel.querySelector('.studio-status');
  const options=panel.querySelector('.studio-options'), jump=document.getElementById('studio-jump');
  const feed=panel.querySelector('.studio-feed');
  for(const example of panel.querySelectorAll('.studio-example')){
    example.addEventListener('click',()=>{
      input.value=example.dataset.example;
      input.focus({preventScroll:true});
    });
  }
  jump?.addEventListener('click',()=>{
    panel.scrollIntoView?.({block:'nearest'});
    if(!panel.querySelector('.studio-discovery').hidden)input.focus();
    else panel.querySelector('h2').focus();
  });
  let context={},lastBoardDate,lastLookup=null,blocked=false,epoch=0,controller,awaitingBroadBand=false,pendingExact=null,pendingDuration=null,pendingScope=null;
  let restrictions=emptyStudioRestrictions();
  const wipeEstimate=()=>{
    restrictions=emptyStudioRestrictions();
    epoch++;controller?.abort();context={};lastBoardDate=undefined;lastLookup=null;blocked=false;awaitingBroadBand=false;pendingExact=null;pendingDuration=null;pendingScope=null;
    log.replaceChildren();
    options.replaceChildren();status.textContent='';input.value='';submit.disabled=false;
  };
  const handoff=bindHandoff(panel,wipeEstimate);
  const append=(text,who)=>{
    const p=node('p',text);if(who==='user')p.className='studio-user';
    log.append(p);while(log.children.length>10)log.firstChild.remove();
    if(feed)feed.scrollTop=feed.scrollHeight;
  };
  const clear=wipeEstimate;
  function revealResults(){
    if(feed)feed.scrollTop+=Math.max(0,options.getBoundingClientRect().bottom-feed.getBoundingClientRect().bottom+6);
  }
  function resultButton(label){
    const button=node('button',label);button.type='button';button.className='secondary-button';return button;
  }
  function showAlternatives(searched){
    const card=node('section');card.className='studio-slot studio-slot-empty';
    const title=node('strong','这段时间放不下');title.tabIndex=-1;
    card.append(title,node('p',queryScope(searched)),node('p','拍摄和拍后缓冲都要留出时间。'));
    const actions=node('div');actions.className='studio-retry-actions';
    const date=resultButton('换一天'), shorter=resultButton('缩短时长');
    const editor=node('form');editor.className='studio-retry';editor.hidden=true;
    const label=node('label'),caption=node('span'),field=node('input'),retry=node('button','重新查询');
    field.required=true;label.append(caption,field);retry.type='submit';editor.append(label,retry);
    const today=getToday(),end=days(today,31);
    let changeDay=true;
    function edit(day){
      changeDay=day;
      caption.textContent=day?'改查哪天（北京时间）':'拍摄时长（分钟）';
      field.type=day?'date':'number';
      field.min=day?today:'5';field.max=day?end:String(searched.duration-1);
      field.value=day?(searched.date<end?days(searched.date,1):days(searched.date,-1)):String(Math.max(5,searched.duration-15));
      editor.hidden=false;field.focus();
    }
    date.addEventListener('click',()=>edit(true));
    shorter.addEventListener('click',()=>edit(false));
    editor.addEventListener('submit',event=>{
      event.preventDefault();
      if(!editor.reportValidity()||submit.disabled)return;
      const next={date:changeDay?field.value:searched.date,band:searched.band,
        duration:changeDay?searched.duration:Number(field.value),splitDayPin:true};
      lastBoardDate=getDate();
      context=next;awaitingBroadBand=false;
      options.replaceChildren();
      append((changeDay?'改查 ':'改拍 ')+queryScope(next),'user');
      input.focus({preventScroll:true});
      void lookup(next);
    });
    actions.append(date);
    if(searched.duration>5)actions.append(shorter);
    card.append(actions,editor);options.append(card);revealResults(title,card);
  }
  function renderSlots(result,searched){
    const sectionTitle=node('div');sectionTitle.className='studio-result-title';sectionTitle.tabIndex=-1;
    sectionTitle.append(node('h3','可申请时段'),node('p',queryScope(searched)));
    options.append(sectionTitle);
    for(const item of result.options){
      const from=new Date(item.start),to=new Date(item.end);
      const range=bj.format(from)+'–'+(isoDay.format(from)===isoDay.format(to)?hour.format(to):bj.format(to));
      const card=node('article');card.className='studio-slot';
      const title=node('strong',range);title.className='studio-slot-time';
      const slotBuffer=item.bufferMinutes??result.bufferMinutes;
      const note=node('p',slotBuffer?'已留 '+slotBuffer+' 分钟拍后缓冲 · 尚未占位':'正好拍到工作时段结束 · 尚未占位');note.className='studio-slot-note';
      const apply=resultButton('用这个时段申请');apply.classList.add('studio-slot-apply');
      if(options.childElementCount===1){apply.classList.remove('secondary-button');apply.classList.add('primary');}
      apply.setAttribute('aria-label','用这个时段申请：'+range+'（北京时间）');
      apply.addEventListener('click',()=>handoff.apply(item,searched.duration));
      card.append(title,note,apply);options.append(card);
    }
    revealResults(sectionTitle,options.querySelector('.studio-slot'));
  }
  form.addEventListener('submit',async ev=>{
    ev.preventDefault();
    const text=input.value.trim();if(!text||submit.disabled)return;
    const subject=studioSubjectTurn(text);
    const value=subject.text;
    const newSubject=subject.newSubject;
    const inspected=inspectStudioScope(value,{inheritedSplit:!newSubject&&restrictions.split==='allow'});
    const turnRestrictions=studioRestrictionsForTurn(newSubject?null:restrictions,value,inspected);
    const lookupText=turnRestrictions.lookupText;
    const action=studioNonLookupIntent(lookupText);
    input.value='';if(action!=='select')options.replaceChildren();
    append(text,'user');status.textContent='';
    const selectedDate=getDate(), today=getToday();
    const sameBoard=lastBoardDate===selectedDate&&!newSubject;
    if(newSubject){context={};pendingScope=null;pendingDuration=null;restrictions=emptyStudioRestrictions();}
    if(!sameBoard){
      awaitingBroadBand=false;pendingExact=null;lastLookup=null;blocked=false;
    }
    lastBoardDate=selectedDate;
    const say=(message,{wait=false}={})=>{
      blocked=wait;append(message);input.focus();
    };
    const previousCommand=studioNonLookupIntent(subject.previousText);
    const mixedAction=previousCommand==='approve'||previousCommand==='submit'||
      previousCommand==='cancel'&&/(?:撤回|取消)[^。！？?]{0,22}(?:申请|提交|预约|工单)/u.test(subject.previousText);
    if(subject.ambiguous||mixedAction){
      context={};lastLookup=null;pendingExact=null;pendingDuration=null;awaitingBroadBand=false;
      pendingScope={kinds:['context_rejected'],message:'这句涉及不止一个工单或操作。请先说要查的那张单和它的时段；没有提交、取消或占档。',fields:{}};
      say(pendingScope.message,{wait:true});return;
    }
    if(action==='cancel'||pausesStudioSubject(value)){
      restrictions=emptyStudioRestrictions();
      context={};lastLookup=null;pendingExact=null;pendingDuration=null;awaitingBroadBand=false;
      pendingScope={kinds:['context_rejected'],message:'旧请求已经停下。请说明新工单和要查的时段，我不会沿用旧工单。',fields:{}};
      say('已停止这轮查档，不会沿用旧工单条件。这里没有撤回任何已提交的申请；如果已经提交，请查原回执。',{wait:true});return;
    }
    if(action==='recheck'){
      if(pendingScope){say(pendingScope.message,{wait:true});return;}
      if(blocked||pendingExact||pendingDuration){say('先答清上一个条件，再按原条件重查。',{wait:true});return;}
      if(!lastLookup){say('还没有可重查的时段；告诉我日期和想查的时间。',{wait:true});return;}
      await lookup({...lastLookup});return;
    }
    if(action){
      pendingExact=null;pendingDuration=null;awaitingBroadBand=false;
      const sideEffect=action==='submit'||action==='approve';
      if(sideEffect){
        context={};lastLookup=null;
        pendingScope={kinds:['context_rejected'],message:'上一条不是查档请求。要查档，请给新的日期和时段；不会沿用旧条件。',fields:{}};
      }
      const messages={
        approve:'查档不能代批或确认排期；加班或调整须由 Jenn 在审核流程确认。本次没有提交或占档。',
        submit:'这里的对话只读。我没有替你提交申请，也没有占档。若要申请，请在协调申请表核对工单和时段后提交。',
        select:'选择候选不会提交。请点刚才对应的时段卡片核对，或把它的日期和起止时间发给我。',
        receipt:'请在协调申请的回执入口查原来的申请；这里不会帮你重新提交或更改排期。'
      };
      say(messages[action],{wait:true});return;
    }
    if(/今[天日]拍什么|现在拍到哪|几点开拍/.test(text)&&!/插单|空档|能不能|放得下/.test(text)){
      say('排期和进度直接看旁边日历。想看一组拍摄能不能插进去，可以告诉我日期和需要多久。',{wait:true});return;
    }
    if(/改期|提前|推迟|延后/.test(text)){
      say('要核对改期影响，先在日历里点开那一场，再用「看改期影响」。不会修改排期。',{wait:true});return;
    }

    const guard={...inspected,denySplit:inspected.denySplit||turnRestrictions.spoken.split==='deny'||noSplitRequest.test(value)};
    if(turnRestrictions.conflict==='overtime'){
      // The disputed request cannot later revive an accepted older time.
      context={};lastLookup=null;pendingExact=null;pendingDuration=null;awaitingBroadBand=false;
      pendingScope={kinds:[...new Set([...(pendingScope?.kinds||[]),...(guard.kinds||[]),'overtime_policy_conflict'])],
        fields:{...pendingScope?.fields},
        message:'你同时限制和允许加班。请先确认这单是否考虑加班；没有查询或批准。'};
      say(pendingScope.message,{wait:true});return;
    }
    if(pendingScope?.kinds.includes('overtime_policy_conflict')){
      if(!turnRestrictions.spoken.overtime){say(pendingScope.message,{wait:true});return;}
      const remaining=pendingScope.kinds.filter(kind=>kind!=='overtime_policy_conflict');
      const preference=turnRestrictions.spoken.overtime==='deny'?'这单不考虑加班':'这单可考虑加班，但不代表已批准';
      pendingScope={...pendingScope,kinds:remaining.length?remaining:['context_rejected'],
        message:'已记下：'+preference+'。请给出明确的日期、起止时间及其他限制。'};
    }
    restrictions=turnRestrictions.restrictions;
    const excluded=rejectedTime.test(value);
    const defaults=newSubject||pendingScope?{}:pendingDuration?{...context,date:pendingDuration.date,duration:pendingDuration.duration}:
      sameBoard?{date:selectedDate,...context}:{date:selectedDate,duration:context.duration};
    const parsed=readStudioQuestion(lookupText,today,defaults);
    const relaxClock=releasedClock.test(lookupText);
    let exact=readStudioExactClock(lookupText,today,{explain:true});
    const holdScope=(kinds,message,fields={})=>{
      // Keep blocked fields as user-originated explanation context, never as
      // runnable parameters until the user resolves every pending constraint.
      pendingScope={
        kinds:[...new Set([...(pendingScope?.kinds||[]),...kinds])],message,
        fields:{...pendingScope?.fields,...fields}
      };
      context={};lastLookup=null;pendingExact=null;pendingDuration=null;awaitingBroadBand=false;
      say(message,{wait:true});
    };
    const statedFields=()=>{
      const clockTokens=value.match(clock)||[];
      const statedDate=exact?.date??parsed.explicitDate;
      return {...(statedDate!==undefined&&{date:statedDate}),
        ...(Number.isInteger(parsed.explicitDuration)&&{duration:parsed.explicitDuration}),
        ...(clockTokens.length&&{clockTokens})};
    };
    if(guard.blocked||excluded){
      holdScope([...(guard.kinds||[]),...(excluded?['rejected_time']:[])],
        guard.message||'收到，你排除了这个时段。我不会按它查；请明确改查哪个时段。',statedFields());
      return;
    }
    if(exact?.durationConflict){
      const conflict=exact.durationConflict;
      const {interval,requested}=conflict;
      holdScope(['duration_conflict'],
        '所说的起止时段是 '+interval+' 分钟，与 '+requested+' 分钟不同。你想查整段，还是另给一个 '+requested+' 分钟的起止时间？',
        {...statedFields(),conflictedInterval:conflict});
      return;
    }
    if(exact===undefined&&pendingScope?.kinds.includes('duration_conflict')&&chooseWholeInterval.test(value)){
      const saved=pendingScope.fields.conflictedInterval;
      if(saved&&typeof saved.date==='string')exact={date:saved.date,start:saved.start,duration:saved.interval};
    }
    if(pendingScope){
      const exactComplete=exact&&typeof exact.date==='string'&&exact.start>=0&&exact.duration>=5&&
        exact.duration<=480&&exact.start+exact.duration<=1440;
      const datedDuration=typeof parsed.explicitDate==='string'&&Number.isInteger(parsed.explicitDuration)&&
        parsed.explicitDuration>=5&&parsed.explicitDuration<=480&&!parsed.query.exactTime;
      if(!studioScopeCanResume(pendingScope.kinds,{text:value,exactComplete,datedDuration,guard})){
        if(Number.isInteger(parsed.explicitDuration))pendingScope.fields.duration=parsed.explicitDuration;
        say(pendingScope.message,{wait:true});return;
      }
      pendingScope=null;
    }
    if(turnRestrictions.onlyRestrictions){
      const {overtime,split}=turnRestrictions.spoken;
      if(split==='allow'&&lastLookup&&!lastLookup.startsAt&&!pendingExact&&!pendingDuration&&!blocked){
        if(lastLookup.firstDayWindow){
          // An existing first-day condition is not a band to apply to every day.
          await lookup({...lastLookup,range:true,splitDayPin:false});return;
        }
        if(lastLookup.range){await lookup(lastLookup);return;}
      }
      const limits=[overtime==='deny'?'这单不考虑加班':overtime==='allow'?'这单可考虑加班，但不代表已批准':null,
        split==='deny'?'这单不跨天':split==='allow'?'这单允许考虑跨天':null].filter(Boolean);
      say('已记下：'+limits.join('；')+'。没有提交或占档。');return;
    }
    if(exact&&(value.match(clock)||[]).length===1)exact={...exact,fixedBoundary:'start'};
    const priorExact=sameBoard&&context.startsAt&&context;
    const boundary=requestedBoundary(value);

    if(pendingDuration&&exact===undefined&&!relaxClock){
      const pending=pendingDuration;
      const invalidDate=parsed.explicitDate===null;
      const change=parsed.explicitDuration;
      const invalidDuration=change!==undefined&&(!Number.isInteger(change)||change<5||change>480);
      if(invalidDate||invalidDuration){
        say('这次的日期或时长不明确；原来的 '+pending.duration+' 分钟修改还在，未查档。请说清新的日期或时长。',{wait:true});return;
      }
      const held={...pending,date:parsed.explicitDate??pending.date,duration:change??pending.duration};
      if(!boundary){
        pendingDuration=held;pendingExact=null;
        say(held.date+' 仍按修改后的 '+held.duration+' 分钟。请选择「保留开始时间」还是「保留结束时间」。',{wait:true});return;
      }
      exact={date:held.date,start:boundary==='start'?held.start:held.end-held.duration,duration:held.duration,
        fixedBoundary:boundary};
    }else if(exact===undefined&&pendingExact&&yesOnly.test(value)){
      exact=pendingExact;
    }else if(exact&&exact.date===undefined&&priorExact&&followupLead.test(value)){
      exact={...exact,date:priorExact.date};
    }else if(exact===undefined&&priorExact&&Number.isInteger(parsed.explicitDuration)&&!relaxClock&&!parsed.band){
      const startDate=new Date(priorExact.startsAt);
      const [h,m]=hour.format(startDate).split(':').map(Number);
      const start=h*60+m, originalEnd=start+priorExact.duration;
      if(parsed.explicitDate===null||parsed.explicitDuration<5||parsed.explicitDuration>480){
        pendingDuration=null;pendingExact=null;
        say('请先说清日期和时长（5 到 480 分钟）；还没有查其他时段。',{wait:true});return;
      }
      const nextDuration={date:parsed.explicitDate??priorExact.date,start,end:originalEnd,duration:parsed.explicitDuration};
      if(priorExact.fixedBoundary){
        exact={...nextDuration, fixedBoundary:priorExact.fixedBoundary,
          start:priorExact.fixedBoundary==='start'?start:originalEnd-nextDuration.duration};
      }else{
        pendingDuration=nextDuration;pendingExact=null;
        say('要改成 '+parsed.explicitDuration+' 分钟：保留开始时间，还是保留结束时间？',{wait:true});return;
      }
    }else if(exact===undefined&&priorExact&&!relaxClock){
      const followup=studioExactFollowup(lookupText,today,context,awaitingBroadBand);
      if(followup?.confirm){
        pendingExact=followup.candidate&&{...followup.candidate,fixedBoundary:priorExact.fixedBoundary};
        pendingDuration=null;awaitingBroadBand=true;
        if(pendingExact){
          const start=new Date(context.startsAt),end=new Date(+start+context.duration*60000);
          say(pendingExact.date+' 也按 '+hour.format(start)+' 到 '+hour.format(end)+' 查吗？可以回复「是」，或者告诉我新的起止时间。',{wait:true});
        }else say('没确定你要查哪一天。请先说清楚日期；我不会换到别的时间去查。',{wait:true});
        return;
      }
      if(followup)exact={...followup.candidate,fixedBoundary:priorExact.fixedBoundary};
    }
    pendingExact=null;pendingDuration=null;
    if(exact!==undefined){
      if(exact&&typeof exact.date==='string'&&exact.duration>=5&&exact.duration<=480&&exact.start>=0&&exact.start+exact.duration<=1440){
        const hm=String(Math.floor(exact.start/60)).padStart(2,'0')+':'+String(exact.start%60).padStart(2,'0');
        context={date:exact.date,band:'any',duration:exact.duration,startsAt:new Date(exact.date+'T'+hm+':00+08:00').toISOString(),
          fixedBoundary:exact.fixedBoundary,splitDayPin:true};
        awaitingBroadBand=false;
        await lookup(context);
        return;
      }
      holdScope(['clock_unresolved'],
        '请把日期、起止时间再说清楚，比如「明天下午两点到四点」；也可以说「明天下午三点半开始，拍45分钟」。',statedFields());
      return;
    }
    if(yesOnly.test(value)){
      say('没有待确认的查档条件。你可以告诉我日期、时段或拍摄时长。',{wait:true});return;
    }
    const hasLookupIntent=parsed.explicitDate!==undefined||parsed.explicitDuration!==undefined||parsed.band||relaxClock||
      newSubject||/(?:查空档|有空档|有空|哪天|什么时候|能(?:不能)?拍|想拍|空闲|找档|找时间)/u.test(value)||turnRestrictions.spoken.split==='allow';
    if(!hasLookupIntent){
      say('我还没确定要查什么。请告诉我日期和时长，或一个具体起止时段。',{wait:true});return;
    }
    if(guard.denySplit&&priorExact&&!relaxClock&&parsed.explicitDuration===undefined&&!parsed.band){
      say('会按不跨天处理。请确认新日期和起止时间，我不会把原时段改成任意查档。',{wait:true});return;
    }
    const scope=studioLookupScope(lookupText,parsed,context,restrictions,turnRestrictions.spoken.split);
    const explicitDate=parsed.explicitDate;
    const releasesStartDate=/(?:不(?:再)?限(?:定)?(?:起始|开始|起点)?日期|不(?:再)?指定(?:起始|开始|起点)?日期|不限哪天|随便哪天|改查近期|从今天(?:起|开始))/u.test(value);
    // Date scope and the first-day-only window are not split permissions.
    // A changed duration or split preference cannot remove those constraints.
    const firstDayWindow=guard.firstDayWindow||Boolean(context.firstDayWindow&&
      !guard.startsWithDateOnly&&!guard.firstDayRelease&&!guard.singleDayLimit);
    const rangeStartDate=guard.singleDayLimit?undefined:
      typeof explicitDate==='string'&&(guard.startsWithDateOnly||guard.firstDayWindow||
        scope.range&&restrictions.split==='allow'||context.rangeStartDate)?explicitDate:
      releasesStartDate?undefined:context.rangeStartDate;
    const reuseSplitDate=explicitDate===undefined&&Boolean(rangeStartDate||
      restrictions.split==='allow'&&context.date&&!releasesStartDate);
    const next={...parsed.query,...scope,rangeStartDate,firstDayWindow};
    const heldContinuousRange=context.range&&context.rangeStartDate&&restrictions.split!=='allow'&&!releasesStartDate;
    if(rangeStartDate&&!guard.singleDayLimit&&(guard.startsWithDateOnly||heldContinuousRange)){
      // Neither a start date nor an edit to a blocked anchored range has
      // changed the lookup into a one-day search.
      next.range=true;
      next.splitDayPin=false;
    }
    if(next.range&&rangeStartDate)next.date=rangeStartDate;
    if(next.range&&explicitDate===undefined&&!reuseSplitDate){
      delete next.date;
      next.band=parsed.band||((followupLead.test(value)||newSubject)?parsed.query.band:'any');
    }
    if(next.date===null){
      holdScope(['date_unresolved'],'没确定你要查哪一天。请明确改查的日期，比如「只查'+selectedDate+'」。',statedFields());
      return;
    }
    if(next.exactTime||awaitingBroadBand&&!parsed.fresh&&!parsed.band&&!relaxClock){
      awaitingBroadBand=true;
      say('目前不能核对指定钟点。可以查上午、下午、晚上，或不限定时段。你想查哪个时段、需要拍多久？',{wait:true});return;
    }
    awaitingBroadBand=false;
    if(next.duration===null||Number.isNaN(next.duration)){
      context={...next,duration:undefined};say('没确定需要多久。请告诉我一个时长，比如「90 分钟」。',{wait:true});return;
    }
    if(next.duration===undefined){context=next;say('大概需要拍多久？比如「45 分钟」。',{wait:true});return;}
    if(next.duration<5||next.duration>480){
      context={...next,duration:undefined};say('可以查 5 到 480 分钟的拍摄。请再告诉我需要多久。',{wait:true});return;
    }
    context=next;
    await lookup(context);
  });
  function renderSplit(result,searched){
    const card=node('section');card.className='studio-slot';
    const title=node('strong','建议分 '+result.segments.length+' 天拍');title.tabIndex=-1;
    card.append(title,node('p',queryScope(searched)));
    for(const part of result.segments){
      card.append(node('p',bj.format(new Date(part.start))+'–'+hour.format(new Date(part.end))+
        '：拍 '+part.shootingMinutes+' 分钟'+(part.bufferMinutes?'，另留 '+part.bufferMinutes+' 分钟拍后缓冲':'，正好拍到工作时段结束')));
    }
    card.append(node('p','合计拍摄 '+result.shootingMinutes+' 分钟。仅供参考，尚未申请或占档。'));
    options.append(card);revealResults(title,card);
  }
  function renderRangeEmpty(searched,result){
    const card=node('section');card.className='studio-slot studio-slot-empty';
    const title=node('strong',searched.allowSplit?'查找范围内没有合适的跨天组合':'查找范围内没有足够长的连续空档');title.tabIndex=-1;
    card.append(title,node('p',queryScope(searched)),node('p','查找范围：'+result.searchedFrom+' 至 '+result.searchedThrough+'。尚未占档。'));
    if(!searched.allowSplit&&!searched.denySplit){
      const split=resultButton('可以跨天，找个方案');
      split.addEventListener('click',()=>{
        if(submit.disabled)return;
        restrictions={...restrictions,split:'allow'};
        const next={...searched,range:true};
        context=next;options.replaceChildren();append('可以跨天','user');
        input.focus({preventScroll:true});void lookup(next);
      });
      card.append(split);
    }
    options.append(card);revealResults(title,card);
  }
  function renderOvertime(r,noOvertime){
    const card=node('section');card.className='studio-slot studio-slot-empty';
    const title=node('strong',r.kind==='owner_approval_required'&&!noOvertime?'这个时段需要加班':'原时段暂不能安排');
    title.tabIndex=-1;
    card.append(title,node('p',r.date+' · '+hour.format(new Date(r.start))+'–'+hour.format(new Date(r.end))+' · 北京时间'),
      node('p','正常工作到 '+hour.format(new Date(r.normalEnd))+'，按原时段需加班 '+Math.ceil(r.overtimeMinutes)+' 分钟。'));
    const reasons={
      conflict:r.startBlockedUntil?'开拍时间撞上已排场次或缓冲，占用到 '+hour.format(new Date(r.startBlockedUntil))+'。':
        '原时段与已排场次或缓冲冲突。',
      start_passed:'指定开拍时间已经过去。请给一个新的起止时间。',
      crosses_work_blocks:'原时段还跨过午休或其他休息时段，需单独协调。',
      crosses_midnight:'原时段跨了午夜，不能当成同一天的加班。',
      unknown:'占用情况暂时核不实，不能判断原时段是否能安排。'
    };
    if(noOvertime)card.append(node('p','你已明确不加班，因此不会提议申请加班。'));
    if(r.kind==='owner_approval_required'&&!noOvertime){
      const view=resultButton('看加班申请条件');
      const explanation=node('p','可以申请单笔加班，须 Jenn 确认。此预览不会提交申请或占档。');
      explanation.hidden=true;
      view.addEventListener('click',()=>{explanation.hidden=false;view.remove();});
      card.append(node('p','原时段没有查到冲突。加班须 Jenn 确认，尚未提交或占档。'),view,explanation);
    }else{
      if(reasons[r.kind])card.append(node('p',reasons[r.kind]+(r.kind==='conflict'&&!noOvertime?'仅批准加班也不能解决冲突。':'')));
      card.append(node('p','没有改时间、挪单或占档。'));
    }
    options.append(card);revealResults(title,card);
  }
  async function lookup(requested){
    const searched=projectStudioRestrictions(requested,restrictions);
    lastLookup={...searched};blocked=false;
    // The API cannot encode a first-day-only band, or a pinned start date
    // for a continuous multi-date search. Do not narrow or expand either.
    if(searched.range&&searched.firstDayWindow){
      const message='这次查档仍限定了首日的具体时段。当前不能只给范围内首日加时段限制；请明确只查那天，或改成只指定起始日期、不限首日时段。没有查档。';
      pendingScope={kinds:['first_day_window'],message,fields:{date:searched.date,duration:searched.duration}};
      append(message);input.focus();return;
    }
    if(searched.range&&searched.rangeStartDate&&!searched.allowSplit){
      append('这次仍从 '+searched.rangeStartDate+' 起，而且不跨天。当前不能从指定日期起搜索连续空档；请明确只查哪一天，或是否放开起始日期。没有查档。');
      input.focus();return;
    }
    controller?.abort();controller=new AbortController();const gen=++epoch;
    submit.disabled=true;status.textContent='正在核对时间和拍后缓冲…';
    try {
      const query=new URLSearchParams({band:searched.band,duration:searched.duration});
      if(searched.range){
        query.set('split',searched.allowSplit?'1':'0');
        if(searched.allowSplit&&(searched.rangeStartDate||searched.date))query.set('from',searched.rangeStartDate||searched.date);
      }else{
        query.set('date',searched.date);
        if(searched.startsAt)query.set('startsAt',searched.startsAt);
      }
      const response=await fetch('/api/v3/studio-coordination/availability'+(searched.range?'-range':'')+'?'+query,{credentials:'omit',cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9000)])});
      const result=await response.json();
      if(gen!==epoch)return;
      if(!response.ok){append(result.code==='STUDIO_DATE_RANGE'?'可以查今天起 31 天内的时间，换一天试试？':'暂时核不实可用时段，我不会猜。可以稍后再试。');return;}
      if(searched.range){
        if(result.kind==='split'){renderSplit(result,searched);return;}
        if(result.kind==='unavailable'){renderRangeEmpty(searched,result);return;}
        if(result.kind!=='continuous'||!result.options?.length)throw new Error('AVAILABILITY_RANGE_INVALID');
        renderSlots(result,{...searched,date:result.date});return;
      }
      if(searched.startsAt&&result.overtime){
        renderOvertime(result.overtime,searched.noOvertime);
        return;
      }
      if(searched.startsAt){
        const slot=result.requestedSlot;
        if(!slot||!['feasible','infeasible'].includes(slot.feasibility))throw new Error('EXACT_RESULT_INVALID');
        const feasible=slot.feasibility==='feasible';
        const card=node('section');card.className='studio-slot'+(feasible?'':' studio-slot-empty');
        const title=node('strong',feasible?'这个时段可以拍':'这个时段放不下');title.tabIndex=-1;
        const time=hour.format(new Date(slot.start))+'–'+hour.format(new Date(slot.end));
        card.append(title,node('p',searched.date+' · '+time+' · '+searched.duration+' 分钟 · 北京时间'),
          node('p',feasible?(slot.bufferMinutes?'另留 '+slot.bufferMinutes+' 分钟拍后缓冲，至 '+hour.format(new Date(slot.reservedUntil))+'。尚未占档。':'正好拍到工作时段结束，不再额外预留。尚未占档。'):
            '原时段和 '+slot.bufferMinutes+' 分钟拍后缓冲不能一起放下。没有改查其他时段，也没有占档。'));
        options.append(card);revealResults(title,card);return;
      }
      if(!result.options.length){showAlternatives(searched);return;}
      renderSlots(result,searched);
    }catch{if(gen===epoch)append('刚才没有查到结果，请再试。没有提交或改排期。');}
    finally{if(gen===epoch){submit.disabled=false;if(!status.textContent.startsWith('已选'))status.textContent='';}}
  }
  return {enable(on,submission){
    if(!on&&!panel.hidden)clear();panel.hidden=!on;if(jump)jump.hidden=!on;
    const canSubmit=on&&submission===true;
    panel.toggleAttribute('data-studio-submission',canSubmit);handoff.enable(canSubmit);
  },clear};
}

export function addStudioImpact(target,sessionId,request) {
  const region=node('section');region.className='studio-impact';
  const button=node('button','看提前 30 分钟的影响');button.type='button';button.className='secondary-button';
  const info=node('p');info.setAttribute('role','status');
  button.addEventListener('click',async()=>{
    button.disabled=true;info.textContent='正在核对改期影响…';
    try{
      const response=await request('/api/v3/studio-coordination/impact',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scheduleItemId:sessionId,minutes:-30})});
      const data=await response.json();
      if([401,403].includes(response.status)){info.textContent='这场改期要先核验身份。登录后再试，不会修改排期。';return;}
      if(!data.ok){info.textContent=data.code==='SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN'?'与现有场次或拍后缓冲冲突，不能直接提前。未改排期。':'这次提前未通过排程校验。未改排期。';return;}
      info.textContent='可从 '+bj.format(new Date(data.before))+' 提前到 '+bj.format(new Date(data.after))+'，不挪其他场次。未改排期。';
    }catch(error){info.textContent=error?.status===401?'登录已失效。重新登录后可以继续核对；没有修改排期。':'暂时无法核验；没有修改排期。';}finally{button.disabled=false;}
  });
  region.append(button,info);target.append(region);
}

const stateCopy={
  loading:['正在查原回执','只查询，不会重复提交。'],
  sending:['正在提交申请','这一步不修改排期。'],
  received:['申请已提交','等工作室确认排期，你不用再操作。'],
  reviewing:['申请已提交','工作室正在协调排期，你不用再操作。'],
  analyzed:['等待工作室确认','申请已提交，排期未变更。你不用再操作。'],
  needs_review:['工作室需要核对','这笔申请尚未确认排期，请勿重复提交。'],
  intake_recorded:['JSO 已收到申请','暂时查不到后续处理进度。请勿重复提交；排期以看板为准。'],
  delivery_unknown:['回执待核对','暂不能确认这笔申请是否已收到。请查原回执，不要重复提交。'],
  decision_unknown:['排期回执待核对','暂不能确认排期是否已变更。请查原回执，不要重复提交。'],
  needs_repreview:['工作室需重新核对','这版方案没有采用。等工作室重新确认，你不用再操作。'],
  auth_required:['请核验身份后查看','当前无法核对这笔申请的归属。不会重新提交。'],
};
const uncertain=new Set(['loading','sending','intake_recorded','delivery_unknown','decision_unknown','auth_required']);
const pollable=new Set(['received','reviewing','analyzed','intake_recorded','delivery_unknown','decision_unknown','needs_repreview']);
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const kindLabel=kind=>kind==='move'?'改期':'插单';
const fmtDate=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))?bj.format(new Date(s))+'（北京时间）':'';

function bindHandoff(panel,wipeEstimate) {
  const wrap=panel.querySelector('.studio-handoff');
  if(!wrap)return {apply(){},enable(){}};
  const $=cls=>wrap.querySelector('.studio-'+cls);
  const discovery=panel.querySelector('.studio-discovery');
  const open=panel.querySelector('.studio-new'),other=$('other'),draft=$('draft'),confirm=$('confirm'),verify=$('verify'),summary=$('summary');
  const edit=$('edit'),cancel=$('cancel'),submit=$('send'),lookup=$('lookup'),draftStatus=$('draft-status');
  const review=$('review'),confirmTitle=$('confirm-title'),confirmStep=$('confirm-step');
  const orderHint=draft.querySelector('#studio-order-hint'),timeHint=draft.querySelector('#studio-time-hint');
  const card=$('receipt'),cardState=$('receipt-state'),cardContext=$('receipt-context'),cardNote=$('handoff-status');
  const history=$('history'),historyOpen=panel.querySelector('.studio-history-open'),historyStatus=$('history-status'),historyItems=$('history-items');
  const historyMore=$('history-more'),historyBack=$('history-back'),historyCancel=$('history-cancel');
  const base='/api/v3/studio-coordination/';
  const storageKey='jso.studio.lastConfirmed';
  let enabled=false,generation=0,pending,confirmedId,viewId,historyEpoch=0,historyNext,mode='discover',checking=false,posting=false,timer=null,remaining=0,lastState;
  try{const saved=sessionStorage.getItem(storageKey);if(validId(saved))confirmedId=saved;}catch{}

  function clearHistory(){
    historyEpoch++;historyNext=null;historyItems.replaceChildren();historyStatus.textContent='';historyMore.hidden=true;
  }
  function show(modeNext){
    if(mode==='history'&&modeNext!=='history')clearHistory();
    mode=modeNext;discovery.hidden=enabled&&mode!=='discover';
    open.hidden=!enabled||mode!=='discover';draft.hidden=mode!=='draft';confirm.hidden=!['confirm','reauth','history-auth'].includes(mode);
    card.hidden=mode!=='tracking';
    edit.hidden=mode!=='confirm';
    confirmTitle.textContent=mode==='confirm'?'提交前核对':'核验同事身份';
    confirmStep.hidden=mode!=='confirm';
    review.hidden=mode!=='confirm';
    if(mode!=='confirm')review.replaceChildren();
    history.hidden=mode!=='history';
    historyCancel.hidden=mode!=='history-auth';
    historyOpen.hidden=!enabled||mode!=='discover';
    if(mode!=='tracking')stopPolling();
    if(mode==='discover')draftStatus.textContent='';
  }
  function keep(id){
    confirmedId=viewId=id;
    try{if(id)sessionStorage.setItem(storageKey,id);else sessionStorage.removeItem(storageKey);}catch{}
  }
  function stopPolling(){if(timer!==null){clearTimeout(timer);timer=null;}}
  function schedule(){
    stopPolling();
    if(!enabled||mode!=='tracking'||!pollable.has(lastState)||remaining<=0)return;
    timer=setTimeout(()=>{if(document.hidden)return;remaining--;void lookupOriginal();},30000);
  }
  function cardUpdate(r){
    const {state}=r;
    let label,note;
    const confirmed=state==='applied'&&fmtDate(r.decision?.start)&&fmtDate(r.decision?.end);
    if(confirmed){
      label='排期已确认';
      const from=new Date(r.decision.start),to=new Date(r.decision.end);
      const end=isoDay.format(from)===isoDay.format(to)?hour.format(to):bj.format(to);
      note='工作室已确认：'+bj.format(from)+'–'+end+'（北京时间）。实时安排以工作室排期为准。';
    }else{[label,note]=stateCopy[state]||stateCopy.delivery_unknown;}
    const {request}=r;
    const meta=request&&fmtDate(request.startsAt)&&Number.isInteger(request.duration)
      ?kindLabel(request.kind)+' · '+request.duration+' 分钟'+(request.urgency==='urgent'?' · 紧急':'')+'\n期望 '+fmtDate(request.startsAt):'';
    // Do not announce identical polling results again or carry a previous identity's context.
    if(cardState.textContent!==label)cardState.textContent=label;
    if(cardNote.textContent!==note)cardNote.textContent=note;
    if(cardContext.textContent!==meta)cardContext.textContent=meta;
    cardContext.hidden=!meta;
    card.dataset.state=confirmed?'confirmed':uncertain.has(state)?'check':'pending';
    lastState=state;
    lookup.hidden=['loading','sending'].includes(state);
    lookup.textContent=state==='auth_required'?'核验身份查看':'查这笔申请的回执';
    other.hidden=uncertain.has(state)||!state;
    historyOpen.hidden=!enabled||mode!=='tracking'||other.hidden;
  }
  function track(r,fresh=false){
    if(fresh)remaining=6;
    show('tracking');cardUpdate(r);schedule();
  }
  async function call(path,body){
    const res=await fetch(base+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(11000),
      ...(body&&{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    const data=await res.json();
    if(!res.ok)throw Object.assign(Error(data.code),{status:res.status,code:data.code});
    return data;
  }
  async function lookupOriginal(){
    if(!viewId||checking||posting||!enabled||mode!=='tracking')return;
    checking=true;lookup.disabled=true;
    const id=viewId,gen=generation;
    const current=()=>gen===generation&&viewId===id&&mode==='tracking'&&enabled;
    try{
      const r=await call('matter?id='+encodeURIComponent(id)+'&view=card');
      if(current())cardUpdate(r);
    }catch(e){
      if(current())cardUpdate({state:e.status===401?'auth_required':'delivery_unknown'});
    }finally{
      checking=false;lookup.disabled=false;
      if(enabled&&mode==='tracking'&&lastState==='loading'&&(gen!==generation||id!==viewId))void lookupOriginal();
      else schedule();
    }
  }
  async function loadHistory(before=null){
    if(!before)clearHistory();
    const gen=++historyEpoch;
    show('history');draftStatus.textContent='';historyStatus.textContent='正在查找你的申请…';historyMore.hidden=true;
    try{
      const r=await call('matters'+(before?'?before='+encodeURIComponent(before):''));
      if(gen!==historyEpoch||!enabled||mode!=='history')return;
      for(const item of r.items){
        const line=node('li'),button=node('button');
        button.type='button';button.className='secondary-button studio-history-item';
        button.append(node('span',kindLabel(item.kind)+' · '+item.duration+' 分钟'+(item.urgency==='urgent'?' · 紧急':'')),
          node('small','期望 '+fmtDate(item.startsAt)+' · 尾号 '+item.id.slice(-8)));
        button.addEventListener('click',()=>{
          viewId=item.id;track({state:'loading'},true);cardState.tabIndex=-1;cardState.focus();void lookupOriginal();
        });
        line.append(button);historyItems.append(line);
      }
      historyNext=r.next;historyMore.hidden=!historyNext;
      historyStatus.textContent=historyItems.childElementCount?'选一笔查看原回执和已确认时间。':'你还没有提交过协调申请。';
    }catch(e){
      if(gen!==historyEpoch||!enabled||mode!=='history')return;
      if(e.status===401){
        verify.reset();show('history-auth');verify.hidden=false;submit.hidden=true;
        summary.textContent='核验同事身份后，只查看你自己的申请，不会重新提交。';
        verify.elements.code.focus();
      }else{
        historyStatus.textContent='暂时查不到。可返回看板，再打开「我的申请」。';
      }
    }
  }
  historyOpen.addEventListener('click',()=>{
    if(posting)return;
    void loadHistory();history.querySelector('h3').focus();
  });
  historyMore.addEventListener('click',()=>{if(historyNext)void loadHistory(historyNext);});
  function exitHistory(){
    verify.reset();draftStatus.textContent='';show('discover');historyOpen.focus();
  }
  historyBack.addEventListener('click',exitHistory);
  historyCancel.addEventListener('click',exitHistory);
  function showVerify(asLookup=false,notice){
    verify.hidden=false;submit.hidden=true;
    if(asLookup){show('reauth');summary.textContent='验证后只查原回执，不会提交新申请。';}
    draftStatus.textContent=notice||'输入同事验证码。核验后不用重填。';
    verify.elements.code.focus();
  }
  function syncDraftHint(){
    const move=draft.elements.kind.value==='move';
    orderHint.textContent=move?'改期需要填写自己的工单编号。':'新需求没有工单，可留空。';
    draft.elements.order.placeholder=move?'输入要改期的工单编号':'';
  }
  function syncDraftTime(){
    const value=draft.elements.time.value;
    timeHint.hidden=!value;timeHint.textContent=value?'北京时间 '+value.slice(11,16):'';
  }
  draft.elements.kind.addEventListener('change',syncDraftHint);
  draft.elements.time.addEventListener('input',syncDraftTime);
  function openDraft(slot,duration){
    if(posting)return;
    show('draft');draftStatus.textContent='';
    if(slot){
      draft.reset();
      draft.elements.time.value=new Date(Date.parse(slot.start)+8*3600000).toISOString().slice(0,16);
      draft.elements.duration.value=duration;
    }
    syncDraftHint();syncDraftTime();draft.elements.kind.focus();
  }
  open.addEventListener('click',()=>openDraft());
  other.addEventListener('click',()=>{draft.reset();openDraft();});
  cancel.addEventListener('click',()=>{
    draft.reset();pending=null;
    if(confirmedId){viewId=confirmedId;track({state:'loading'},true);void lookupOriginal();}
    else{show('discover');open.focus();}
  });
  draft.addEventListener('submit',async e=>{
    e.preventDefault();
    const f=draft.elements,time=f.time.value,reason=f.reason.value.trim(),orderId=f.order.value.trim()||null;
    if(!reason||f.kind.value==='move'&&!orderId){
      draftStatus.textContent=!reason?'请写一句调整的原因。':'改期需要提供自己的工单编号。';
      (!reason?f.reason:f.order).focus();return;
    }
    pending={kind:f.kind.value,orderId,date:time.slice(0,10),startsAt:new Date(time+':00+08:00').toISOString(),
      duration:Number(f.duration.value),urgency:f.urgency.value,reason};
    const current=pending;
    show('confirm');
    const fields=[
      ['事项',kindLabel(current.kind)+(current.urgency==='urgent'?' · 紧急':'')],
      ['期望开始',fmtDate(current.startsAt)],
      ['拍摄时长',current.duration+' 分钟'],
      ...(current.orderId?[['关联工单',current.orderId]]:[]),
      ['调整原因',current.reason]
    ];
    review.replaceChildren(...fields.map(([label,value])=>{
      const row=node('div');row.append(node('dt',label),node('dd',value));return row;
    }));
    summary.textContent='确认后只把申请交给工作室。排期不会在这里改动。';
    submit.hidden=true;verify.hidden=true;
    draftStatus.textContent='正在检查同事身份…';
    try{
      const result=await call('colleague');
      if(current!==pending||mode!=='confirm'||!enabled)return;
      if(result.verified){submit.hidden=false;draftStatus.textContent='以 '+result.label+' 的身份提交。';submit.focus();}
      else showVerify();
    }catch{if(current===pending&&mode==='confirm'&&enabled)showVerify(false,'暂时无法核验身份，还没有提交。可输入验证码再试。');}
  });
  edit.addEventListener('click',()=>{pending=null;openDraft();});
  verify.addEventListener('submit',async e=>{
    e.preventDefault();const control=verify.querySelector('button'),current=mode;control.disabled=true;
    try{
      const r=await call('redeem',{code:verify.elements.code.value.trim()});
      verify.reset();verify.hidden=true;
      if(current!==mode||!enabled)return;
      if(current==='history-auth'){void loadHistory();}
      else if(current==='reauth'){draftStatus.textContent='';track({state:'loading'},true);void lookupOriginal();}
      else if(pending){submit.hidden=false;submit.focus();draftStatus.textContent='以 '+r.label+' 的身份提交。';}
    }catch{if(current===mode)draftStatus.textContent='验证码不正确、已使用或过期。这次没有发送新申请。';}
    finally{control.disabled=false;}
  });
  function clearDraft(){
    pending=null;draft.reset();verify.reset();draftStatus.textContent='';
    wipeEstimate();
  }
  submit.addEventListener('click',async ()=>{
    if(!pending||posting)return;
    posting=true;submit.disabled=true;
    // Freeze the ID before sending. Ambiguous delivery only allows lookup, never resend.
    const prior=confirmedId,id=crypto.randomUUID(),gen=generation;
    const request={kind:pending.kind,startsAt:pending.startsAt,duration:pending.duration,urgency:pending.urgency};
    keep(id);draftStatus.textContent='';track({state:'sending',request});
    try{
      const r=await call('matter',{...pending,requestId:id,confirmed:true});
      if(gen===generation){clearDraft();track({...r,request},true);}
    }catch(e){
      if(gen!==generation)return;
      if(e.status===401){
        if(e.code==='STUDIO_RECEIPT_REAUTH'){clearDraft();track({state:'auth_required'});}
        else {keep(prior);show('confirm');showVerify(false,'身份已失效，本次未提交。重新核验即可继续。');}
      }else if([400,403,404].includes(e.status)){
        keep(prior);show('confirm');draftStatus.textContent=e.code==='STUDIO_ORDER_NOT_AVAILABLE'?'这单不在你的可提报范围内，没有提交。':
          '本次申请没有受理，请核对工单和期望时间。';
      }else{
        clearDraft();track({state:'delivery_unknown'},true);
      }
    }finally{
      posting=false;submit.disabled=false;
      if(gen!==generation&&enabled&&mode==='tracking'&&lastState==='loading')void lookupOriginal();
    }
  });
  lookup.addEventListener('click',()=>{
    if(lastState==='auth_required'){showVerify(true);return;}
    remaining=6;void lookupOriginal();
  });
  panel.ownerDocument.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&mode==='tracking'&&pollable.has(lastState)&&remaining>0){remaining--;void lookupOriginal();}
  });
  return {apply(item,duration){
    if(enabled&&mode==='discover')openDraft(item,duration);
  },enable(on){
    wrap.hidden=!on;
    if(enabled===on)return;enabled=on;generation++;
    if(!on){stopPolling();pending=null;draft.reset();verify.reset();cardUpdate({state:'loading'});show('discover');return;}
    if(confirmedId){viewId=confirmedId;track({state:'loading'},true);void lookupOriginal();}
    else show('discover');
  }};
}
