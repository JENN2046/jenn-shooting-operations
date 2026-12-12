const images=new Map();
let generation=0;
let activePreview=null;
function closePreview(){if(activePreview){activePreview.close();activePreview=null;}}
function zoomImage(image,ref,anchor,pager,adaptive){
 if(typeof HTMLDialogElement==='undefined')return;
 closePreview();
 const dialog=document.createElement('dialog');dialog.className='reference-lightbox';
 const dismiss=document.createElement('button');dismiss.type='button';dismiss.textContent='关闭参考图';
 const copy=image.cloneNode(false);copy.removeAttribute('style');
 const download=document.createElement('a');download.textContent='下载原图';
 let media,bar;
 if(adaptive){
  dialog.classList.add('reference-lightbox-adaptive');
  bar=document.createElement('div');bar.className='reference-lightbox-bar';
  dismiss.textContent='×';dismiss.setAttribute('aria-label','关闭参考图');
  media=document.createElement('div');media.className='reference-lightbox-media';media.setAttribute('role','region');media.setAttribute('aria-label','参考图');
  bar.append(download,dismiss);media.append(copy);dialog.append(bar,media);
 }else dialog.append(dismiss,copy,download);
 let focusTarget=anchor;
 const display=(photo,reference,trigger)=>{
  dialog.setAttribute('aria-label',reference.name);
  if(media){
   const long=photo.naturalHeight>=2.2*photo.naturalWidth&&photo.naturalWidth>0;
   media.classList.toggle('is-long',long);
   media.style.setProperty('--reference-native-width',photo.naturalWidth+'px');
   if(long)media.tabIndex=0;else media.removeAttribute('tabindex');
   media.scrollTop=0;
  }
  copy.src=photo.src;copy.alt=reference.name;
  download.href=photo.src;download.download=reference.name;
  focusTarget=trigger;
 };
 display(image,ref,anchor);
 if(pager){
  const controls=document.createElement('div');controls.className='reference-lightbox-nav';
  const prev=document.createElement('button'),next=document.createElement('button'),count=document.createElement('span');
  prev.type=next.type='button';prev.textContent='上一张';next.textContent='下一张';
  count.className='reference-lightbox-count';count.setAttribute('aria-live','polite');
  const updateCount=()=>{count.textContent=(pager.index+1)+' / '+pager.total;};
  const move=direction=>{
   const next=pager.move(direction);
   if(!next)return;
   display(next.photo,next.reference,next.trigger);updateCount();
  };
  updateCount();
  prev.addEventListener('click',()=>move(-1));next.addEventListener('click',()=>move(1));
  if(bar){
   bar.insertBefore(count,dismiss);
   controls.append(prev,next);media.after(controls);
  }else{
   controls.append(prev,count,next);dialog.append(controls);
  }
  dialog.addEventListener('keydown',event=>{
   if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
   event.preventDefault();event.stopPropagation();move(event.key==='ArrowRight'?1:-1);
  });
  let finger;
  const swipeArea=media||copy;
  swipeArea.addEventListener('touchstart',event=>{
   const t=event.touches[0];finger=event.touches.length===1?[t.clientX,t.clientY]:null;
  },{passive:true});
  swipeArea.addEventListener('touchcancel',()=>{finger=null;},{passive:true});
  swipeArea.addEventListener('touchend',event=>{
   if(!finger)return;
   const t=event.changedTouches[0],dx=t.clientX-finger[0],dy=t.clientY-finger[1];finger=null;
   if(Math.abs(dx)>40&&Math.abs(dx)>Math.abs(dy)*1.5)move(dx<0?1:-1);
  },{passive:true});
 }
 document.body.append(dialog);activePreview=dialog;
 dismiss.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>{dialog.remove();if(activePreview===dialog)activePreview=null;if(focusTarget.isConnected)focusTarget.focus();else document.querySelector('.daily-reference button')?.focus();});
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
 const items=references||[];
 for(const [index,reference] of items.entries()){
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
     const response=await fetch((publicBoard?'/api/v3/public/board/references/':'/api/v3/business/references/')+encodeURIComponent(reference.id),{credentials:publicBoard?'omit':'same-origin',headers:!publicBoard&&token?{Authorization:'Bearer '+token}:{}});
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
     trigger.addEventListener('click',()=>{
      const pager=options.ordered&&items.length>1?{
       index,total:items.length,
       move(direction){
        for(let offset=1;offset<items.length;offset++){
         const i=(this.index+direction*offset+items.length)%items.length;
         const trigger=root.children[i]?.querySelector('.reference-zoom'),photo=trigger?.querySelector('img');
         if(!photo?.naturalWidth)continue;
         this.index=i;options.onPreviewChange?.(i);
         return {trigger,photo,reference:items[i]};
        }
       }
      }:null;
      zoomImage(image,reference,trigger,pager,publicBoard&&options.ordered);
     });image.addEventListener('error',()=>trigger.remove());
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
