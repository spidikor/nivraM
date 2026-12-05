import test from 'node:test';
import assert from 'node:assert/strict';
import {extendAtom,placeRing} from '../public/modules/edit-commands.mjs';
import {atAtom} from '../public/modules/placement.mjs';
import {placementDigit,pickAtom} from '../public/modules/drawing-tools.mjs';

const rad=d=>d*Math.PI/180;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const pt=(id,d,r=1.5)=>({id,x:r*Math.cos(rad(d)),y:r*Math.sin(rad(d)),symbol:'C',chiralTag:0});
const edge=(begin,end,order=1)=>({id:begin+'-'+end,begin,end,order});
function fan(...angles){
  const atoms=[pt('a',0,0),...angles.map((d,i)=>pt('p'+i,d))];
  return {atoms,bonds:atoms.slice(1).map(p=>edge('a',p.id))};
}
function ids(){let i=0;return p=>p+(++i);}
function ray(a,b,degrees){
  near(b.x-a.x,1.5*Math.cos(rad(degrees)));
  near(b.y-a.y,1.5*Math.sin(rad(degrees)));
}
test('outward methyl follows every rotated pentagon and hexagon vertex, including the PNG apex',()=>{
  for(const n of [5,6])for(const rotation of [0,17,37,90,180,273]){
    const theta=i=>90+rotation+i*360/n;
    const atoms=Array.from({length:n},(_,i)=>pt('v'+i,theta(i),1.5/(2*Math.sin(Math.PI/n))));
    const bonds=atoms.map((a,i)=>edge(a.id,atoms[(i+1)%n].id));
    for(const [i,a] of atoms.entries())for(const mirror of [false,true]){
      const result=extendAtom({atoms,bonds},{atomId:a.id,mirror,makeId:ids()});
      ray(a,result.graph.atoms.at(-1),theta(i));
      assert.equal(result.graph.atoms.at(-1).symbol,'C');
      assert.equal(result.graph.bonds.at(-1).order,1);
      assert.equal(result.createdAtomIds.length,1);
    }
  }
});
test('uneven gaps, seam, duplicate directions and existing orders use actual rays',()=>{
  for(const rot of [0,37,241]){
    const g=fan(rot+350,rot+30,rot+100);
    g.bonds[1].order=2;
    for(const kind of ['1','2','3']){
      const r=extendAtom(g,{atomId:'a',kind,makeId:ids()});
      ray(g.atoms[0],r.graph.atoms.at(-1),rot+225);
      assert.equal(r.graph.bonds.at(-1).order,+kind);
    }
    const duplicate=fan(rot,rot,rot+90);
    ray(...atAtom(duplicate,'a'),rot+225);
    const tie=fan(rot,rot+180);
    ray(...atAtom(tie,'a'),rot-90);
    ray(...atAtom(tie,'a',{mirror:true}),rot+90);
  }
  ray(...atAtom(fan(23),'a'),203);
  ray(...atAtom(fan(),'a'),-30);
});
test('first ring edge is 60 degrees clockwise from continuation and Shift mirrors the entire outline',()=>{
  for(const rot of [0,37,235])for(const n of [5,6])for(const mirror of [false,true]){
    const g=fan(rot+180),s=mirror?-1:1;
    const r=placeRing(g,{atomId:'a',type:String(n),mirror,makeId:ids()});
    const points=[g.atoms[0],...r.graph.atoms.slice(2)];
    ray(points[0],points[1],rot-60*s);
    ray(points[0],points.at(-1),rot+(n===5?48:60)*s);
    points.forEach((a,i)=>{const b=points[(i+1)%n];near(Math.hypot(a.x-b.x,a.y-b.y),1.5);});
    assert.deepEqual(r.graph.atoms.slice(0,2),g.atoms);
  }
});
test('multi-neighbor ring centers in the widest gap, crowded and enclosed placements reject',()=>{
  const g=fan(0,90);
  const p=atAtom(g,'a',{n:5});
  ray(p[0],p[1],225-54);ray(p[0],p.at(-1),225+54);
  assert.throws(()=>atAtom(fan(0,90,180,270),'a',{n:6}),/clear/);
  const one=fan(180);one.atoms.push({id:'inside',x:1.5,y:0});
  assert.throws(()=>atAtom(one,'a',{n:6}),/clear/);
  const blocked=fan(180);blocked.atoms.push(pt('occupied',0));
  assert.throws(()=>atAtom(blocked,'a'),/clear/);
});
test('fusion keeps exact edge scale, endpoints, and ordered alternation, with no fallback for blocked Shift',()=>{
  for(const order of [1,2])for(const type of ['5','6','benzene'])for(const reverse of [false,true]){
    const g=fan(0);g.atoms[1].x=2.17;g.bonds[0]=reverse?edge('p0','a',order):edge('a','p0',order);
    const fuse=mirror=>placeRing(g,{bondId:g.bonds[0].id,type,mirror,makeId:ids()}).graph;
    for(const mirror of [false,true]){
      const r=fuse(mirror);
      assert.deepEqual(r.bonds[0],g.bonds[0]);assert.deepEqual(r.atoms.slice(0,2),g.atoms);
      assert.equal(Math.sign(r.atoms[2].y),reverse!==mirror?1:-1);
      if(type==='benzene')assert.deepEqual(r.bonds.map(b=>b.order),[order,3-order,order,3-order,order,3-order]);
    }
    g.atoms.push({...fuse(false).atoms[2],id:'occupied'});
    assert.equal(Math.sign(fuse(false).atoms[3].y),reverse?-1:1);
    assert.throws(()=>fuse(true),/Mirrored/);
  }
});
test('placement never steals PR 7 charge keys or navigation keypad events',()=>{
  for(const [key,code] of [['+','Digit1'],['-','Digit2'],['−','Digit3'],['=','Equal'],['Add','NumpadAdd'],['Subtract','NumpadSubtract'],['PageDown','Numpad3']]){
    assert.equal(placementDigit({key,code,shiftKey:true},true),null);
  }
  assert.equal(placementDigit({key:'!',code:'Digit1',shiftKey:true},true),'1');
  assert.equal(placementDigit({key:'!',code:'Digit1',shiftKey:true},false),null);
  assert.equal(placementDigit({key:'3',code:'Numpad3',shiftKey:true},false),'3');
});

