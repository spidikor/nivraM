/** Intrinsic source-frame output. Only the verified record supplies placement and paint.
 * Graph data supplies label text and bond identity. No image pixels enter the art.
 */
import {sourceAppearanceStatus} from './source-appearance.mjs';
import {estimatePeakBytes,MAX_MEMORY_BYTES} from './export.mjs';
import {runtimeVersion,stampPng} from './png-metadata.mjs';
import {snapshotCoordinates} from './png-coordinates.mjs';

const MAX_SVG_BYTES=8_000_000;
const FACE=/^Arial-Regular:[0-9a-f]{64}$/;
const PAINT=/^#[0-9a-fA-F]{6}$/;
const NS='http://www.w3.org/2000/svg';
const unavailable=reason=>{throw new Error('Source-size export unavailable: '+reason);};
const check=(condition,reason)=>{if(!condition)unavailable(reason);};
const finiteArray=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite);
const cancel=signal=>signal?.throwIfAborted();
let encoding=false;

function graphRoles(graph){
  const roleMap=new Map();
  const key=(id,role)=>JSON.stringify([id,role]);
  for(const atom of graph.atoms){
    // sourceAppearanceStatus admits only chemically unambiguous label roles.
    roleMap.set(key(atom.id,'element'),atom.symbol);
    if(atom.charge){
      const magnitude=Math.abs(atom.charge);
      roleMap.set(key(atom.id,'charge'),(magnitude===1?'':String(magnitude))+(atom.charge>0?'+':'−'));
    }
  }
  for(const bond of graph.bonds){
    check(bond.order===1 && !(bond.stereo||bond.direction||bond.stereoAtoms?.length),'the bond depiction is outside this profile.');
    roleMap.set(key(bond.id,'bond'),null);
  }
  return roleMap;
}

function prepareRoles(project,status){
  const expected=graphRoles(project.graph);
  const roles=[];
  for(const row of status.observations){
    check(row.status==='bound' && ['bond','charge','element'].includes(row.role),'an observation lacks an attributable role.');
    const id=row.role==='bond'?row.bondId:row.atomId;
    const key=JSON.stringify([id,row.role]);
    check(expected.has(key),'duplicated or unresolved graph role.');
    check(PAINT.test(row.paint),'original opaque role paint is unknown.');
    const label=expected.get(key);
    expected.delete(key);
    if(row.role==='bond'){
      check(finiteArray(row.segment,4)&&Number.isFinite(row.strokeWidth)&&row.strokeWidth>0&&row.lineCap==='butt',
        'the source bond needs verified endpoints, width, and butt caps.');
    }else{
      check(FACE.test(row.fontId)&&finiteArray(row.origin,2)&&row.origin[1]===row.baseline&&Number.isFinite(row.emSize)&&row.emSize>0,
        'the exact local font, baseline, origin, and size are required.');
    }
    roles.push({row,label});
  }
  check(!expected.size&&roles.length,'a graph label, charge, or bond has no source binding.');
  return roles;
}

async function loadGlyphs(roles,{token='',signal}){
  const byFont=new Map();
  for(const {row,label} of roles){
    if(label===null)continue;
    if(!byFont.has(row.fontId))byFont.set(row.fontId,new Set());
    for(const char of label)byFont.get(row.fontId).add(char);
  }
  const faces=new Map();
  for(const [fontId,chars] of byFont){
    const characters=[...chars].sort().join('');
    const response=await fetch('/api/source-glyph-outlines',{method:'POST',signal,
      headers:{'Content-Type':'application/json','X-Nivram-Token':token},body:JSON.stringify({fontId,characters})});
    const data=await response.json();
    if(!response.ok)unavailable(data.error||'local graph outlines unavailable.');
    check(data.schema==='nivram-source-outlines/1'&&data.fontId===fontId&&Number.isInteger(data.unitsPerEm)&&data.unitsPerEm>=16&&data.unitsPerEm<=16384,
      'the local outline face could not be verified.');
    for(const char of chars){
      const g=data.glyphs?.[char];
      check(g&&typeof g.path==='string'&&g.path.length<=100_000&&/^[MLQZ0-9 .-]+$/.test(g.path)&&g.path.startsWith('M')&&g.path.endsWith('Z')&&
        finiteArray(g.bounds,4)&&Number.isFinite(g.advance)&&g.advance>0,'the local outline is unsupported.');
    }
    faces.set(fontId,data);
  }
  return faces;
}

// This is the conservative design-unit box, including off-curve controls.
function checkBounds(box,row,width,height){
  check(finiteArray(box,4)&&box[0]>=0&&box[1]>=0&&box[2]<=width&&box[3]<=height&&box[0]<box[2]&&box[1]<box[3],
    'graph-generated geometry would reach beyond the measured crop.');
  // Compare painted bounds at the pixel grid. Antialiasing and exterior control
  // points can change measured support by a pixel; this is a guard, not a score.
  const pixels=[Math.floor(box[0]),Math.floor(box[1]),Math.ceil(box[2]),Math.ceil(box[3])];
  check(finiteArray(row.bounds,4)&&pixels.every((value,i)=>Math.abs(value-row.bounds[i])<=1),
    'graph-generated placement disagrees with the attributed region.');
}

