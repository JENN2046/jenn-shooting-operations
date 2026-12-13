const form=document.querySelector('#enroll'), status=document.querySelector('#enroll-status');
const open=()=>location.replace('./shooting-application');
async function initial(){
  try {
    const result=await fetch('./colleague',{cache:'no-store'});
    if(result.ok && (await result.json()).verified){open();return;}
    status.textContent='尚未验证。';
  }catch{status.textContent='暂时无法检查会话。';}
  form.hidden=false;
}
form.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=form.querySelector('button');
  if(button.disabled)return;
  button.disabled=true;
  const field=form.elements.code;
  const code=field.value.trim();
  if(!/^[A-Za-z0-9_-]{43}$/u.test(code)) {
    button.disabled=false;status.textContent='验证码格式不正确。';return;
  }
  field.value='';
  try{
    const result=await fetch('./redeem',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})});
    if(result.ok){open();return;}
    status.textContent='验证码无效或已使用。请先刷新检查是否已经验证。';
  }catch{status.textContent='验证结果未确认。请刷新检查，不要重新索取验证码。';}
  finally{button.disabled=false;}
});
initial();
