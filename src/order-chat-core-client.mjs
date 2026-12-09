export function createOrderChatClient({ coreOrigin, storageId, credential }) {
  async function invoke(action, input) {
    const result = await fetch(coreOrigin + '/internal/core/order-chat/' + action, {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
      headers:{authorization:'Bearer '+credential,'content-type':'application/json','x-vcp-core-storage-id':storageId},
      body:JSON.stringify(input)
    });
    if (!result.ok) throw Object.assign(new Error('ORDER_CHAT_UNAVAILABLE'),{status:result.status});
    return result.json();
  }
  return {
    storageId,
    async ensure(_id, fence, scope) { fence(); await invoke('ensure',{scope}); fence(); return scope; },
    async history(scope) { return (await invoke('history',{scope})).messages; },
    async send(scope, requestId, text, _facts, fence) { fence(); await invoke('send',{scope,requestId,text}); fence(); },
    async receipt(scope, requestId) { return (await invoke('receipt',{scope,requestId})).receipt; }
  };
}
