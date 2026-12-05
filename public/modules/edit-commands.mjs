/** Private graph candidates shared by pointer and keyboard entry points.
 * Callers still validate/render/commit through the document transaction path.
 * These helpers never commit, select entities, or mutate the input graph.
 */
import {cloneData} from './document.mjs';
import {atAtom,onEdge,isolatedRing} from './placement.mjs';
import {setBondKind} from './bond-edit.mjs';

const BOND_KINDS=new Set(['1','2','3','wedge','dash']);
const RING_TYPES=new Set(['3','4','5','6','7','8','benzene']);
function finite(value,label){if(typeof value!=='number'||!Number.isFinite(value))throw new Error(`${label} must be finite.`);return value;}
function position(value,label='Position'){
  if(!value||typeof value!=='object')throw new Error(`${label} is required.`);
  return {x:finite(value.x,`${label} x`),y:finite(value.y,`${label} y`)};
}
function symbol(value){if(typeof value!=='string'||!/^[A-Z][a-z]?$/.test(value))throw new Error('Invalid chemical element.');return value;}
function kind(value){if(!BOND_KINDS.has(value))throw new Error('Unsupported bond tool.');return value;}
function candidate(input){
  const graph=cloneData(input);
  if(!graph||!Array.isArray(graph.atoms)||!Array.isArray(graph.bonds))throw new Error('Invalid chemical graph.');
  return graph;
}
function atomById(graph,id){const atom=graph.atoms.find(a=>a.id===id);if(!atom)throw new Error('The targeted atom no longer exists.');return atom;}
function bondById(graph,id){const bond=graph.bonds.find(b=>b.id===id);if(!bond)throw new Error('The targeted bond no longer exists.');return bond;}
function result(input,graph,details={}){
  return {graph,changed:JSON.stringify(input)!==JSON.stringify(graph),reason:null,createdAtomIds:[],createdBondIds:[],...details};
}
function identityFactory(graph,makeId){
  const used=new Set([...graph.atoms,...graph.bonds].map(item=>item.id));
  return prefix=>{
    if(typeof makeId!=='function')throw new Error('An identity generator is required for new entities.');
    const id=makeId(prefix);
    if(typeof id!=='string'||!id.length||id.length>80||used.has(id))throw new Error('The new entity requires a unique valid identifier.');
    used.add(id);return id;
  };
}
function atomRecord(point,element,id){
  const p=position(point);
  return {id,symbol:element,x:p.x,y:p.y,charge:0,isotope:0,explicitHs:0,noImplicit:false,aromatic:false,chiralTag:0,radicals:0,mapNum:0};
}
function bondRecord(begin,end,value,id){
  kind(value);
  return {id,begin,end,order:['wedge','dash'].includes(value)?1:Number(value),direction:value==='wedge'?1:value==='dash'?2:0,stereo:0,stereoAtoms:[]};
}
function touchStereo(graph,ids){
  const touched=new Set(ids);
  for(const atom of graph.atoms)if(touched.has(atom.id))atom.chiralTag=0;
}
function selectedIds(graph,ids,entity){
  if(!Array.isArray(ids))throw new Error('Selected entity identifiers must be an array.');
  const unique=[...new Set(ids)];
  for(const id of unique)(entity==='atom'?atomById:bondById)(graph,id);
  return unique;
}

export function editAtom(input,{atomId=null,position:point,symbol:element='C',makeId}={}){
  const graph=candidate(input);symbol(element);
  if(atomId!==null){
    const atom=atomById(graph,atomId);
    // Match the atom pointer tool: identity, coordinates, charge, isotope,
    // mapping and existing chiral tag are preserved for backend validation.
    Object.assign(atom,{symbol:element,explicitHs:0,noImplicit:false,aromatic:false,radicals:0});
    return result(input,graph,{atomId});
  }
  const p=position(point),id=identityFactory(graph,makeId)('a');
  graph.atoms.push(atomRecord(p,element,id));
  return result(input,graph,{atomId:id,createdAtomIds:[id]});
}

export function createBond(input,{startAtomId=null,startPosition,endAtomId=null,endPosition,endSymbol='C',kind:value='1',freeAngle=false,makeId}={}){
  const graph=candidate(input);kind(value);symbol(endSymbol);
  if(typeof freeAngle!=='boolean')throw new Error('The free-angle choice must be boolean.');
  const start=startAtomId!==null?atomById(graph,startAtomId):position(startPosition,'Bond start');
  const end=endAtomId!==null?atomById(graph,endAtomId):position(endPosition,'Bond end');
  if(startAtomId!==null&&endAtomId===startAtomId)return result(input,graph,{reason:'same-atom',atomId:endAtomId});
  if(startAtomId!==null&&endAtomId!==null){
    const existing=graph.bonds.find(b=>(b.begin===startAtomId&&b.end===endAtomId)||(b.end===startAtomId&&b.begin===endAtomId));
    if(existing)return result(input,graph,{reason:'already-bonded',atomId:endAtomId,bondId:existing.id});
  }
  const make=identityFactory(graph,makeId),createdAtomIds=[];
  let first=startAtomId,second=endAtomId;
  if(first===null){first=make('a');graph.atoms.push(atomRecord(start,'C',first));createdAtomIds.push(first);}
  if(second===null){
    const dx=end.x-start.x,dy=end.y-start.y,length=Math.hypot(dx,dy);
    let angle=length<.15?Math.PI/6:Math.atan2(dy,dx);
    if(!freeAngle)angle=Math.round(angle/(Math.PI/6))*Math.PI/6;
    const distance=freeAngle?Math.max(.6,length):1.5;
    const point={x:start.x+distance*Math.cos(angle),y:start.y+distance*Math.sin(angle)};
    position(point,'Bond endpoint');second=make('a');
    graph.atoms.push(atomRecord(point,endSymbol,second));createdAtomIds.push(second);
  }
  const bondId=make('b');
  touchStereo(graph,[first,second]);graph.bonds.push(bondRecord(first,second,value,bondId));
  return result(input,graph,{atomId:second,bondId,createdAtomIds,createdBondIds:[bondId]});
}

