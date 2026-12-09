/* Preview only: visual enhancement of the existing navigation links. */
(() => {
  'use strict';
  const nav = document.getElementById('view-switch');
  if (!nav) return;
  const key = 'jso.preview.mobileGlass';
  let mode = new URL(location.href).searchParams.get('glass');
  try {
    if (mode === 'off' || mode === 'on') sessionStorage.setItem(key, mode);
    else mode = sessionStorage.getItem(key);
  } catch {}
  if (mode === 'off') return;
  const mobile = matchMedia('(max-width:720px)');
  const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const lens = document.createElement('span');
  lens.className = 'jso-mobile-lens';
  lens.setAttribute('aria-hidden', 'true');
  const glint = document.createElement('span');
  glint.className = 'jso-glass-glint';
  lens.append(glint);
  nav.prepend(lens);
  let previousTab, previousX, gleam;
  lessMotion.addEventListener('change', () => { if (lessMotion.matches) gleam?.cancel(); });
  let feather, signature = '';
  // An RGB displacement map: zero at the center, narrow bending band at the rim.
  function map(width, height) {
    const w = Math.ceil(width), h = Math.ceil(height);
    if (signature === w+'x'+h) return;
    const image = document.createElement('canvas');
    image.width = w; image.height = h;
    const ctx = image.getContext('2d');
    if (!ctx) return;
    if (!feather) {
      const ns = 'http://www.w3.org/2000/svg';
      const elem = (tag, attrs) => {
        const el=document.createElementNS(ns,tag);
        Object.entries(attrs).forEach(([k,v])=>el.setAttribute(k,v)); return el;
      };
      const svg=elem('svg',{class:'jso-mobile-filter','aria-hidden':'true',width:'0',height:'0'});
      const filter=elem('filter',{id:'jso-nav-rim',x:'0%',y:'0%',width:'100%',height:'100%','color-interpolation-filters':'sRGB'});
      feather=elem('feImage',{x:'0%',y:'0%',width:'100%',height:'100%',preserveAspectRatio:'none',result:'rimMap'});
      filter.append(feather,elem('feDisplacementMap',{in:'SourceGraphic',in2:'rimMap',scale:'13',xChannelSelector:'R',yChannelSelector:'G'}));
      svg.append(filter); document.body.append(svg);
    }
    const data = ctx.createImageData(w,h);
    const radius = Math.min(w,h)/2;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const u=x+.5-w/2, v=y+.5-h/2, a=Math.max(Math.abs(u)-w/2+radius,0), b=Math.max(Math.abs(v)-h/2+radius,0);
      const n=Math.hypot(a,b), d=radius-n, weight=d>=0&&d<9?Math.sin(Math.PI*d/9):0;
      const i=(y*w+x)*4, k=n?weight*110/n:0;
      data.data[i]=128+Math.sign(u)*a*k; data.data[i+1]=128+Math.sign(v)*b*k;
      data.data[i+2]=128; data.data[i+3]=255;
    }
    ctx.putImageData(data,0,0);
    feather.setAttribute('href',image.toDataURL());
    signature=w+'x'+h;
    nav.dataset.liquidRim='ready';
  }
  function position() {
    const selected=nav.querySelector('a[aria-current="page"]');
    if (!mobile.matches || !selected || nav.hidden) return;
    const a=selected.getBoundingClientRect(), b=nav.getBoundingClientRect();
    if (!a.width || !a.height) return;
    const w=Math.max(16,a.width-4), h=Math.max(16,a.height-4);
    const x = a.left-b.left-nav.clientLeft+2;
    lens.style.setProperty('--glass-x', x+'px');
    if (nav.dataset.liquidMotion === 'on' && previousTab && previousTab !== selected && !lessMotion.matches && glint.animate) {
      const direction = Math.sign(x-previousX);
      gleam?.cancel();
      if (direction) gleam = glint.animate([
        {opacity:0, transform:'translateX('+(-12*direction)+'px)'},
        {opacity:.64, transform:'translateX(0)',offset:.45},
        {opacity:0, transform:'translateX('+(8*direction)+'px)'}
      ],{duration:350,easing:'ease-out'});
    }
    previousTab=selected; previousX=x;
    lens.style.setProperty('--glass-y', (a.top-b.top-nav.clientTop+2)+'px');
    lens.style.setProperty('--glass-w',w+'px');
    lens.style.setProperty('--glass-h',h+'px');
    if (CSS.supports('backdrop-filter','url(#jso-nav-rim)')) {
      try { map(w,h); } catch { /* The readable CSS tint remains. */ }
    }
    if (!nav.hasAttribute('data-liquid')) {
      nav.dataset.liquid='on';
      requestAnimationFrame(()=>requestAnimationFrame(()=>{nav.dataset.liquidMotion='on';}));
    }
  }
  let frame=0;
  function schedule() { if(!frame) frame=requestAnimationFrame(()=>{frame=0;position();}); }
  new MutationObserver(schedule).observe(nav,{subtree:true,attributes:true,attributeFilter:['aria-current','hidden']});
  new ResizeObserver(schedule).observe(nav);
  mobile.addEventListener('change',schedule);
  schedule();
})();
