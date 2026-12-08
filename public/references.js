const images=new Map();
let generation=0;
let activePreview=null;
function closePreview(){if(activePreview){activePreview.close();activePreview=null;}}
function zoomImage(image,ref,anchor){
 if(typeof HTMLDialogElement==='undefined')return;
 closePreview();
 const dialog=document.createElement('dialog');dialog.className='reference-lightbox';dialog.setAttribute('aria-label',ref.name);
 const dismiss=document.createElement('button');dismiss.type='button';dismiss.textContent='关闭参考图';
 const copy=image.cloneNode(false);copy.removeAttribute('style');
 const download=document.createElement('a');download.href=image.src;download.download=ref.name;download.textContent='下载原图';
 dialog.append(dismiss,copy,download);document.body.append(dialog);activePreview=dialog;
 dismiss.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>{dialog.remove();if(activePreview===dialog)activePreview=null;if(anchor.isConnected)anchor.focus();else document.querySelector('.daily-reference button')?.focus();});
 dialog.showModal();
}
const key=reference=>JSON.stringify([reference.id,reference.name,reference.contentType,reference.sha256,reference.size]);
function discard(id,entry){if(entry.url)URL.revokeObjectURL(entry.url);images.delete(id);}
export function clearReferenceImages(){generation++;closePreview();for(const [id,entry] of images)discard(id,entry);}
export function retainReferenceImages(references){
 const valid=new Set(references.map(key));
 for(const [id,entry] of images)if(!valid.has(id))discard(id,entry);
}
export function referenceGallery(references,getToken,publicBoard=false,options={}){
 const galleryGeneration=generation;
 const root=document.createElement('div');root.className='reference-gallery';root.style.display='grid';root.style.gap='10px';root.style.minWidth='0';
 for(const reference of references||[]){
  const id=key(reference);
  const slot=options.ordered?document.createElement('div'):root;
  if(options.ordered){slot.className='reference-item';root.append(slot);}
  const button=document.createElement('button');button.type='button';button.textContent='查看参考图：'+reference.name;
  async function open(){
   if(galleryGeneration!==generation||!root.isConnected)return;
   const current=generation,token=getToken();button.disabled=true;button.textContent='正在读取参考图…';
   let entry=images.get(id);
   if(!entry){
    entry={};images.set(id,entry);
    entry.pending=(async()=>{
     const response=await fetch((options.previewReferencePath||(publicBoard?'/api/v3/public/board/references/':'/api/v3/business/references/'))+encodeURIComponent(reference.id),{credentials:publicBoard?'omit':'same-origin',headers:!publicBoard&&token?{Authorization:'Bearer '+token}:{}});
     if(!response.ok)throw Error(publicBoard?'参考图已不可用，请刷新看板后重试。':'参考图读取失败，请重新登录或刷新后重试。');
     const blob=await response.blob();
     if(current!==generation||images.get(id)!==entry||token!==getToken())return;
     entry.url=URL.createObjectURL(blob);
    })();
   }
   try{
    await entry.pending;
    if(current!==generation||images.get(id)!==entry||token!==getToken()||!root.isConnected||!entry.url)return;
    const image=document.createElement('img');image.alt=reference.name;image.src=entry.url;image.style.maxWidth='100%';image.style.maxHeight='320px';image.style.display='block';image.style.height='auto';image.style.objectFit='contain';
    image.addEventListener('error',()=>{image.remove();button.hidden=false;button.textContent='浏览器无法预览此格式；可下载原图。';});
    const link=document.createElement('a');link.href=entry.url;link.download=reference.name;link.textContent='下载参考图：'+reference.name;link.style.display='block';link.style.overflowWrap='anywhere';
    if(options.inline){
     const trigger=document.createElement('button');trigger.type='button';trigger.className='reference-zoom';trigger.setAttribute('aria-label','放大参考图：'+reference.name);trigger.append(image);
     trigger.addEventListener('click',()=>zoomImage(image,reference,trigger));image.addEventListener('error',()=>trigger.remove());
     slot.append(trigger,link);
    }else slot.append(image,link);
    button.textContent=reference.name;button.hidden=true;
   }catch(e){
    if(images.get(id)===entry)discard(id,entry);
    if(current===generation&&token===getToken()&&root.isConnected){button.textContent=e.message;button.disabled=false;}
   }
  }
  button.addEventListener('click',open);slot.append(button);
  // Reattach the opened image (or the same pending read) after a successful poll.
  if(options.inline||images.has(id))queueMicrotask(open);
 }
 return root;
}
