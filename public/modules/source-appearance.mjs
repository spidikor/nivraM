// Appearance is optional evidence. A document cannot issue its own verification handle.
const handles = new WeakMap();
const own = (o,k) => Object.hasOwn(o,k);
const keys = (v,allowed,required=allowed) => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype,null].includes(Object.getPrototypeOf(v)) ||
      Object.keys(v).some(k=>!allowed.includes(k)) || required.some(k=>!own(v,k))) throw Error('Unsupported or incomplete source appearance data.');
};
const need = (ok,reason) => { if (!ok) throw Error(reason); };
const clone = v => JSON.parse(JSON.stringify(v));
const stable = v => JSON.stringify(v,(_k,e)=>e&&typeof e==='object'&&!Array.isArray(e)?Object.fromEntries(Object.keys(e).sort().map(k=>[k,e[k]])):e);
const same = (a,b) => stable(a)===stable(b);
const finite = v=>typeof v==='number'&&Number.isFinite(v);
const label = s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\u0000-\u001f\u007f]/.test(s);
const identifier = s=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/.test(s);
const hash = s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const range = (v,a,b)=>finite(v)&&v>=a&&v<=b;
const point = (v,w,h)=>Array.isArray(v)&&v.length===2&&range(v[0],0,w)&&range(v[1],0,h);
const backgrounds = ['unknown','opaque-white','transparent','mixed-alpha','opaque-other'];
const opticalFields = ['id','role','bounds','producer','status','dependencies','atomId','bondId','baseline','origin','emSize','fontId','paint','segment','strokeWidth','lineCap','uncertaintyPx','confidence'];
const recordFields = ['version','revision','source','basis','observations','stale','authoredSource'];

