// Reuse the validated candidate's actual paths, including trimmed ends,
// wedges, label outlines and multiple-bond offsets. Only the ink changes.
export function drawGhost(layer,scene,candidate,sharedBond,prepared){
  const doc=layer.ownerDocument,ns='http://www.w3.org/2000/svg';
  const t=scene.transform,u=prepared.scene.transform;
  const sx=t.xScale/u.xScale,sy=t.yScale/u.yScale;
  const matrix='matrix('+[sx,0,0,sy,t.x0-sx*u.x0,t.y0-sy*u.y0].join(' ')+')';
  const points=new Map(candidate.graph.atoms.map(a=>[a.id,
    {x:t.x0+t.xScale*a.x,y:t.y0+t.yScale*a.y}]));
  const ids=new Set(candidate.createdBondIds),atoms=new Set(candidate.createdAtomIds);
  const groups=new Map(),fragment=doc.createDocumentFragment();
  for(const [i,b] of candidate.graph.bonds.entries()){
    if(!ids.has(b.id)&&b.id!==sharedBond)continue;
    const a=points.get(b.begin),c=points.get(b.end);
    const g=doc.createElementNS(ns,'g');
    for(const [k,v] of Object.entries({x1:a.x,y1:a.y,x2:c.x,y2:c.y,order:b.order,shared:b.id===sharedBond}))g.dataset[k]=String(v);
    fragment.append(g);
    if(b.id!==sharedBond)groups.set('bond-'+i,g);
  }
  const labels=new Set(candidate.graph.atoms.flatMap((a,i)=>atoms.has(a.id)?['atom-'+i]:[]));
  for(const source of prepared.fragment.querySelectorAll('path')){
    const classes=[...source.classList],bond=classes.find(c=>c.startsWith('bond-'));
    const target=bond?groups.get(bond):classes.some(c=>labels.has(c))?fragment:null;
    if(!target)continue;
    const path=source.cloneNode(false);
    path.removeAttribute('class');path.removeAttribute('id');
    path.setAttribute('transform',matrix+' '+(path.getAttribute('transform')||''));
    for(const prop of ['fill','stroke']){
      const paint=path.style.getPropertyValue(prop)||path.getAttribute(prop)||(prop==='fill'?'black':'none');
      path.style.setProperty(prop,paint==='none'?'none':'currentColor');
    }
    target.append(path);
  }
  if([...groups.values()].some(group=>!group.childElementCount))
    throw new Error('No visible preview for this placement. Try a different anchor.');
  layer.replaceChildren(fragment);
}

// At most one pending chemistry check. Never install its response, write
// history, or allocate persistent IDs. Superseded jobs cannot repaint.
export function createPreview({layer,hint,describe,build,check,paint}){
  let frame=0,timer=0,active=null,controller=null,originalHint=null;
  function reset(){
    clearTimeout(timer);controller?.abort();controller=null;active=null;
    layer.replaceChildren();
    if(originalHint!==null){hint.textContent=originalHint;originalHint=null;}
  }
  function clear(){cancelAnimationFrame(frame);frame=0;reset();}
  function reject(message){
    originalHint=hint.textContent;hint.textContent=message;
  }
  function update(){
    frame=0;
    const spec=describe(),key=spec&&JSON.stringify(spec);
    if(key===active)return;
    reset();
    if(!spec)return;
    active=key;
    const ticket=controller=new AbortController();
    timer=setTimeout(async()=>{
      try{
        const candidate=build(spec);
        const prepared=await check(candidate,ticket.signal);
        if(!ticket.signal.aborted&&key===JSON.stringify(describe()))paint(candidate,spec,prepared);
      }catch(error){
        if(!ticket.signal.aborted&&key===JSON.stringify(describe()))reject(error.message);
      }
    },55);
  }
  return {clear,schedule(){if(!frame)frame=requestAnimationFrame(update);}};
}
