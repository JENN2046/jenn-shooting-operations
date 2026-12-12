/* Jenn’s approved Black Night Sky; decorative, owner workbench only. */
(()=>{
'use strict';
const sky = document.querySelector('#owner-night-sky');
const shell = document.querySelector('#management-shell');
const motion = document.querySelector('#owner-sky-motion');
if (!sky || !shell) return;
const ctx = sky.getContext('2d');
if (!ctx) return;
const preference = matchMedia('(prefers-reduced-motion: reduce)');
const pauseKey = 'jso.owner-night-sky.pause';
let paused = false, preferenceOverride = false, frame = 0;
try { if (motion) paused = sessionStorage.getItem(pauseKey) === '1'; } catch {}
let running = !paused && !preference.matches, authorized = false;
let w=0,h=0,dpr=1, last=0, elapsed=0, stars=[], layers=[], lamps=[], haze;
let seed=21873;
const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
const between=(a,b)=>a+(b-a)*random();
const tau=2*Math.PI;
const depth=[.28,.60,1];
const colors=['201,208,222','161,179,211','221,223,230'];
const gaussian=()=>Math.sqrt(-2*Math.log(Math.max(random(),1e-9)))*Math.cos(tau*random());
// Every layer follows the same diagonal; the far sky moves more slowly.
function camera(time,width,height) {
  const speed=Math.min(2.5,Math.max(1.45,Math.min(width,height)*.0033));
  return [-time*speed,-time*speed*.46];
}
const wrap=(v,period)=>((v%period)+period)%period;
function position(s, pose) {
  return [wrap(s.x+pose[0]*depth[s.z],w),wrap(s.y+pose[1]*depth[s.z],h)];
}
function tile(){
  const c=document.createElement('canvas');
  c.width=sky.width;c.height=sky.height;
  return c;
}
function drawTile(c,dx,dy){
  const ox=wrap(dx,w)-w, oy=wrap(dy,h)-h;
  for(const x of [ox,ox+w])for(const y of [oy,oy+h])ctx.drawImage(c,x,y,w,h);
}
function rebuild() {
  w=innerWidth; h=innerHeight; dpr=Math.min(devicePixelRatio||1,2);
  sky.width=Math.round(w*dpr); sky.height=Math.round(h*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  seed=21873; stars=[]; lamps=[];
  const area=w*h, scale=Math.max(.78,Math.min(1.2,Math.min(w,h)/700+.35));
  const field=Math.max(125,Math.min(680,Math.round(area/2250)));
  const cloud=Math.max(420,Math.min(1850,Math.round(area/720)));
  for(let i=0;i<field+cloud;i++){
    const distant=i>=field;
    const t=distant?gaussian():0;
    const x=distant?w*(.57+t*.14+gaussian()*.073):between(0,w);
    const y=distant?h*(.59-t*.16+gaussian()*.105):between(0,h);
    if(x<0||x>=w||y<0||y>=h) continue;
    const bright=!distant&&random()<.097;
    const s={x,y,z:Math.floor(random()*3),radius:(bright?between(.52,.93):distant?between(.16,.48):between(.23,.55))*scale,
      alpha:bright?between(.31,.74):distant?between(.07,.25):between(.14,.42),
      color:distant&&random()<.66?colors[1]:colors[Math.floor(random()*colors.length)]};
    stars.push(s);
    if(bright&&x>w*.08&&x<w*.94&&y>h*.08&&y<h*.92) lamps.push(s);
  }
  haze=tile();
  const mist=haze.getContext('2d');
  mist.setTransform(dpr,0,0,dpr,0,0);
  mist.translate(w*.57,h*.59);
  mist.scale(w*.42,h*.40);
  const halo=mist.createRadialGradient(0,0,0,0,0,1);
  halo.addColorStop(0,'rgba(10,15,33,.39)');
  halo.addColorStop(.38,'rgba(8,12,24,.23)');
  halo.addColorStop(1,'rgba(8,12,24,0)');
  mist.fillStyle=halo;mist.fillRect(-1,-1,2,2);
  layers=[0,1,2].map(z=>{
    const layer=tile();
    const paint=layer.getContext('2d');paint.setTransform(dpr,0,0,dpr,0,0);
    for(const s of stars){
      if(s.z!==z) continue;
      paint.fillStyle='rgba('+s.color+','+s.alpha+')';
      const xs=[s.x],ys=[s.y];
      if(s.x<s.radius)xs.push(s.x+w);
      if(s.x>w-s.radius)xs.push(s.x-w);
      if(s.y<s.radius)ys.push(s.y+h);
      if(s.y>h-s.radius)ys.push(s.y-h);
      for(const x of xs)for(const y of ys){
        paint.beginPath();paint.arc(x,y,s.radius,0,tau);paint.fill();
      }
    }
    return layer;
  });
  draw();
}
// Discrete, unevenly spaced glints. No global pulse and no hard cut.
const gaps=[6.8,10.2,7.6,13.1,8.4,11.8,7.3];
// Independent arrivals: there is no imposed earliest or latest gap.
const meanMeteorGap=480;
function drawMeteorGap(rng=Math.random) {
  return -meanMeteorGap*Math.log(Math.max(Number.MIN_VALUE,1-rng()));
}
let nextMeteorAt=drawMeteorGap();
const activeMeteors=[];
function pickMeteor(at,rng=Math.random,showcase=false) {
  const angle=rng()*tau,horizontal=rng(),vertical=rng();
  const brilliance=showcase?.91:Math.pow(rng(),3);
  const bright=brilliance>.78;
  return {at,angle,horizontal,vertical,
    relative:.07+.19*rng()+.11*brilliance,
    duration:.23+.51*rng()+.59*brilliance,
    peak:.22+.72*brilliance,
    width:.60+.63*brilliance,
    peakAt:.48+.26*rng(),
    train:bright&& (showcase||rng()<.62) ? .65+2*rng() : 0};
}
function advanceMeteors(now) {
  while(now>=nextMeteorAt) {
    activeMeteors.push(pickMeteor(nextMeteorAt));
    nextMeteorAt+=drawMeteorGap();
  }
  for(let i=activeMeteors.length-1;i>=0;i--) {
    const shot=activeMeteors[i];
    if(now-shot.at>=shot.duration+shot.train)activeMeteors.splice(i,1);
  }
  return activeMeteors;
}
function meteorTrack(spec,width,height) {
  const cap=Math.min(width,height);
  const ux=Math.cos(spec.angle),uy=Math.sin(spec.angle);
  const distance=cap*spec.relative;
  const drift=camera(spec.duration,width,height);
  const moveX=ux*distance+drift[0]*depth[1],moveY=uy*distance+drift[1]*depth[1];
  const marginX=width*.10,marginY=height*.10;
  const loX=marginX+Math.max(0,-moveX),hiX=width-marginX-Math.max(0,moveX);
  const loY=marginY+Math.max(0,-moveY),hiY=height-marginY-Math.max(0,moveY);
  return [loX+(hiX-loX)*spec.horizontal,loY+(hiY-loY)*spec.vertical,ux,uy,distance];
}
function drawMeteor(shot,age) {
  const [ox,oy,ux,uy,distance]=meteorTrack(shot,w,h);
  const p=Math.min(1,age/shot.duration);
  const [dx,dy]=camera(age,w,h);
  const x=ox+ux*distance*p+dx*depth[1], y=oy+uy*distance*p+dy*depth[1];
  if(age>=shot.duration) {
    // A faint persistent train stays along the traversed path, not at a moving head.
    const f=(age-shot.duration)/shot.train;
    const strength=.28*shot.peak*Math.exp(-3.2*f)*(1-f);
    const x0=x-ux*distance*.55,y0=y-uy*distance*.55;
    const x1=x-ux*distance*.08,y1=y-uy*distance*.08;
    const light=ctx.createLinearGradient(x0,y0,x1,y1);
    light.addColorStop(0,'rgba(190,207,224,0)');
    light.addColorStop(.54,'rgba(207,218,229,'+strength+')');
    light.addColorStop(1,'rgba(190,207,224,0)');
    strokeTrack(x0,y0,x1,y1,light,.9+f*.45);
    return;
  }
  const appear=Math.min(1,p/.13);
  const profile=p<shot.peakAt?.56+.44*p/shot.peakAt:Math.pow((1-p)/(1-shot.peakAt),1.55);
  const light=shot.peak*appear*profile;
  const tailDistance=Math.min(distance*p,distance*(.28+.34*shot.peak));
  if(tailDistance<.35) return;
  const x0=x-ux*tailDistance,y0=y-uy*tailDistance;
  const glow=ctx.createLinearGradient(x0,y0,x,y);
  glow.addColorStop(0,'rgba(183,201,217,0)');
  glow.addColorStop(.55,'rgba(201,215,230,'+(.19*light)+')');
  glow.addColorStop(.87,'rgba(228,235,242,'+(.58*light)+')');
  glow.addColorStop(1,'rgba(245,247,250,'+light+')');
  strokeTrack(x0,y0,x,y,glow,shot.width);
}
function strokeTrack(x0,y0,x1,y1,light,width) {
  ctx.strokeStyle=light;ctx.lineWidth=width;ctx.lineCap='round';
  ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);ctx.stroke();
}
// Use the same approved trajectories for both a replay and a rare natural-looking pass.
const showerTracks=makeShower();
function quietShowerGap(rng=Math.random) {
  return 300-780*Math.log(Math.max(Number.MIN_VALUE,1-rng()));
}
let nextShowerAt=quietShowerGap();
let showerStartedAt=-Infinity;
function advanceShower(time) {
  if(time>=nextShowerAt) {
    showerStartedAt=nextShowerAt;
    nextShowerAt=time+quietShowerGap();
  }
  return time-showerStartedAt;
}
function makeShower() {
  let state=11489;
  const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
  const tracks=[];
  const leads={
    2:{at:.10,edge:'left',lane:.30,tail:.60,speed:.60},
    8:{at:1.34,edge:'top',lane:.37,tail:.68,speed:.56},
    13:{at:2.70,edge:'left',lane:.56,tail:.62,speed:.58}
  };
  let top=0,left=0;
  const topLanes=[.078,.24,.36,.49,.57,.69,.81,.94];
  const leftLanes=[.05,.14,.25,.33,.42,.57,.66,.75,.84,.93];
  for(let i=0;i<18;i++){
    const lead=leads[i],edge=i<8?'top':'left';
    const lane=(i<8?topLanes[top++]:leftLanes[left++])+(rand()-.5)*.02;
    tracks.push({
      at:.58+3.7*rand(),edge,lane,angle:(33+(rand()-.5)*5)*Math.PI/180,
      speed:.46+.24*rand(),tail:.31+.23*rand(),power:lead?.81+.16*rand():.21+.36*rand(),
      width:lead?1.36+.28*rand():.61+.35*rand(),
      colors:lead?['209,181,147','255,248,235']:['166,183,206','231,240,252'],
      ...lead
    });
  }
  return tracks.sort((a,b)=>a.at-b.at);
}
function showerGeometry(track,time,width,height) {
  const ux=Math.cos(track.angle),uy=Math.sin(track.angle);
  const cap=Math.min(width,height);
  const entryX=track.edge==='top'?track.lane*width:0;
  const entryY=track.edge==='left'?track.lane*height:0;
  const end=Math.min((width-entryX)/ux,(height-entryY)/uy);
  const tail=track.tail*cap;
  const distance=(time-track.at)*track.speed*cap;
  if(distance<-(tail+.29*cap)||distance>end+tail+12)return null;
  const x=entryX+ux*distance,y=entryY+uy*distance;
  // The head and full trail already exist outside the framed image.
  // Canvas crops them naturally rather than turning them on at the edge.
  const core=.88+.12*Math.min(1,Math.max(0,1-(distance-end)/(.27*cap)));
  return {x,y,bx:x-ux*tail,by:y-uy*tail,core,after:.74};
}
function drawShower(t) {
  if(t < -2 || t > 18) return;
  for(const track of showerTracks) {
    const g=showerGeometry(track,t,w,h);
    if(!g)continue;
    const {x,y,bx,by,core,after}=g;
    const [tint,white]=track.colors;
    const beam=ctx.createLinearGradient(bx,by,x,y);
    beam.addColorStop(0,'rgba('+tint+',0)');
    beam.addColorStop(.37,'rgba('+tint+','+(.20*after*track.power)+')');
    beam.addColorStop(.79,'rgba('+tint+','+(.66*after*track.power)+')');
    beam.addColorStop(.96,'rgba('+white+','+((.72*core+.63*after)*track.power)+')');
    beam.addColorStop(1,'rgba('+white+','+Math.min(1,(.31*after+.85*core)*track.power)+')');
    strokeTrack(bx,by,x,y,beam,track.width);
    if(track.power>.7&&core>.05){
      const radius=4+track.width;
      const bloom=ctx.createRadialGradient(x,y,0,x,y,radius);
      bloom.addColorStop(0,'rgba('+white+','+(.38*core*track.power)+')');
      bloom.addColorStop(.32,'rgba('+tint+','+(.11*core*track.power)+')');
      bloom.addColorStop(1,'rgba('+tint+',0)');
      ctx.fillStyle=bloom;ctx.fillRect(x-radius,y-radius,radius*2,radius*2);
    }
  }
}
function draw() {
  const pose=camera(elapsed,w,h);
  ctx.clearRect(0,0,w,h);
  drawTile(haze,pose[0]*depth[0],pose[1]*depth[0]);
  layers.forEach((layer,z)=>drawTile(layer,pose[0]*depth[z],pose[1]*depth[z]));
  if(running) {
    for(const shot of advanceMeteors(elapsed)){
      const age=elapsed-shot.at;
      if(age>=0)drawMeteor(shot,age);
    }
    drawShower(advanceShower(elapsed));
  }
  let rem=elapsed, n=0;
  const cycle=gaps.reduce((a,b)=>a+b,0);
  n=Math.floor(rem/cycle)*gaps.length;
  rem%=cycle;
  while(rem>=gaps[n%gaps.length]) rem-=gaps[n++%gaps.length];
  if(!running||!lamps.length||n===0||rem>1.85) return;
  const s=lamps[(n*17+Math.floor(n/7)*11)%lamps.length];
  const [x,y]=position(s,pose);
  const strength=Math.pow(Math.sin(Math.PI*rem/1.85),2);
  const glow=ctx.createRadialGradient(x,y,0,x,y,3.8);
  glow.addColorStop(0,'rgba(217,224,247,'+(.30*strength)+')');
  glow.addColorStop(.28,'rgba(200,213,244,'+(.13*strength)+')');
  glow.addColorStop(1,'rgba(200,213,244,0)');
  ctx.fillStyle=glow;ctx.fillRect(x-4,y-4,8,8);
  ctx.fillStyle='rgba(233,238,249,'+(.75*strength)+')';
  ctx.beginPath();ctx.arc(x,y,s.radius+.40*strength,0,tau);ctx.fill();
}
function tick(now){
  frame=0;
  if(!authorized||!running||document.hidden){last=0;return;}
  if(last) elapsed+=Math.min(.09,(now-last)/1000);
  last=now;draw();
  frame=requestAnimationFrame(tick);
}
function syncSky() {
  const allowed = shell.dataset.authenticated === 'true';
  running = !paused && (preferenceOverride || !preference.matches);
  if (motion) {
    motion.textContent = running ? '暂停星空动效' : '播放星空动效';
    motion.hidden = !allowed;
  }
  sky.hidden = !allowed;
  cancelAnimationFrame(frame);
  frame = 0;
  last = 0;
  if (!allowed) {
    if (authorized) {
      layers = []; stars = []; lamps = []; haze = null;
      sky.width = 1; sky.height = 1;
      elapsed = 0; activeMeteors.length = 0;
      nextMeteorAt = drawMeteorGap(); nextShowerAt = quietShowerGap(); showerStartedAt = -Infinity;
    }
    authorized = false;
    return;
  }
  if (!authorized || !layers.length) { authorized = true; rebuild(); }
  else if (!document.hidden) draw();
  if (running && !document.hidden) frame = requestAnimationFrame(tick);
}
motion?.addEventListener('click', () => {
  const currentlyRunning = running;
  paused = currentlyRunning;
  preferenceOverride = !currentlyRunning;
  try { sessionStorage.setItem(pauseKey, paused ? '1' : '0'); } catch {}
  syncSky();
});
new MutationObserver(() => {
  if ((shell.dataset.authenticated === 'true') !== authorized) syncSky();
}).observe(shell, { attributes:true, attributeFilter:['data-authenticated'] });
preference.addEventListener('change', () => { preferenceOverride = false; syncSky(); });
document.addEventListener('visibilitychange', () => {
  if (authorized && !document.hidden && (w !== innerWidth || h !== innerHeight || dpr !== Math.min(devicePixelRatio||1,2))) rebuild();
  syncSky();
});
addEventListener('resize', () => { if (authorized && !document.hidden) rebuild(); });
syncSky();
})();

