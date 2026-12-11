const api='https://api.dingtalk.com/v1.0';
const opaque=v=>typeof v==='string'&&/^[!-~]{1,256}$/u.test(v);
const unknown=()=>({state:'unknown'});

// Explicit private-text delivery port. It cannot connect Stream, fan out, or retry.
export function createStudioShootingDingTalkSender({clientId,clientSecret,robotCode,fetcher=globalThis.fetch}){
  if(![clientId,clientSecret,robotCode].every(opaque)||typeof fetcher!=='function')throw Error('COFFER_SEND_CONFIG_REQUIRED');
  return async ({recipient,text})=>{
    if(!opaque(recipient)||typeof text!=='string'||!text.trim()||text.length>2000||!text.isWellFormed())return unknown();
    const signal=AbortSignal.timeout(8000);
    try{
      const post=async (path,body,token)=>{
        const response=await fetcher(api+path,{method:'POST',signal,redirect:'error',
          headers:{'content-type':'application/json',...(token&&{'x-acs-dingtalk-access-token':token})},body:JSON.stringify(body)});
        if(!response.ok)throw Error('COFFER_HTTP_REJECTED');
        return response.json();
      };
      const issued=await post('/oauth2/accessToken',{appKey:clientId,appSecret:clientSecret});
      if(!opaque(issued?.accessToken))return unknown();
      const result=await post('/robot/oToMessages/batchSend',{
        robotCode,userIds:[recipient],msgKey:'sampleText',msgParam:JSON.stringify({content:text})
      },issued.accessToken);
      if(!opaque(result?.processQueryKey)||[result.invalidStaffIdList,result.flowControlledStaffIdList]
        .some(list=>list!==undefined&&(!Array.isArray(list)||list.length>0)))return unknown();
      return {state:'accepted',receiptId:result.processQueryKey};
    }catch{return unknown();}
  };
}
