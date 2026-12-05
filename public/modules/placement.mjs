// Graph coordinates are y-up. A positive visual clockwise turn subtracts
// radians here, before the editor maps graph y to downward-positive SVG y.
const TAU=2*Math.PI, EPS=1e-9, length=1.5;
const wrap=a=>(a%TAU+TAU)%TAU;
const angle=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const distance=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);
const step=(p,a,d)=>({x:p.x+d*Math.cos(a),y:p.y+d*Math.sin(a)});
const cross=(a,b,p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const near=(a,b)=>Math.abs(a-b)<EPS;

function pointDistance(p,a,b){
  const x=b.x-a.x,y=b.y-a.y;
  const t=Math.min(1,Math.max(0,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);
}

function inside(p,polygon){
  // All supported templates are convex. Boundary contacts are checked separately.
  const signs=polygon.map((a,i)=>cross(a,polygon[(i+1)%polygon.length],p));
  return signs.every(s=>s>EPS)||signs.every(s=>s< -EPS);
}

function context(graph){
  const atoms=new Map(graph.atoms.map(a=>[a.id,a]));
  const edges=graph.bonds.map(b=>[atoms.get(b.begin),atoms.get(b.end)]);
  if(edges.some(([a,b])=>!a||!b))throw new Error('A bond endpoint is missing.');
  return {atoms,edges};
}

// Only test the new geometry. Do not reject unrelated pre-existing overlaps.
// Share exact endpoint objects, never infer a connection from close coordinates.
function clearance({atoms,edges},points,shared){
  const ring=points.length>2, size=distance(points[0],points[1]);
  if(!(size>EPS))return -1;
  let room=Infinity;
  for(const p of atoms.values()){
    if(points.slice(0,shared).includes(p))continue;
    if(ring&&inside(p,points))return -1;
    for(let i=shared;i<points.length;i++)if(distance(p,points[i])<size*.32)return -1;
  }
  for(let i=shared-1;i<(ring?points.length:1);i++){
    const a=points[i],b=points[(i+1)%points.length];
    for(const p of atoms.values())if(p!==a&&p!==b)room=Math.min(room,pointDistance(p,a,b));
    for(const [c,d] of edges){
      if(a!==c&&a!==d&&b!==c&&b!==d&&
         cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return -1;
      if(a!==c&&a!==d)room=Math.min(room,pointDistance(a,c,d));
      if(b!==c&&b!==d)room=Math.min(room,pointDistance(b,c,d));
    }
  }
  return room<size*.16?-1:room/size;
}

function polygon(anchor,first,n,turn,size=length,second=null){
  const points=[anchor,second??step(anchor,first,size)];
  for(let i=1;i<n-1;i++)points.push(step(points[i],first+turn*i*TAU/n,size));
  return points;
}

function choose(options,mirror){
  // Alternatives are ordered clockwise from a stable, graph-relative reference.
  const valid=options.filter(o=>o.room>=0);
  if(!valid.length)throw new Error('No clear placement here. Try another anchor or draw manually.');
  const width=Math.max(...valid.map(o=>o.width));
  const widest=valid.filter(o=>near(o.width,width));
  const best=Math.max(...widest.map(o=>o.room));
  const tied=widest.filter(o=>o.room===best||near(o.room,best));
  if(mirror&&tied.length===1){
    const equivalent=options.filter(o=>near(o.width,width));
    if(equivalent.length>1){
      const other=equivalent.findLast(o=>o!==tied[0]);
      if(other.room<0)throw new Error('Mirrored placement is blocked. Release Shift or choose another anchor.');
      return other.points;
    }
  }
  return (mirror?tied.at(-1):tied[0]).points;
}

function chooseSide(ctx,pair,shared,mirror,preferFirst=false){
  const room=pair.map(p=>clearance(ctx,p,shared));
  const preferred=(preferFirst&&room[0]>=0)?0:room[1]>room[0]+EPS?1:0;
  const index=mirror?1-preferred:preferred;
  if(room[index]<0)throw new Error(mirror?'Mirrored placement is blocked. Release Shift or choose another anchor.':'No clear placement here. Try another anchor.');
  return pair[index];
}

export function atAtom(graph,id,{n=0,mirror=false}={}){
  const ctx=context(graph),a=ctx.atoms.get(id);
  if(!a)throw new Error('The targeted atom no longer exists.');
  const rays=[];
  for(const [p,q] of ctx.edges){
    const other=p===a?q:q===a?p:null;
    if(!other)continue;
    if(distance(a,other)<EPS)throw new Error('Separate coincident bonded atoms before placing here.');
    rays.push(angle(a,other));
  }
  // Use the first incident bond as angular origin, independent of the world seam.
  const origin=rays[0]??0;
  const sorted=rays.map(r=>wrap(origin-r)).sort((x,y)=>x-y);
  const directions=sorted.filter((r,i)=>!i||(!near(r,sorted[i-1])&&!near(r,TAU)));
  const interior=n?Math.PI-TAU/n:0;
  const centered=axis=>n?polygon(a,axis-interior/2,n,1):[a,step(a,axis,length)];
  if(!directions.length){
    if(n){
      const points=isolatedRing(n,a,true);
      if(clearance(ctx,points,1)<0)throw new Error('The ring would overlap the drawing.');
      return points;
    }
    const axis=ctx.edges.find(([p,q])=>distance(p,q)>EPS);
    const reference=axis?angle(...axis):0;
    return chooseSide(ctx,[centered(reference-Math.PI/6),centered(reference+Math.PI/6)],1,mirror);
  }
  if(directions.length===1&&n){
    const continuation=origin+Math.PI;
    // The first edge turns 60 degrees from the continuation. Walk back
    // across it, so a pentagon's second ray is 48 degrees the other way.
    return chooseSide(ctx,[1,-1].map(sign=>polygon(a,continuation-sign*Math.PI/3,n,sign)),1,mirror,true);
  }
  const options=[];
  for(let i=0;i<directions.length;i++){
    const start=directions[i],gap=(directions[i+1]??TAU)-start;
    if(gap<=interior+EPS)continue;
    const points=centered(origin-start-gap/2);
    options.push({points,width:gap-interior,room:clearance(ctx,points,1)});
  }
  return choose(options,mirror);
}

export function onEdge(graph,bond,n,{mirror=false,sidePoint=null}={}){
  const ctx=context(graph),a=ctx.atoms.get(bond.begin),b=ctx.atoms.get(bond.end);
  if(![1,2].includes(bond.order))throw new Error('Fuse rings to a single or double bond.');
  if(distance(a,b)<EPS)throw new Error('Cannot fuse to a zero-length bond.');
  const pair=[-1,1].map(turn=>polygon(a,angle(a,b),n,turn,distance(a,b),b));
  if(sidePoint){
    // The keyboard inspector explicitly requests left or right.
    const points=pair[cross(a,b,sidePoint)>=0?1:0];
    if(clearance(ctx,points,2)<0)throw new Error('The chosen side is blocked. Choose the other side.');
    return points;
  }
  return chooseSide(ctx,pair,2,mirror);
}

// Preserve the established unanchored orientations and vertex order.
export function isolatedRing(n,p,attached=false){
  const radius=length/(2*Math.sin(Math.PI/n));
  const offsets=Array.from({length:n},(_,i)=>{
    const theta=(n===6?7*Math.PI/6:Math.PI)+i*TAU/n;
    return {x:(n===5?-1:1)*radius*Math.cos(theta),y:radius*Math.sin(theta)};
  });
  let start=0;
  if(attached&&(n===5||n===6)){
    for(let i=1;i<n;i++)if(offsets[i].x<offsets[start].x-EPS||
      (near(offsets[i].x,offsets[start].x)&&offsets[i].y<offsets[start].y))start=i;
  }
  const center=!attached?p:n===5||n===6?{x:p.x-offsets[start].x,y:p.y-offsets[start].y}:{x:p.x+radius,y:p.y};
  return offsets.map((_,i)=>{
    const o=offsets[(start+i)%n];
    return attached&&!i?p:{x:center.x+o.x,y:center.y+o.y};
  });
}