/* Owner preview typography: one live family for the entire authenticated workbench. */
(() => {
 const shell=document.querySelector('#management-shell');
 const button=document.querySelector('#workbench-font-switch');
 const restore=document.querySelector('#workbench-font-ipa');
 const status=document.querySelector('#workbench-font-status');
 if(!shell||!button||!document.fonts)return;
 const names={xihei:'霞鹜新晰黑',chill:'寒蝉半圆体',ipa:'IPAex Gothic'};
 const families={xihei:'JSO XiHei',chill:'JSO ChillRound',ipa:'JSO Original IPA'};
 const root=document.documentElement,key='jso.workbench.title-font';
 const pending={};let choice='xihei',run=0,authorized=false;
 try{const v=localStorage.getItem(key);if(Object.hasOwn(names,v))choice=v;}catch{}
 function request(face) {
  if(!pending[face]){
   pending[face]=document.fonts.load('400 20px "'+families[face]+'"','今日工作台订单现场Aa14:30')
    .then(items=>{if(!items.length||items.every(i=>i.status!=='loaded'))throw Error('font unavailable');})
    .catch(error=>{delete pending[face];throw error;});
  }
  return pending[face];
 }
 async function switchTo(face,save=false) {
  const v=++run; button.setAttribute('aria-busy','true');
  try { await request(face); }
  catch {if(v===run){button.removeAttribute('aria-busy');if(status)status.textContent='字体未载入，保留当前整页字体。';}return;}
  if(v!==run||!authorized)return;
  choice=face;root.dataset.workbenchFace=face;
  button.removeAttribute('aria-busy');button.setAttribute('aria-label','切换字体，当前'+names[face]);button.title='当前：'+names[face];
  if(status)status.textContent='当前：'+names[face];
  if(save)try{localStorage.setItem(key,face);}catch{}
 }
 function sync() {
  const active=shell.dataset.authenticated==='true';
  if(active===authorized)return;
  authorized=active;button.hidden=!active;
  if(!active){++run;delete root.dataset.workbenchFace;button.removeAttribute('aria-busy');return;}
  void switchTo(choice);
  // Warm the second approved face on the private test connection, not the third restoration face.
  const alternative=choice==='chill'?'xihei':'chill';
  void request(alternative).catch(()=>{});
 }
 button.addEventListener('click',()=>{if(authorized)void switchTo(choice==='xihei'?'chill':'xihei',true);});
 restore?.addEventListener('click',()=>{if(authorized)void switchTo('ipa',true);});
 new MutationObserver(sync).observe(shell,{attributes:true,attributeFilter:['data-authenticated']});
 sync();
})();
