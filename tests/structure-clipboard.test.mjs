import assert from 'node:assert/strict';
import test from 'node:test';
import {copyStructure,readStructure} from '../public/modules/structure-clipboard.mjs';
import {insertFragment,assertFragmentInterchange} from '../public/modules/fragments.mjs';

const atom=(id,x,fields={})=>({id,x,y:x/2,symbol:'C',...fields});
const bond=(begin,end,fields={})=>({id:begin+'-'+end,begin,end,order:1,...fields});
const graph={
  atoms:[atom('a',0,{isotope:13}),atom('b',1,{chiralTag:0}),atom('c',2),atom('d',3),
    atom('e',5,{symbol:'N',charge:1,explicitHs:3,noImplicit:true,mapNum:7})],
  bonds:[bond('a','b'),bond('b','c',{order:2,stereo:3,stereoAtoms:['a','d']}),bond('c','d')]
};
const copy=(atoms,bonds=[])=>copyStructure(graph,{atoms,bonds});

test('copies the induced subgraph, including disconnected selections and bond-only endpoints',()=>{
  const before=structuredClone(graph);
  assert.deepEqual(readStructure(copy(['a','b','e']).text).atoms,[graph.atoms[0],graph.atoms[1],graph.atoms[4]]);
  assert.deepEqual(readStructure(copy(['a','b','e']).text).bonds,[graph.bonds[0]]);
  assert.deepEqual(readStructure(copy([],['a-b']).text).atoms,graph.atoms.slice(0,2));
  assert.throws(()=>copy([]));
  assert.throws(()=>copy(['missing']));
  assert.deepEqual(graph,before);
});

test('cuts clear only affected stereochemistry and report the loss',()=>{
  const partial=copy(['b','c','d']);
  assert.equal(partial.omittedStereo,true);
  assert.deepEqual(readStructure(partial.text).bonds[0].stereoAtoms,[]);
  assert.equal(readStructure(partial.text).bonds[0].stereo,0);
  const tetra={atoms:['n','a','b','c','d','e'].map((id,i)=>atom(id,i,id==='n'?{chiralTag:1}:{})),
    bonds:[bond('n','a',{direction:1}),bond('n','b'),bond('n','c'),bond('n','d'),bond('b','e')]};
  const cut=ids=>copyStructure(tetra,{atoms:ids,bonds:[]});
  const affected=cut(['n','a','b','c']);
  assert.equal(affected.omittedStereo,true);
  assert.equal(readStructure(affected.text).atoms[0].chiralTag,0);
  assert.equal(readStructure(affected.text).bonds[0].direction,0);
  const intact=cut(['n','a','b','c','d']);
  assert.equal(intact.omittedStereo,false);
  assert.equal(readStructure(intact.text).bonds[0].direction,1);
});

test('all nonempty subsets round-trip deterministically with fresh IDs and translated coordinates',()=>{
  let serial=0;
  for(let mask=1;mask<32;mask++){
    const ids=graph.atoms.filter((_,i)=>mask&(1<<i)).map(a=>a.id);
    const encoded=copy(ids);
    assert.equal(encoded.text,copy([...ids].reverse()).text);
    const source=readStructure(encoded.text);
    assert.deepEqual(source.atoms.map(a=>a.id),ids);
    const added=insertFragment(graph,source,prefix=>prefix+(++serial));
    const remap=id=>added.createdAtomIds[ids.indexOf(id)];
    const pasted=added.graph.atoms.slice(graph.atoms.length);
    const dx=pasted[0].x-source.atoms[0].x,dy=pasted[0].y-source.atoms[0].y;
    assert.deepEqual(pasted,source.atoms.map(a=>({...a,id:remap(a.id),x:a.x+dx,y:a.y+dy})));
    assert(Math.min(...pasted.map(a=>a.x))>5);
    assert.deepEqual(added.graph.bonds.slice(graph.bonds.length),source.bonds.map((b,i)=>({
      ...b,id:added.createdBondIds[i],begin:remap(b.begin),end:remap(b.end),
      ...(b.stereoAtoms?{stereoAtoms:b.stereoAtoms.map(remap)}:{})
    })));
    if(mask===31)assert.deepEqual(source,graph);
  }
});

test('rejects untrusted input before insertion',()=>{
  const record={schema:'nivram/1',graph};
  for(const text of ['', '{', ' '.repeat(1048577),'{"schema":"old",'+JSON.stringify(record).slice(1),JSON.stringify({...record,schema:'nivram/2'}),
    JSON.stringify({...record,extra:true}),JSON.stringify({schema:record.schema,graph:{atoms:[],bonds:[]}}),
    ...[['d','a'],['a','a'],['missing','d'],[],['b','c']].map(stereoAtoms=>JSON.stringify({
      ...record,graph:{...graph,bonds:[graph.bonds[0],{...graph.bonds[1],stereoAtoms},graph.bonds[2]]}
    }))])assert.throws(()=>readStructure(text));
});

test('pointer placement centers all components together and rejects invalid or out-of-range targets',()=>{
  let serial=0;
  const paste=(source,target)=>insertFragment(graph,source,p=>p+(++serial),{clipboard:true,target}).graph.atoms.slice(5);
  const target={x:-8.25,y:2.75};
  const placed=paste(graph,target);
  assert.deepEqual(placed.map(a=>[a.x,a.y]),graph.atoms.map(a=>[a.x-10.75,a.y+1.5]));
  const [single]=paste({atoms:[graph.atoms[0]],bonds:[]},target);
  assert.deepEqual({x:single.x,y:single.y},target);
  for(const invalid of [{x:NaN,y:3},{x:0},{x:9999,y:0}])assert.throws(()=>paste(graph,invalid));
});

test('without a pointer clipboard placement keeps an empty destination origin and finds room near the coordinate limit',()=>{
  let serial=0;
  const paste=atoms=>insertFragment({atoms,bonds:[]},graph,prefix=>prefix+(++serial),{clipboard:true});
  assert.deepEqual(paste([]).graph.atoms.map(a=>[a.x,a.y]),graph.atoms.map(a=>[a.x,a.y]));
  assert(Math.max(...paste([atom('edge',9999)]).graph.atoms.slice(1).map(a=>a.x))<9999);
  assert.throws(()=>paste([atom('lo',-10000,{y:-10000}),atom('hi',10000,{y:10000})]),/No room/);
});

test('MOL copy allows regenerated IDs and rejects coordinate or annotation loss',()=>{
  let id=0;
  const remapped=insertFragment({atoms:[],bonds:[]},graph,prefix=>prefix+(++id)).graph;
  remapped.atoms.forEach((a,i)=>{a.x=graph.atoms[i].x;a.y=graph.atoms[i].y;});
  assertFragmentInterchange(graph,remapped);
  for(const change of [g=>g.atoms[0].x+=.000001,g=>g.atoms[0].isotope=0,
    g=>g.atoms[4].explicitHs=0,g=>g.bonds[1].stereoAtoms.reverse()]){
    const altered=structuredClone(remapped);
    change(altered);
    assert.throws(()=>assertFragmentInterchange(graph,altered),/MOL would change/);
  }
});