test('blocked equivalent gap cannot silently reuse the default, and intersecting bonds obstruct placement',()=>{
  const tie=fan(0,180);
  tie.atoms.push(pt('blocked',90));
  ray(...atAtom(tie,'a'),-90);
  assert.throws(()=>atAtom(tie,'a',{mirror:true}),/Mirrored/);
  const crossing=fan(180);
  crossing.atoms.push({id:'u',x:.7,y:1},{id:'v',x:.7,y:-1});
  crossing.bonds.push(edge('u','v'));
  assert.throws(()=>atAtom(crossing,'a'),/clear/);
});
test('zero-length anchors reject without moving the source and isolated extensions follow a graph axis',()=>{
  const g=fan(0);g.atoms[1].x=0;
  const before=structuredClone(g);
  assert.throws(()=>atAtom(g,'a'),/coincident/);
  assert.throws(()=>placeRing(g,{bondId:g.bonds[0].id,type:'6',makeId:ids()}),/zero-length/);
  assert.deepEqual(g,before);
  const axis=fan(47);axis.atoms.push({id:'alone',x:10,y:10});
  ray(...atAtom(axis,'alone'),17);
  ray(...atAtom(axis,'alone',{mirror:true}),77);
  const single={atoms:[axis.atoms.at(-1)],bonds:[]};
  ray(...atAtom(single,'alone'),-30);
  ray(...atAtom(single,'alone',{mirror:true}),30);
});

test('stacked paste picks the selected copy across SVG roundoff without extending the hit radius',()=>{
  for(const scale of [0.25,1,1.25,8]){
    const a={id:'old',x:0,y:0},b={id:'paste',x:0.000006/scale,y:0};
    const pick=(atoms,x,ids=['paste'])=>pickAtom(atoms,{x:x/scale,y:0},new Set(ids),scale);
    for(const atoms of [[a,b],[b,a]]){
      assert.equal(pick(atoms,-0.75),'paste');
      assert.equal(pick(atoms,-0.75,[]),'old');
      assert.equal(pick(atoms,-13.999999),'old');
      assert.equal(pick(atoms,-14),null);
    }
    assert.equal(pick([a,{...b,x:0.02/scale}],0),'old');
  }
});
