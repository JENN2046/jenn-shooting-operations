// A guard for constraints the current endpoints cannot represent. It is not a
// scheduler or an alternate date parser: a blocked result must not query.
const number='[0-9零〇○一二三四五六七八九十两廿卅半]+';
const relative='(?:大后天|今天|今日|明天|明日|后天|前天|昨天|今晚|明晚|今早|明早)';
const weekday='(?:(?:上|下|本|这)(?:个)?)?(?:周|星期|礼拜)[一二三四五六日天1-7]';
const written='(?:(?:[0-9]{4}年)?'+number+'月)?'+number+'[日号]';
const numeric='(?:[0-9]{4}[-/.])?[0-9]{1,2}[-/.][0-9]{1,2}';
const date='(?:'+relative+'|'+weekday+'|'+written+'|'+numeric+')';
const join='(?:到|至|[-~～])';
// A hard single-day constraint is distinct from an explicitly anchored start.
const singleDayQualifier='(?:只(?:能|可(?:以)?|准|限|查|看|考虑|接受|允许|在)|仅(?:能|可|限|查|看|考虑|接受|允许|在)|限定(?:在|于)?|(?:必须|务必)在|只有)';
const singleDayVerb='(?:安排在|安排|查询|考虑|接受|允许|核对|摄制|拍摄|开拍|查|看|拍|排|选|在)?';
const singleDayPart='(?:凌晨|早上|上午|中午|下午|傍晚|晚上|晚间)?';
const singleDaySuffix=new RegExp(date+singleDayPart+'(?:当天|这一天|这天)?(?:才(?:行|可(?:以)?|能(?:拍|排|安排)|有空)|(?:是)?唯一(?:的)?(?:可选日期|日期|档期|选择|能拍的一天))','u');
const singleDayPrefix=new RegExp(singleDayQualifier+singleDayVerb+'(?:在)?(?:'+date+'|当天|这一天|这天|同一天)|(?:就|限于|仅限于)(?:这一天|这天|当天)','u');
const explicitStartPin=new RegExp(singleDayQualifier+singleDayVerb+'(?:在|从|自)?'+date+singleDayPart+
  '(?:开始(?:查|拍|排)?|开拍|作为起点|起步)','gu');
const releaseSingleDay=/(?:不(?:再)?(?:限定|限(?:制)?|限于|只(?:查|看|考虑|能在)|仅(?:查|看|考虑))(?:在|于)?|取消(?:了)?(?:之前的|原来的)?(?:单日|日期)?限制|放开(?:单日|日期)限制|改为可以查其他日期)/u;
const removeReleasedPrefix=new RegExp('(?:不(?:再)?|无需|不用再|不必|不要再|别再)'+singleDayQualifier+singleDayVerb+'(?:在)?(?:'+date+'|当天|这一天|这天|同一天)','gu');

export function studioSingleDayLimit(text){
  const input=String(text??'').normalize('NFKC').replace(/\s+/gu,'');
  const value=input.replace(removeReleasedPrefix,'').replace(explicitStartPin,'');
  return singleDayPrefix.test(value)||singleDaySuffix.test(value);
}

const dateSpan=new RegExp(date+join+date+'|'+date+'(?:起|(?:以|之)?[前后]|为止)|(?:截止|截至)'+date+'|'
  +number+'月'+number+join+number+'[日号]|'
  +'(?:今明后|今明|明后)天|'
  +'(?:今明后|今明|明后|后面|接下来|未来|往后|之后|这|下|最近)(?:'+number+'(?:'+join+number+')?|几|好几|数)(?:个)?(?:工作日|天|周|星期|月)(?![前后])|'
  +number+'(?:个)?(?:工作日|天|周|星期|月)(?:之内|以内|内)|'
  +'(?:周末|上半周|下半周|工作日|月底|月初|月中旬)|'
  +'(?:这|本|下下|下|上)(?:个|一)?(?:周|星期|礼拜)(?![一二三四五六日天1-7])|'
  +'(?:本|这|上|下)(?:个)?月(?![0-9一二三四五六七八九十两])|'+number+'月(?:内|初|中|底|份)','u');