function validateSource(s) {
  const fields=['sha256','width','height','crop','frameId','background','method','methodVersion'];
  keys(s,[...fields,'cropSha256'],fields);
  need(hash(s.sha256)&&(!own(s,'cropSha256')||hash(s.cropSha256)),'Invalid source digest.');
  need([s.width,s.height].every(n=>Number.isInteger(n)&&n>=1&&n<=16384),'Unsupported source dimensions.');
  need(Array.isArray(s.crop)&&s.crop.length===4&&s.crop.every(Number.isInteger),'Invalid source crop.');
  const [x,y,w,h]=s.crop;
  need(x>=0&&y>=0&&w>0&&h>0&&x+w<=s.width&&y+h<=s.height,'Crop extends outside the source.');
  need(typeof s.frameId==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(s.frameId)&&backgrounds.includes(s.background)&&label(s.method)&&label(s.methodVersion),'Invalid source frame or observation method.');
}
function sameFrame(a,b) {
  return a.sha256===b.sha256&&a.width===b.width&&a.height===b.height&&same(a.crop,b.crop)&&(!a.cropSha256||!b.cropSha256||a.cropSha256===b.cropSha256);
}
function tokens(g) {
  return new Set(['coverage','style','source',...g.atoms.map(a=>'atom:'+a.id),...g.bonds.map(b=>'bond:'+b.id)]);
}
function validateObservation(o,s,basisTokens,ids) {
  keys(o,opticalFields,['id','role','bounds','producer','status','dependencies']);
  need(identifier(o.id)&&!ids.has(o.id),'Duplicate or invalid observation ID.'); ids.add(o.id);
  need(['region','element','charge','bond'].includes(o.role)&&['observed','bound','unverified'].includes(o.status)&&label(o.producer),'Invalid observed role or provenance.');
  const [, ,w,h]=s.crop, b=o.bounds;
  need(Array.isArray(b)&&b.length===4&&point(b.slice(0,2),w,h)&&point(b.slice(2),w,h)&&b[0]<b[2]&&b[1]<b[3],'Invalid source observation bounds.');
  need(Array.isArray(o.dependencies)&&o.dependencies.length<=64&&new Set(o.dependencies).size===o.dependencies.length&&o.dependencies.every(k=>basisTokens.has(k)),'Invalid appearance dependencies.');
  const atom=o.atomId!=null,bond=o.bondId!=null;
  need(!(atom&&bond)&&(!atom||basisTokens.has('atom:'+o.atomId))&&(!bond||basisTokens.has('bond:'+o.bondId)),'Unknown appearance target.');
  need((!atom||typeof o.atomId==='string')&&(!bond||typeof o.bondId==='string'),'Invalid target ID type.');
  if(o.status==='bound'){
    need(o.role!=='region'&&(o.role==='bond'?bond:atom),'Bound evidence is missing its graph target.');
    need(o.dependencies.includes(atom?'atom:'+o.atomId:'bond:'+o.bondId),'Bound observation is missing its target dependency.');
  }
  need(o.origin==null||point(o.origin,w,h),'Invalid authored origin.');
  need(o.baseline==null||range(o.baseline,0,h),'Invalid authored baseline.');
  need(o.emSize==null||range(o.emSize,0.01,16384),'Invalid source em size.');
  need(o.fontId==null||label(o.fontId),'Invalid source font identity.');
  need(o.paint==null||(typeof o.paint==='string'&&/^#[0-9A-Fa-f]{6}$/.test(o.paint)),'Invalid source paint.');
  need(o.uncertaintyPx==null||range(o.uncertaintyPx,0,16384),'Invalid measurement uncertainty.');
  if(o.confidence!=null){ keys(o.confidence,['definition','value']);need(label(o.confidence.definition)&&finite(o.confidence.value),'Invalid confidence definition or value.'); }
  need(o.segment==null||(Array.isArray(o.segment)&&o.segment.length===4&&point(o.segment.slice(0,2),w,h)&&point(o.segment.slice(2),w,h)&&!same(o.segment.slice(0,2),o.segment.slice(2))),'Invalid authored bond segment.');
  need(o.strokeWidth==null||range(o.strokeWidth,0.01,16384),'Invalid authored stroke width.');
  need(o.lineCap==null||o.lineCap==='butt','Unsupported bond cap.');
  need(o.role==='bond'||[o.segment,o.strokeWidth,o.lineCap].every(v=>v==null),'Unexpected bond data on glyph or region.');
}
export function validateAppearanceRecord(r) {
  keys(r,recordFields,recordFields.filter(k=>k!=='authoredSource'));
  need(r.version===1&&Number.isSafeInteger(r.revision)&&r.revision>=0,'Unsupported appearance version or revision. Original evidence is retained in its file.');
  validateSource(r.source);keys(r.basis,['graph','style']);
  const available=tokens(r.basis.graph), ids=new Set();
  need(Array.isArray(r.observations)&&r.observations.length<=2048,'Too many source observations.');
  for(const o of r.observations)validateObservation(o,r.source,available,ids);
  need(Array.isArray(r.stale)&&r.stale.length<=available.size&&new Set(r.stale).size===r.stale.length&&r.stale.every(k=>available.has(k)),'Invalid stale appearance dependencies.');
  if(own(r,'authoredSource')){validateSource(r.authoredSource);need(sameFrame(r.source,r.authoredSource)&&(!['opaque-white','transparent'].includes(r.source.background)||r.source.background===r.authoredSource.background),'Authored evidence refers to a different source or background.');}
  return r;
}
// Keep invalidations bounded by the identities in the immutable acquisition.
function changedDependencies(before,after,basis) {
  const dirty=new Set(),allowed=tokens(basis.graph);
  const add=t=>{if(allowed.has(t))dirty.add(t);};
  if(!same(before.style,after.style))add('style');
  for(const [kind,plural] of [['atom','atoms'],['bond','bonds']]){
    const left=new Map(before.graph[plural].map(e=>[e.id,e]));
    const right=new Map(after.graph[plural].map(e=>[e.id,e]));
    for(const k of new Set([...left.keys(),...right.keys()])){
      const a=left.get(k), b=right.get(k);
      if(!a||!b)add('coverage');
      if(a&&b&&same(a,b))continue;
      add(kind+':'+k);
      if(kind==='bond')for(const edge of [a,b].filter(Boolean)){add('atom:'+edge.begin);add('atom:'+edge.end);}
    }
  }
  for(const edge of [...before.graph.bonds,...after.graph.bonds]){
    if(dirty.has('atom:'+edge.begin)||dirty.has('atom:'+edge.end))add('bond:'+edge.id);
  }
  return [...dirty];
}
export function reconcileAppearance(project,previous=null) {
  if(project.schema!=='nivram/2'){
    need(!previous?.sourceAppearance,'An edit cannot discard the original source evidence. Use a separate legacy copy.');
    return project;
  }
  const r=project.sourceAppearance;
  validateAppearanceRecord(r);
  const old=previous?.sourceAppearance;
  if(old){
    need(same(old.basis,r.basis)&&same(old.source,r.source),'An edit cannot replace the original source or its acquisition graph.');
    need(!old.authoredSource||same(old.authoredSource,r.authoredSource),'An edit cannot replace the authored evidence source.');
    const incoming=new Map(r.observations.map(o=>[o.id,o]));
    need(old.observations.every(o=>incoming.has(o.id)&&same(o,incoming.get(o.id))),'An edit cannot remove or rewrite original source observations.');
  }
  const continuing=Boolean(old);
  const deltas=changedDependencies(r.basis,project,r.basis);
  const edit=continuing&&(!same(previous.graph,project.graph)||!same(previous.style,project.style));
  const stale=new Set([...r.stale,...deltas]);
  if(continuing){for(const key of old.stale)stale.add(key);for(const key of changedDependencies(previous,project,r.basis))stale.add(key);}
  const revision=Math.max(r.revision,continuing?old.revision+Number(edit):0);
  need(Number.isSafeInteger(revision),'Appearance revision exceeds its supported range.');
  return {...project,sourceAppearance:{...r,revision,stale:[...stale].sort()}};
}
export function createSourceAppearance(project,source,observations=[]) {
  need(project.schema==='nivram/1'&&!own(project,'sourceAppearance'),'Capture needs a new optical source.');
  const record={version:1,revision:0,source,basis:{graph:project.graph,style:project.style},observations,stale:[]};
  validateAppearanceRecord(record);
  return {...clone(project),schema:'nivram/2',sourceAppearance:clone(record)};
}
export function legacyProjectCopy(project) {
  need(['nivram/1','nivram/2'].includes(project.schema),'Unsupported project schema.');
  const copy=clone(project); delete copy.sourceAppearance; copy.schema='nivram/1'; return copy;
}
function bytes(v,limit){
  let result;
  if(v instanceof ArrayBuffer)result=new Uint8Array(v);
  else if(ArrayBuffer.isView(v))result=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
  else throw Error('Select the local source or evidence file.');
  need(result.length>0&&result.length<=limit,'Selected evidence exceeds its supported size.');
  return result.slice();
}
function readEvidence(v) {
  const data=bytes(v,2_000_000);
  const e=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
  keys(e,['schema','source','basis','observations']);
  need(e.schema==='nivram-source-evidence/1','Unsupported authored evidence schema.');
  validateAppearanceRecord({version:1,revision:0,source:e.source,basis:e.basis,observations:e.observations,stale:[]});
  return e;
}
export function projectWithAuthoredEvidence(project,evidenceBytes) {
  const e=readEvidence(evidenceBytes);
  need(same(e.basis,{graph:project.graph,style:project.style}),'Authored evidence graph or paint settings differ.');
  if(project.schema==='nivram/1')return createSourceAppearance(project,e.source,e.observations);
  const r=validateAppearanceRecord(project.sourceAppearance);
  need(!r.stale.length&&same(r.basis,e.basis)&&sameFrame(r.source,e.source),'The authored file does not bind this original frame or unedited graph.');
  need(!r.authoredSource||same(r.authoredSource,e.source),'Existing authored provenance differs.');
  const merged=new Map(r.observations.map(o=>[o.id,o]));
  for(const o of e.observations){
    need(!merged.has(o.id)||same(o,merged.get(o.id)),'Conflicting observation ID; original evidence retained.');merged.set(o.id,o);
  }
  const next={...clone(project),sourceAppearance:{...clone(r),authoredSource:clone(e.source),observations:clone([...merged.values()])}};
  if(!same(r,next.sourceAppearance))next.sourceAppearance.revision++;
  validateAppearanceRecord(next.sourceAppearance);return next;
}
const evidenceKey=p=>stable({graph:p.graph,style:p.style,appearance:p.sourceAppearance});
export async function verifySourceAppearance(project,{sourceBytes,evidenceBytes}) {
  const e=readEvidence(evidenceBytes); const source=bytes(sourceBytes,20*1024*1024);
  const r=validateAppearanceRecord(project.sourceAppearance);
  need(!r.stale.length&&same(r.basis,e.basis)&&same(r.basis,{graph:project.graph,style:project.style})&&same(r.authoredSource??r.source,e.source),'Source or graph evidence does not bind this revision.');
  const indexed=new Map(r.observations.map(o=>[o.id,o]));
  for(const o of e.observations)need(indexed.has(o.id)&&same(indexed.get(o.id),o),'Authored observation differs from document.');
  const bound=r.observations.filter(o=>o.status==='bound');
  need(bound.length>0&&same(bound.map(o=>o.id).sort(),e.observations.filter(o=>o.status==='bound').map(o=>o.id).sort()),'Missing independent evidence for a bound observation.');
  need(source.length>=33&&[137,80,78,71,13,10,26,10].every((v,i)=>source[i]===v),'Invalid original PNG signature.');
  const dv=new DataView(source.buffer,source.byteOffset,source.byteLength);
  need(dv.getUint32(8)===13&&dv.getUint32(12)===0x49484452&&dv.getUint32(16)===r.source.width&&dv.getUint32(20)===r.source.height,'Original PNG dimensions differ from the evidence.');
  const verifiedRevision=evidenceKey(project);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',source)),v=>v.toString(16).padStart(2,'0')).join('');
  need(digest===r.source.sha256&&digest===e.source.sha256,'Selected original source SHA-256 differs.');
  need(evidenceKey(project)===verifiedRevision,'The document changed during source verification.');
  const handle=Object.freeze({});handles.set(handle,verifiedRevision);return handle;
}
export function sourceAppearanceStatus(project,trust=null) {
  const blocked=reason=>({eligible:false,reason,frame:null,observations:[],source:null});
  try {
    if(project.schema!=='nivram/2'||!project.sourceAppearance)return blocked('No source appearance record.');
    const r=validateAppearanceRecord(project.sourceAppearance),s=r.authoredSource??r.source;
    if(r.stale.length||!same(r.basis,{graph:project.graph,style:project.style}))return blocked('Source appearance is stale after a graph or style edit.');
    if(!handles.has(trust)||handles.get(trust)!==evidenceKey(project))return blocked('Select the original PNG and independent authored evidence for this revision.');
    if(!['opaque-white','transparent'].includes(s.background))return blocked('Source background or alpha is unverified.');
    const roles=r.observations.filter(o=>o.status==='bound');
    const required=new Set();
    const connected=new Set(project.graph.bonds.flatMap(b=>[b.begin,b.end]));
    for(const atom of project.graph.atoms){
      const positive=['H','Li','Na','K','Rb','Cs'].includes(atom.symbol)&&atom.charge===1;
      const negative=['F','Cl','Br','I'].includes(atom.symbol)&&atom.charge===-1;
      if(atom.isotope||atom.explicitHs||atom.mapNum||atom.radicals||atom.chiralTag||atom.aromatic||
          (!atom.noImplicit&&(connected.has(atom.id)||!(positive||negative))))
        return blocked('The source renderer cannot verify all atom labels or hydrogen semantics.');
      required.add('element:'+atom.id);if(atom.charge)required.add('charge:'+atom.id);
    }
    for(const bond of project.graph.bonds){
      if(bond.order!==1||bond.direction||bond.stereo||bond.stereoAtoms?.length)return blocked('Source bond depiction is unsupported.');
      required.add('bond:'+bond.id);
    }
    const ink=roles.filter(o=>o.role!=='bond').map(o=>o.bounds);
    for(let i=0;i<ink.length;i++)for(let j=i+1;j<ink.length;j++){
      if(ink[i][0]<ink[j][2]&&ink[j][0]<ink[i][2]&&ink[i][1]<ink[j][3]&&ink[j][1]<ink[i][3])
        return blocked('Overlapping roles have ambiguous source correspondence.');
    }
    if(!required.size)return blocked('An empty drawing has no source appearance.');
    for(const o of roles){
      if(!required.delete(o.role+':'+(o.atomId??o.bondId)))return blocked('Ambiguous or duplicated graph-role correspondence.');
      if(!o.paint)return blocked('Source paint is unverified.');
      if(o.role==='bond'){
        if(!o.segment||!o.strokeWidth||o.lineCap!=='butt')return blocked('Authored bond placement or stroke is unverified.');
      }else if(!o.origin||o.origin[1]!==o.baseline||!o.emSize||!o.fontId)return blocked('Source typeface, size or baseline is unverified.');
    }
    if(required.size)return blocked('Source appearance has incomplete role or charge placement evidence.');
    return {eligible:true,reason:'Externally bound observations; surface verification required.',frame:clone(s.crop),source:clone(s),observations:clone(roles)};
  }catch(error){return blocked(error.message);}
}