function glyphArtwork(row,label,face,width,height){
  const scale=row.emSize/face.unitsPerEm, baseline=row.baseline;
  let x=row.origin[0];
  const box=[Infinity,Infinity,-Infinity,-Infinity], paths=[];
  for(const char of label){
    const glyph=face.glyphs[char], [left,bottom,right,top]=glyph.bounds;
    box[0]=Math.min(box[0],x+scale*left);
    box[1]=Math.min(box[1],baseline-scale*top);
    box[2]=Math.max(box[2],x+scale*right);
    box[3]=Math.max(box[3],baseline-scale*bottom);
    paths.push(`<path d="${glyph.path}" fill="${row.paint}" transform="translate(${x} ${baseline}) scale(${scale} ${-scale})"/>`);
    x+=glyph.advance*scale;
  }
  checkBounds(box,row,width,height);
  return paths.join('');
}

function bondArtwork(row,width,height){
  const [x1,y1,x2,y2]=row.segment;
  const length=Math.hypot(x2-x1,y2-y1);
  check(length>0,'the verified bond segment has zero length.');
  const dx=row.strokeWidth*Math.abs(y2-y1)/(2*length),dy=row.strokeWidth*Math.abs(x2-x1)/(2*length);
  checkBounds([Math.min(x1,x2)-dx,Math.min(y1,y2)-dy,Math.max(x1,x2)+dx,Math.max(y1,y2)+dy],row,width,height);
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${row.paint}" stroke-width="${row.strokeWidth}" stroke-linecap="butt"/>`;
}

/** Builds a chemical SVG in crop-local y-down coordinates. This alone establishes no fidelity. */
export async function sourceSizeScene(project,{trust=null,signal,token=''}={}){
  cancel(signal);
  const status=sourceAppearanceStatus(project,trust);
  check(status.eligible,status.reason||'attributable source bindings are missing.');
  const [, ,width,height]=status.frame;
  check(estimatePeakBytes(width,height)<=MAX_MEMORY_BYTES,'the measured crop exceeds the raster budget.');
  const background=status.source.background;
  check(['opaque-white','transparent'].includes(background),'the original background or alpha profile is unsupported.');
  const roles=prepareRoles(project,status);
  const faces=await loadGlyphs(roles,{signal,token});
  cancel(signal);
  let size=0;
  const fragments=[];
  for(const {row,label} of roles){
    const part=label===null?bondArtwork(row,width,height):glyphArtwork(row,label,faces.get(row.fontId),width,height);
    size+=part.length;
    check(size<=MAX_SVG_BYTES-1024,'the vector output exceeds its size limit.');
    fragments.push(part);
  }
  const backdrop=background==='opaque-white'?`<rect width="${width}" height="${height}" fill="#FFFFFF"/>`:'';
  const svg=`<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" color-interpolation="sRGB">${backdrop}${fragments.join('')}</svg>`;
  const profile={id:'nivram-source-vectors/1',geometry:'crop-local-y-down',colorSpace:'srgb',background,
    glyphLayout:'unhinted-design-units-hmtx-no-kerning',rasterizer:globalThis.navigator?.userAgent??'unavailable'};
  return {svg,width,height,profile};
}

/** Returns the browser-reported scale of the displayed image content box.
 * CSS layout and a reported ratio alone do not verify physical screen pixels.
 */
export function sourceInspectionScale(cssWidth,cssHeight,sourceWidth,sourceHeight,devicePixelRatio){
  if(![cssWidth,cssHeight,sourceWidth,sourceHeight,devicePixelRatio].every(n=>Number.isFinite(n)&&n>0))return null;
  return {x:cssWidth*devicePixelRatio/sourceWidth,y:cssHeight*devicePixelRatio/sourceHeight,physicalVerified:false};
}

export async function exportSourceSize(project,format,options={}){
  check(['png','svg'].includes(format),'select source-size SVG or PNG.');
  const {signal,removeChemistryMetadata=false,includeMetadataVariants=false}=options;
  check(typeof removeChemistryMetadata==='boolean','the PNG metadata choice is invalid.');
  check(typeof includeMetadataVariants==='boolean','the PNG metadata variant choice is invalid.');
  // Snapshot metadata before any asynchronous font reads, just like the graph labels.
  const graphJson=format==='png'?snapshotCoordinates(project.graph):null;
  const scene=await sourceSizeScene(project,options);
  const {width,height,profile,svg}=scene;
  const blob=new Blob([svg],{type:'image/svg+xml'});
  if(format==='svg')return {blob,width,height,profile};
  check(!encoding,'another source-size PNG is encoding.');
  check(estimatePeakBytes(width,height,{sourceCharacters:svg.length})<=MAX_MEMORY_BYTES,'the measured crop exceeds the raster memory budget.');
  encoding=true;
  let canvas,url,image;
  try{
    cancel(signal);
    canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{colorSpace:'srgb'});
    check(ctx&&canvas.width===width&&canvas.height===height,'the source-size canvas could not be allocated.');
    image=new Image();
    url=URL.createObjectURL(blob);
    image.src=url;
    await image.decode();
    cancel(signal);
    check(image.naturalWidth===width&&image.naturalHeight===height,'the rasterizer changed the source frame.');
    ctx.drawImage(image,0,0);
    const encoded=await new Promise((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(new Error('Source-size PNG encoding failed.')),'image/png'));
    cancel(signal);
    const version=await runtimeVersion();
    const result=await stampPng(encoded,{graphJson,version,removeChemistryMetadata});
    cancel(signal);
    if(!includeMetadataVariants)return {blob:result,width,height,profile};
    const withoutCoordinates=removeChemistryMetadata?result:
      await stampPng(encoded,{graphJson,version,removeChemistryMetadata:true});
    cancel(signal);
    return {blob:result,withoutCoordinates,width,height,profile};
  }finally{
    if(canvas){canvas.width=1;canvas.height=1;}
    image?.removeAttribute('src');if(url)URL.revokeObjectURL(url);
    encoding=false;
  }
}