const choice='(?:或(?:者|是)?|、|和|跟|以及|还是|/|,|，)';
const prefixExclude='(?:不(?:要|能|考虑|选)|避开|排除|除了)';
const suffixExclude='(?:不行|不要|排除|不能|不考虑|除外)';
const dateChoice=new RegExp(date+choice+date+'|'+number+'月'+number+choice+number+'[日号]|'+prefixExclude+date+'|'+date+suffixExclude,'u');
const daypart='(?:凌晨|早上|上午|中午|午间|下午|傍晚|晚间|晚上)';
const partChoice=new RegExp(daypart+choice+daypart+'|'+prefixExclude+daypart+'|'+daypart+suffixExclude,'u');
const partMask=new RegExp(daypart,'gu');
const unhandledDate=new RegExp('(?:礼拜)[一二三四五六日天1-7]|(?:今天|明天|后天)(?:晚上|下午)?之后|'
  +number+'(?:个)?(?:工作日|天|周|星期)(?:以|之)?[前后]|(?:国庆|端午|中秋|元旦|春节|圣诞)(?:节)?(?:前后|前|后|那天)?','u');
const clock='(?:[0-9]{1,2}:[0-9]{2}|'+number+'(?:点(?:钟)?|时(?!长))(?:半|一刻|三刻|'+number+'分(?!钟))?)';
// The range API can pin a start day or constrain EVERY day to a band.
// It cannot apply a clock or band to only the first day, so do not project
// an anchored first-day window to either unrestricted or all-days band.
const firstDayMarker='(?:首日|第一天|起始日|开始那天|开拍当天)';
const startWindow='(?:'+daypart+'(?:'+clock+')?|'+clock+')';
const startsDateOnly=new RegExp('(?:从|自)'+date+'(?:当天|这天)?(?:开始|起(?:算|查)?|作为起点)|以'+date+'(?:为起点|作为起点)','u');
const firstDayStartWindow=new RegExp('(?:从|自)'+date+'(?:当天|这天)?'+startWindow+'|'
  +'以'+date+startWindow+'(?:为起点|作为起点)|'+date+startWindow+'(?:起(?:算|查)|作为起点)|'
  +firstDayMarker+'(?:的|只在|要在|限于|从|用|按)?'+startWindow,'u');
const releasesFirstDayWindow=new RegExp('(?:不(?:再)?限(?:定|制)?|放开|取消)(?:了)?(?:之前|原来)?(?:的)?'+firstDayMarker+
  '(?:的)?(?:时段|时间|钟点|时间段)|'+firstDayMarker+'(?:的)?(?:时段|时间|钟点|时间段)?(?:不(?:再)?限(?:定|制)?|不限|都行|几点都行|全天)','u');