export function extendAtom(input,{atomId,kind='1',mirror=false,makeId}={}){
  const [,endPosition]=atAtom(input,atomId,{mirror});
  // The solved ray is already exact. Never apply manual drag snapping here.
  return createBond(input,{startAtomId:atomId,endPosition,kind,freeAngle:true,makeId});
}

export function editBond(input,{bondId,kind:value='1'}={}){
  const graph=candidate(input);setBondKind(graph,bondId,value);
  return result(input,graph,{bondId});
}

export function placeRing(input,{position:point,atomId=null,bondId=null,type='benzene',mirror=false,makeId}={}){
  const graph=candidate(input);
  if(!RING_TYPES.has(type))throw new Error('Unsupported ring type.');
  const n=type==='benzene'?6:Number(type),aromatic=type==='benzene';
  const anchor=atomId!==null?atomById(graph,atomId):null;
  const existingBond=bondId!==null&&!anchor?bondById(graph,bondId):null;
  const points=anchor?atAtom(graph,atomId,{n,mirror}):
    existingBond?onEdge(graph,existingBond,n,{mirror,sidePoint:point&&position(point)}):
    isolatedRing(n,position(point,'Ring position'));
  const make=identityFactory(graph,makeId),createdAtomIds=[],createdBondIds=[];
  const vertices=points.map((p,i)=>{
    if(i<(existingBond?2:anchor?1:0))return p;
    const atom=atomRecord(p,'C',make('a'));
    graph.atoms.push(atom);createdAtomIds.push(atom.id);return atom;
  });
  for(let i=0;i<n;i++){
    if(existingBond&&i===0)continue;
    const order=aromatic?((i+(existingBond?.order===2?1:0))%2===0?1:2):1;
    const id=make('b');graph.bonds.push(bondRecord(vertices[i].id,vertices[(i+1)%n].id,String(order),id));createdBondIds.push(id);
  }
  touchStereo(graph,vertices.map(a=>a.id));
  return result(input,graph,{atomId:anchor?.id??createdAtomIds[0],bondId:existingBond?.id??createdBondIds[0],createdAtomIds,createdBondIds});
}

export function deleteEntities(input,{atomIds=[],bondIds=[]}={}){
  const graph=candidate(input),removed=new Set(selectedIds(graph,atomIds,'atom')),bids=new Set(selectedIds(graph,bondIds,'bond'));
  const deletedBonds=graph.bonds.filter(b=>removed.has(b.begin)||removed.has(b.end)||bids.has(b.id));
  const touched=deletedBonds.flatMap(b=>[b.begin,b.end]),disconnected=new Map();
  for(const {begin,end} of deletedBonds)for(const [a,b] of [[begin,end],[end,begin]]){
    if(!disconnected.has(a))disconnected.set(a,new Set());
    disconnected.get(a).add(b);
  }
  graph.atoms=graph.atoms.filter(a=>!removed.has(a.id));
  graph.bonds=graph.bonds.filter(b=>!removed.has(b.begin)&&!removed.has(b.end)&&!bids.has(b.id));
  touchStereo(graph,touched);
  for(const bond of graph.bonds){
    const refs=bond.stereoAtoms;
    // Reference atoms must remain bonded to the corresponding begin/end atom.
    // Removing only that edge invalidates E/Z just as removing the atom does.
    // Never choose a replacement reference or reset an unaffected stereocenter.
    if(refs?.some(id=>removed.has(id))||refs?.length===2&&
      (disconnected.get(bond.begin)?.has(refs[0])||disconnected.get(bond.end)?.has(refs[1]))){
      bond.stereo=0;bond.stereoAtoms=[];
    }
  }
  return result(input,graph);
}

export function translateAtoms(input,{atomIds=[],dx=0,dy=0}={}){
  const graph=candidate(input),selected=new Set(selectedIds(graph,atomIds,'atom'));
  finite(dx,'Horizontal displacement');finite(dy,'Vertical displacement');
  for(const atom of graph.atoms)if(selected.has(atom.id)){
    atom.x=finite(atom.x+dx,'Translated x');atom.y=finite(atom.y+dy,'Translated y');
  }
  return result(input,graph);
}
