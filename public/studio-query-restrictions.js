import {studioSingleDayLimit} from './studio-scope-fidelity.js?v=studio-r18-context-restrictions';
// Per-work-order user preferences. Eligibility and approval stay in JSO.
const overtimeDeny=/(?:不(?:能|可(?:以)?|允许|同意|接受|想|要|得|考虑|申请)?|别)(?:再)?加班|不(?:要|能|可|得)?(?:超出|超过|晚于)(?:下班|工作时间)|加班(?:不可以|不行|不要|不可)|(?:只|必须)在(?:正常(?:工作)?|工作)时段/gu;
const overtimeAllow=/(?:可以|允许|愿意|接受)(?:考虑)?加班|加班(?:也可以|也行|没问题)/gu;
const splitDeny=/(?:不(?:能|可(?:以)?|允许|考虑|接受|想|要|用|得)?|别|禁止|拒绝)(?:跨(?:日(?:期)?|天)|拆(?:开|分|成)?|分开|分段|分天)|(?:只(?:能|要)|必须|务必|需要)(?:连续(?:拍完|拍摄)?|一次性?(?:拍完|拍摄)?|当天拍(?:完)?|同一天拍(?:完)?)|(?:跨(?:日(?:期)?|天)|分开|分段)(?:不行|不可以|不要|不可|禁止)/gu;
const splitAllow=/(?:可以|可|能|允许|接受|同意|愿意|支持)(?:跨(?:日(?:期)?|天)|分(?:成|为)?(?:多|几)天)|跨(?:日(?:期)?|天)(?:拍)?(?:都)?(?:也行|也可以|可以|没问题|能接受)/gu;
const asksOrConditions=/(?:可以吗|能不能|能否|是否|行不行|[吗么？?]|如果|要是|假如)/u;
export const emptyStudioRestrictions=()=>({overtime:null,split:null});

export function studioRestrictionsForTurn(previous,input,guard={}){
  const original=String(input??'').normalize('NFKC').trim();
  let sawOvertimeDeny=false,sawOvertimeAllow=false,sawSplitDeny=false,sawSplitAllow=false;
  const lookupText=original.split(/([，,、。；;！？?!]+)/u).map((clause,index,parts)=>{
    const question=asksOrConditions.test(clause)||index%2===0&&/[?？]/u.test(parts[index+1]??'');
    const remove=(pattern,mark,allowed=true)=>value=>allowed?value.replace(pattern,()=>{mark();return '';}):value;
    return remove(splitAllow,()=>sawSplitAllow=true,!question&&guard.allowSplit===true)(
      remove(splitDeny,()=>sawSplitDeny=true,!question)(
        remove(overtimeAllow,()=>sawOvertimeAllow=true,!question)(
          remove(overtimeDeny,()=>sawOvertimeDeny=true,!question)(clause))));
  }).join('').replace(/^[\s，,、。；;！？?!]+|[\s，,、。；;！？?!]+$/gu,'').trim();
  // The dedicated guard recognizes richer denials; keep them without treating a
  // question (or mutually inconsistent directions) as permission to reverse.
  const overtimeConflict=sawOvertimeDeny&&sawOvertimeAllow;
  const splitConflict=(sawSplitDeny&&sawSplitAllow)||Boolean(guard.kinds?.some(kind=>kind==='split_conflict'||kind==='day_split_conflict'));
  const overtime=overtimeConflict?null:sawOvertimeDeny?'deny':sawOvertimeAllow?'allow':null;
  const split=splitConflict?null:sawSplitDeny?'deny':sawSplitAllow?'allow':null;
  return {
    restrictions:{overtime:overtime??previous?.overtime??null,split:split??previous?.split??null},
    spoken:{overtime,split},lookupText,
    onlyRestrictions:Boolean(overtime||split)&&/^(?:(?:这|此)(?:一)?(?:单|张|个)(?:订单|工单|需求)?|就好|就行|就可以|就按这个|了|吧|呢|的|就|先|仍然|还是|继续|\s)*$/u.test(lookupText),
    conflict:overtimeConflict?'overtime':splitConflict?'split':null
  };
}

// General split permission cannot override an explicitly selected day.
export function studioSplitDatePin({text,explicitDate,previousPin=false,spokenSplit}){
  if(typeof explicitDate==='string'){
    return studioSingleDayLimit(text)||spokenSplit!=='allow';
  }
  return Boolean(previousPin&&spokenSplit!=='allow');
}

export function projectStudioRestrictions(searched,restrictions){
  return {...searched,noOvertime:restrictions?.overtime==='deny',denySplit:restrictions?.split==='deny',
    allowSplit:!searched.startsAt&&!searched.splitDayPin&&searched.range===true&&restrictions?.split==='allow'};
}
