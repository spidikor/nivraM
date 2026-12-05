const options={
  bond:[['1','Single'],['2','Double'],['3','Triple'],['wedge','Solid wedge'],['dash','Hashed wedge']],
  ring:[['benzene','Benzene'],...['6','5','3','4','7','8'].map(n=>[n,n+'-membered'])]
};

export function placementDigit(event,overBondToolAtom){
  const {key,code,shiftKey}=event;
  // A shifted digit can itself be a charge shortcut on some keyboard layouts.
  if(['+','-','−'].includes(key)||['NumpadAdd','NumpadSubtract'].includes(code)||
     (shiftKey&&key==='='&&code==='Equal'))return null;
  if(['1','2','3'].includes(key))return key;
  return overBondToolAtom&&shiftKey&&/^Digit[123]$/.test(code)?code.slice(-1):null;
}

export function pickAtom(positions,point,selected,scale){
  // SVG view transforms can separate repeated pastes by a few millionths
  // of a CSS pixel. Prefer the selected copy only for visually tied hits.
  let nearest=null,chosen=null,best=14,chosenDistance=14;
  for(const atom of positions){
    const distance=Math.hypot(point.x-atom.x,point.y-atom.y)*scale;
    if(distance<best){nearest=atom.id;best=distance;}
    if(distance<chosenDistance&&selected.has(atom.id)){
      chosen=atom.id;chosenDistance=distance;
    }
  }
  return chosen!==null&&chosenDistance-best<=0.001?chosen:nearest;
}

function icon(doc,tool,value){
  const ns='http://www.w3.org/2000/svg';
  const svg=doc.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  svg.setAttribute('width','23');svg.setAttribute('height','23');
  function path(d,fill='none'){
    const p=doc.createElementNS(ns,'path');
    for(const [k,v] of Object.entries({d,fill,stroke:'currentColor','stroke-width':'1.6','stroke-linejoin':'round'}))p.setAttribute(k,v);
    svg.append(p);
  }
  if(tool==='ring'){
    const n=value==='benzene'?6:Number(value);
    path(Array.from({length:n},(_,i)=>{
      const a=i*2*Math.PI/n-Math.PI/2;
      return (i?'L':'M')+(12+10*Math.cos(a))+' '+(12+10*Math.sin(a));
    }).join(' ')+'Z');
    if(value==='benzene')path('M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0');
  }else if(value==='wedge')path('M3 20L17 2L22 7Z','currentColor');
  else if(value==='dash'){
    for(let i=0;i<6;i++){
      const x=4+i*3,y=24-x,r=.3+i*.43;
      path('M'+(x-r)+' '+(y-r)+'L'+(x+r)+' '+(y+r));
    }
  }else for(let i=0;i<Number(value);i++){
    const d=(i-(Number(value)-1)/2)*3;
    path('M'+(4+d)+' '+(20+d)+'L'+(20+d)+' '+(4+d));
  }
  return svg;
}

export function mountDrawingTools(doc,activate){
  const win=doc.defaultView,buttons={},choice={bond:'1',ring:'benzene'};
  const menu=doc.createElement('div');
  menu.id='drawing-choices';menu.hidden=true;menu.setAttribute('role','menu');doc.body.append(menu);
  let open=null,press=null,ignoreClick=false;
  function refresh(tool){
    const button=buttons[tool],value=choice[tool],label=options[tool].find(([v])=>v===value)[1];
    const name=(tool==='bond'?'Bond':'Ring')+' tool, '+label;
    button.dataset.choice=value;
    button.setAttribute('aria-label',name);
    button.title=name+' ('+tool[0].toUpperCase()+'). Hold or press Down for choices.';
    button.querySelector('.tool-symbol').replaceChildren(icon(doc,tool,value));
  }
  function close(restore=false){
    if(!open)return;
    const button=buttons[open];open=null;menu.hidden=true;
    button.setAttribute('aria-expanded','false');
    if(restore)button.focus({preventScroll:true});
  }
  function select(tool,value){
    choice[tool]=value;refresh(tool);close(true);activate(tool);
  }
  function show(tool){
    close();open=tool;
    const trigger=buttons[tool];
    trigger.setAttribute('aria-expanded','true');
    menu.setAttribute('aria-label',tool==='bond'?'Bond choices':'Ring choices');
    menu.replaceChildren();
    for(const [value,label] of options[tool]){
      const b=doc.createElement('button');b.type='button';b.tabIndex=-1;
      b.setAttribute('role','menuitemradio');b.setAttribute('aria-checked',String(value===choice[tool]));
      b.append(icon(doc,tool,value),label);b.onclick=()=>select(tool,value);menu.append(b);
    }
    menu.hidden=false;
    const r=trigger.getBoundingClientRect();
    menu.style.left=Math.max(4,Math.min(r.right+4,win.innerWidth-menu.offsetWidth-4))+'px';
    menu.style.top=Math.max(4,Math.min(r.top,win.innerHeight-menu.offsetHeight-4))+'px';
    menu.querySelector('[aria-checked=true]').focus({preventScroll:true});
  }
  function end(cancel=false){
    if(!press)return;
    const {button,id,timer,held}=press;press=null;clearTimeout(timer);
    ignoreClick=cancel||held;
    if(button.hasPointerCapture(id))button.releasePointerCapture(id);
    if(cancel&&held)close();
  }
  for(const tool of Object.keys(options)){
    const b=buttons[tool]=doc.querySelector('[data-tool="'+tool+'"]');
    b.setAttribute('aria-haspopup','menu');b.setAttribute('aria-expanded','false');
    b.setAttribute('aria-controls',menu.id);refresh(tool);
    b.addEventListener('pointerdown',e=>{
      if(e.button!==0||!e.isPrimary)return;
      end(true);close();ignoreClick=false;
      b.setPointerCapture(e.pointerId);
      press={button:b,id:e.pointerId,x:e.clientX,y:e.clientY,held:false,
        timer:win.setTimeout(()=>{press.held=true;show(tool);},450)};
    });
    b.addEventListener('pointermove',e=>{
      if(press?.id===e.pointerId&&!press.held&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>6)end(true);
    });
    b.addEventListener('pointerup',e=>{if(press?.id===e.pointerId)end();});
    for(const event of ['pointercancel','lostpointercapture'])b.addEventListener(event,e=>{if(press?.id===e.pointerId)end(true);});
    b.addEventListener('contextmenu',e=>e.preventDefault());
    b.onclick=e=>{if(e.detail&&ignoreClick)return;close();activate(tool);};
    b.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();show(tool);}
    });
  }
  menu.addEventListener('keydown',e=>{
    if(e.key==='Tab'){close(true);return;}
    if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const items=[...menu.children],i=items.indexOf(doc.activeElement);
    const delta=['ArrowDown','ArrowRight'].includes(e.key)?1:-1;
    items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+delta+items.length)%items.length].focus();
  });
  doc.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&(open||press)){
      e.preventDefault();e.stopPropagation();
      const trigger=press?.button;end(true);close(true);trigger?.focus();
    }
  },true);
  doc.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))close();},true);
  doc.addEventListener('focusin',e=>{if(open&&!menu.contains(e.target)&&!buttons[open].contains(e.target))close();});
  for(const type of ['blur','resize'])win.addEventListener(type,()=>{end(true);close();});
  return {value:tool=>choice[tool],select,isOpen:()=>!!open,close:()=>{end(true);close();}};
}