const clockInterval=new RegExp(clock+join+daypart+'?'+clock+'|'+daypart+number+'(?:点)?'+join+number+'(?:点)?','u');
const clockLowerUpper=new RegExp(clock+'(?:前后|(?:以|之)?[前后]|起|为止)|(?:不早于|不晚于|最早|最迟|截止|截至|过了|避开)'+daypart+'?'+clock,'u');
const timeWindowMarker=/之间|这段内|这段里|(?:之|以)?内(?:找|选)|(?:区间|窗口)(?:里|内)?|随便挑|任选|(?:找|选|挑)[^，。！？]{0,12}(?:分钟|小时)/u;
// Never infer a UTC offset from a place name or an ambiguous abbreviation.
// The generic declarations below supplement shorthand ("按东京18:00") without
// relying on a list of cities for the ordinary "<place>时间" construction.
const otherZone=/\b(?:UTC|GMT|JST|KST|EST|EDT|PST|PDT|CST|CDT|MST|MDT|CET|CEST|BST|AEST|AEDT|NZST|NZDT|HKT|SGT|IST|MSK)(?![\p{L}])|\b(?:Asia|Europe|America|Africa|Australia|Pacific|Etc|Indian|Atlantic|Antarctica|Arctic|US|Canada|Brazil|Mexico)\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?|(?:格林(?:尼)?治|美东|美西|(?:美国|北美)(?:东部|西部|中部|山地)(?:时间|时区)|欧洲中部|协调世界时)|[东西][零一二三四五六七八九十0-9]+区|(?:\d{1,2}:\d{2}(?::\d{2})?)(?:\s*Z\b|\s*\+\s*\d{2}(?::?\d{2})?\b)|T\d{2}:\d{2}(?::\d{2})?\s*-\s*\d{2}(?::?\d{2})?\b/iu;
const zonePlace='(?:东京|日本|首尔|韩国|纽约|洛杉矶|美国|伦敦|英国|巴黎|法国|柏林|德国|曼谷|泰国|新加坡|香港|台北|悉尼|澳洲|澳大利亚|吉隆坡|迪拜|当地|本地|我这边|我这里|我手机|我的)';
const placeZone=new RegExp(zonePlace+'(?:当地|的)?(?:时间|时区|(?=[0-9一二三四五六七八九十两]+(?::|点|时)))|(?:按|换算成|以)'+zonePlace+'(?:当地)?(?:\\d|时间|时区)','u');
const beijingLabel=String.raw`(?:北京(?:当地)?(?:的)?(?:时间|時間|时区)|上海(?:当地)?(?:的)?(?:时间|時間|时区)|中国(?:标准)?(?:的)?(?:时间|時間|时区)|大陆(?:时间|時間|时区)|\bAsia\/Shanghai\b|\b(?:Beijing|Shanghai|China)(?:\s+standard|\s+local)?\s+time\b)`;
const beijingAliases=new RegExp(beijingLabel,'giu');
const explicitlyBeijing=new RegExp(beijingLabel,'iu');
const rejectsBeijing=new RegExp('(?:非|不是(?:按|用)?|不(?:按|用|以)|不要(?:按|用|以)?|别(?:按|用|以)?|not(?:\\s+in)?)\\s*'+beijingLabel,'iu');

const frameLabel=/([\p{L}\p{M}\p{N}'’.· -]{1,50}?)(?:时间|時間|시각|시간|\b(?:standard\s+time|local\s+time|time\s*zone|time)\b)/giu;
const timeWithTrailingPlace=new RegExp('^.*'+clock+'\\s*','iu');
const clockOrDateAfter=new RegExp('^\\s*(?:是|为|约|的|这边|按|用|改成|算作|在|要|拍|从|查|定在)?\\s*(?:'
  +clock+'|'+daypart+'|'+date+'|\\d{1,2}\\s*(?:am|pm)\\b|(?:午前|午後|오전|오후)|(?:[零一二三四五六七八九十两0-9]+)(?:点|時|시)|(?:周|星期|明天|后天|今天)|(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b)','iu');
const schedulingTimeLabel=/(?:拍摄|開拍|开拍|开始|結束|结束|截止|完成|预约|申请|排程|排期|安排|工作|办公|营业|上下班|下班|上班|收工|取件|取货|提交|上报|送样|收样|提报|到场|验收|通知|回复|交接|回执|过期|等待|变更|修改|更新时间|更新|交付|送达|发货|可用|可拍|空闲|空余|剩余|缓冲|间隔|休息|午休|其它|其他|别的|另一段|拍完|拍照|录制|修图|曝光|持续|总共|大概|预估|估计|预计|确认|调整|设置|现在|当前|这个|那个|那段|这段|下一个|上一段|几点|具体|还剩|剩|需要|缺|没|有|换个|不够|没空|够不够|对不上|问一下|看看|查一下|多久|一下|\b(?:shoot(?:ing)?|filming|start(?:ing)?|end(?:ing)?|session|booking|schedule(?:d)?|close|opening|working|production|delivery|edit(?:ing)?|enough|any|more|spare|have|got|find|take|changing|actual|specified|estimated|completion|deadline|appointment|this|that|same|need|want|some|free|more|less|much|any|allocation)\b)\s*$/iu;
const ordinaryClockFrame=new RegExp('(?:'+daypart+'|'+date+'|'+clock+')\\s*$','iu');
const zoneCue=/(?:按|以|用|改成|换成|换算成|转成|当地|本地|地区|标准|时区|摄制地|所在地|我这边|我这里|\b(?:according\s+to|in|use|using|convert\s+to|local|standard|timezone)\b)/iu;
const otherLanguageZone=/(?:\b(?:hora(?:rio)?|horário|heure)(?:\s+local[e]?)?\s+(?:de|da|do|du|d['’]|à)\s*[\p{L}\p{M}]|\b(?:[A-ZÀ-Ž][\p{L}\p{M}]+(?:er|ern))\s+Zeit\b|(?:現地時間|地方時|タイムゾーン|현지\s*시간))/iu;
const ordinaryEuropeanTime=/(?:\b(?:hora(?:rio)?|horário|heure)\s+(?:de|da|do|du|d['’])\s*(?:rodaje|filmación|filmagem|début|tournage|fin|livraison|entrega|inicio|comienzo)\b)/giu;

// A marker immediately before a named clock frame ("按温哥华14:00")
// declares a constraint even without "时间". Exclude temporal words and
// ordinary scheduling qualifiers; an unspecified bare clock has no frame.
const markedClockFrame=new RegExp('(?:按(?:照)?|用|以)\\s*([\\p{L}\\p{M}·.\\x27’ -]{1,26}?)'
  +'(?<![零一二三四五六七八九十两廿卅])\\s*'
  +'(?:'+daypart+'\\s*)?(?='+clock+'|\\d{1,2}\\s*(?:am|pm)\\b)','giu');
const ordinaryMarkedFrame=/^(?:(?:原来|原先|原定|原本|原|之前|先前|上次|上一轮|固定|实际|既定|已有|当前|本次|预约|预留|拍摄|时长|开始|开拍|结束|工作|技术|计划|估计|预计|约定|确认|正常|常规|原候选|预约表|已登记|上一个|下一个|设定|提供|给出)(?:的|那个|这段|那段|时间|时刻|钟点|方案|条件|为准)*)+$/u;
const localMarkedFrame=/^(?:北京|上海|中国(?:大陆)?|大陆|Beijing|Shanghai|China)(?:标准|当地|本地|的)?$/iu;
const temporalMarkedFrame=new RegExp('^(?:'+date+'|'+daypart+')+$','iu');

function declaresBareClockFrame(text){
  for(const match of text.matchAll(markedClockFrame)){
    const label=match[1].trim().replace(/(?:的|之)\s*$/u,'');
    if(!label||localMarkedFrame.test(label)||ordinaryMarkedFrame.test(label)
      ||temporalMarkedFrame.test(label)||schedulingTimeLabel.test(label.replace(/(?:时间|時間|时段|时刻|钟点)$/u,'')))continue;
    return true;
  }
  return false;
}

function declaresUnsupportedZone(text){
  if(rejectsBeijing.test(text))return true;
  const value=text.replace(beijingAliases,' ');
  if(otherZone.test(value)||placeZone.test(value.replace(/\s+/gu,''))||declaresBareClockFrame(value))return true;
  if(otherLanguageZone.test(value.replace(ordinaryEuropeanTime,' ')))return true;
  if(/(?:时区|時區|タイムゾーン|time\s*zone)\s*(?=[:：=]|是|为|用|按|[\p{L}\p{N}])/iu.test(value))return true;
  for(const match of value.matchAll(frameLabel)){
    const rawHead=match[1].trim().replace(/(?:的|之)\s*$/u,'');
    if(!rawHead||schedulingTimeLabel.test(rawHead)||ordinaryClockFrame.test(rawHead))continue;
    // After an ISO-style hour, the surrounding label can start with the minute
    // field because the colon itself is not part of a place name.
    const head=rawHead.replace(timeWithTrailingPlace,'').replace(/^\d+\s+(?=\p{L})/u,'').trim();
    if(!head)continue;
    const tail=value.slice(match.index+match[0].length);
    if(/^\s*(?:款|型|版|系列|产品|商品)/u.test(tail))continue;
    // Require a reference-frame cue or scheduling placement, not the mere
    // presence of the word “时间” inside a product title or normal sentence.
    if(zoneCue.test(head)||clockOrDateAfter.test(tail)||/^\s*(?:[:：=]|(?:都)?(?:对照|换算|转换|对比|分别算))/u.test(tail))return true;
    // A short standalone response may be supplying the missing zone. It must
    // remain unresolved instead of inheriting a Beijing lookup.
    if(/^\s*(?:[，,。.!！?？)]*)\s*$/u.test(tail)&&
      /^(?:[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]{2,12}|[\p{Script=Latin}\p{M}][\p{Script=Latin}\p{M} .'-]{1,26})$/u.test(head)&&
      !/(?:够|空|赶|的|到|问|有|需要|多|少|没有|想|什么|任何|固定|精确|不确定)/u.test(head))return true;
  }
  return false;
}
const splitAction='(?:跨(?:日(?:期)?|天)|拆(?:开|分|成)?|分开|分段|分天|分(?:成|为)?)';
const splitBan=new RegExp('(?:不(?:能|可(?:以)?|允许|接受|想|要|用|得)?|别|禁止|拒绝)'+splitAction+'|'
  +'(?:只(?:能|要)|必须|务必|需要)(?:连续|一次性?|当天拍完|同一天拍完)|'
  +splitAction+'(?:不行|不可以|不要|不可|禁止)','gu');
const splitPositive=new RegExp('(?:可以|可|能|允许|接受|同意|愿意|支持)'+splitAction+'|'+splitAction+'(?:拍)?(?:都)?(?:也行|也可以|可以|没问题|能接受)','u');
const splitCross=new RegExp('(?:可以|可|能|允许|接受|同意|愿意|支持)(?:跨(?:日(?:期)?|天)|分(?:成|为)?(?:多|几)天)|'
  +'跨(?:日(?:期)?|天)(?:拍)?(?:都)?(?:也行|也可以|可以|没问题|能接受)','u');
const splitQuantity=new RegExp('(?:拆(?:成|分|开)?|分(?:成|为|开)?|跨|切成)(?:(?:最[多少]|不超过|不低于|至少|至多|共|只|仅|大概|约|第))*'
  +number+'(?:个)?(?:天|场|节|段|次)|(?:最多|至少|不超过|不多于|必须|只能|只|仅)(?:安排|拍|拆)?'+number+'(?:个)?(?:场|段|次)','u');
const splitQuestion=new RegExp('(?:能否|可不可以|能不能|允不允许|是否)'+splitAction+'|'+splitAction+'(?:拍)?(?:可以|行)?(?:吗|么|行不行|可不可以|能不能)','u');
const denyOvertimeRule=/不(?:能|可(?:以)?|允许|接受|想|要|得)?加班|别加班|不(?:要|能|可|得)?(?:超出|超过|晚于)(?:下班|工作时间)|加班(?:不行|不可以|不要|不可)/u;

const reasons=Object.freeze({
  time_zone:'这句指定了非北京时间或不明确的时区。请给出对应的北京时间（日期和起止也一并确认）；我没有按北京时间猜测。',
  date_span:'你限定了一个日期范围；当前不能按这个范围完整查档，未改查更大的范围。若愿意只查指定的一天，可以告诉我哪天。',
  date_unresolved:'你指定的日期说法目前无法准确换成具体日期。请给出具体日期；我没有改查其它日期。',
  date_choice:'你给了多个候选日期或排除了某天；当前不能按这些选择一起查，我没有擅自选日。若愿意逐天查，请先指定一天。',
  clock_window:'你限定了可搜索的时间窗口或排除了某时段；当前不能按这个窗口搜索，未改查整天。若愿意核对一个确定的起止时间，可以直接告诉我。',
  split_scope:'你指定了拆分方式、段数，或询问是否能拆；当前不能在这个拆分条件下查档，我没有改为连续查，也没有替你允许跨天。',
  split_conflict:'你给出的拆分条件有冲突。请确认要连续拍完，还是允许跨天；确认前我不会查询。',
  day_split_conflict:'你同时限定只能查某一天，又允许跨天。我还没查档。请明确是只查指定日（请带上时段和时长），还是放开单日限制、也查其他天。',
  first_day_window:'这句既要跨天，又限定首日的具体时段。当前不能只给跨天方案的首日加时段限制，我没有查档。请明确只查那天的时段，或只指定起始日期、不限首日时段后再跨天查。'
});

export function inspectStudioScope(text,{inheritedSplit=false}={}){
  const normalized=String(text??'').normalize('NFKC').replace(/[−–—]/gu,'-');
  const value=normalized.replace(/\s+/gu,'');
  const withoutBans=value.replace(splitBan,'');
  const denySplit=withoutBans!==value;
  const positive=splitPositive.test(withoutBans);
  const asksWhether=splitQuestion.test(value);
  const allowSplit=!denySplit&&!asksWhether&&splitCross.test(withoutBans);
  const denyOvertime=denyOvertimeRule.test(value);
  const singleDayLimit=studioSingleDayLimit(normalized);
  const daySplitConflict=singleDayLimit&&allowSplit;
  const releasesSingleDay=!singleDayLimit&&releaseSingleDay.test(value);
  const startsWithDateOnly=startsDateOnly.test(value);
  const firstDayWindow=firstDayStartWindow.test(value);
  const firstDayRelease=releasesFirstDayWindow.test(value);
  const crossesWithFirstDayWindow=firstDayWindow&&(allowSplit||inheritedSplit&&!denySplit&&!singleDayLimit);
  const clockMasked=value.replace(new RegExp(clock,'gu'),'◆');
  const kinds=[];
  if(declaresUnsupportedZone(normalized))kinds.push('time_zone');
  if(daySplitConflict)kinds.push('day_split_conflict');
  if(crossesWithFirstDayWindow)kinds.push('first_day_window');
  if(denySplit&&positive&&!asksWhether)kinds.push('split_conflict');
  if(dateSpan.test(clockMasked))kinds.push('date_span');
  if(partChoice.test(value)||clockLowerUpper.test(value)
    ||clockInterval.test(value)&&timeWindowMarker.test(value))kinds.push('clock_window');
  if(dateChoice.test(clockMasked.replace(partMask,'').replaceAll('◆','')))kinds.push('date_choice');
  if(unhandledDate.test(clockMasked))kinds.push('date_unresolved');
  if(asksWhether||splitQuantity.test(withoutBans)||(positive&&!allowSplit))kinds.push('split_scope');
  const kind=kinds[0]??null;
  const message=kind?reasons[kind]+(kind==='date_span'&&positive&&splitQuantity.test(withoutBans)
    ?' 你指定的拆分方式也没有被改成连续查。':''):undefined;
  return {blocked:kind!==null,kind,kinds,message,denySplit,allowSplit:allowSplit&&!daySplitConflict&&!crossesWithFirstDayWindow,denyOvertime,
    singleDayLimit,releasesSingleDay,startsWithDateOnly,firstDayWindow,firstDayRelease};
}

const replacesDate=/(?:只(?:查|看)|仅(?:查|看)|改查|改(?:成|为|到)|换(?:成|到)|日期改|选定)/u;
const replacesClock=/(?:只(?:查|核对)|仅(?:查|核对)|改(?:查|成|为|到)|换(?:到|成)|不按之前的窗口|不按原窗口)/u;

// Resolve only constraints that the latest turn explicitly replaces. These
// predicates decide permission to compile a fresh read, never parse or execute it.
export function studioScopeCanResume(kinds,{text,exactComplete,datedDuration,guard}){
  const complete=exactComplete||datedDuration;
  if(!complete||guard?.blocked)return false;
  return kinds.every(kind=>{
    if(kind==='time_zone')return explicitlyBeijing.test(text);
    if(kind==='date_span'||kind==='date_choice'||kind==='date_unresolved')return replacesDate.test(text);
    if(kind==='clock_window'||kind==='rejected_time')return exactComplete&&replacesClock.test(text);
    if(kind==='duration_conflict'||kind==='clock_unresolved')return Boolean(exactComplete||
      datedDuration&&/(?:几点都行|任何时间|不限时段|不限钟点|按全天|工作时段内找)/u.test(text));
    if(kind==='split_scope'||kind==='split_conflict')return Boolean(guard?.allowSplit||guard?.denySplit);
    if(kind==='day_split_conflict')return Boolean(guard?.denySplit||guard?.singleDayLimit||
      guard?.allowSplit&&guard?.releasesSingleDay);
    if(kind==='first_day_window')return Boolean(guard?.singleDayLimit&&!guard?.allowSplit||
      guard?.allowSplit&&!guard?.firstDayWindow&&(guard?.startsWithDateOnly||guard?.firstDayRelease));
    if(kind==='context_rejected')return true;
    return false;
  });
}
