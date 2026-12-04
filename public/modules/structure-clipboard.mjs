import {PROJECT_SCHEMA,validateProject} from './document.mjs';
import {deleteEntities} from './edit-commands.mjs';
import {parseRecordJson} from './three-d-record.mjs';

// Clipboard v1 is the graph-only subset of a nivram/1 project, in plain text.
// Keep the source bond order: tetrahedral tags depend on neighbor order.
const MAX_BYTES=1024*1024;
function checkSize(text){
  if(typeof text!=='string'||text.length>MAX_BYTES||new TextEncoder().encode(text).length>MAX_BYTES)
    throw new Error('Use a structure no larger than 1 MiB.');
}

function clipboardInput(text){
  checkSize(text);
  if(text.trimStart().startsWith('{'))return {graph:readStructure(text)};
  const lines=text.trimEnd().split(/\r\n?|\n/);
  if(!/V(?:2000|3000)\s*$/.test(lines[3]??'')||lines.at(-1)!=='M  END'||
     lines.slice(0,-1).some(line=>/^M  END\s*$/.test(line)))
    throw new Error('Paste one nivraM selection or one complete 2D MOL block.');
  return {mol:text};
}

function checkStereo(graph){
  const neighbors=new Map(graph.atoms.map(a=>[a.id,new Set()]));
  for(const b of graph.bonds){
    neighbors.get(b.begin).add(b.end);
    neighbors.get(b.end).add(b.begin);
  }
  for(const b of graph.bonds){
    if(b.stereoAtoms===null)throw new Error('Invalid double-bond references.');
    const refs=b.stereoAtoms??[];
    if((b.stereo||refs.length)&&b.order!==2)throw new Error('Invalid double-bond annotation.');
    if(b.stereo>1&&!refs.length)throw new Error('Missing double-bond references.');
    if(!refs.length)continue;
    const [left,right]=refs;
    if(left===right||left===b.end||right===b.begin||
       !neighbors.get(b.begin).has(left)||!neighbors.get(b.end).has(right))
      throw new Error('Invalid double-bond references.');
  }
}

export function readStructure(text){
  checkSize(text);
  let project;
  try{project=parseRecordJson(text,MAX_BYTES);}
  catch{throw new Error('Copy a nivraM selection or a MOL block first.');}
  if(!project||project.schema!==PROJECT_SCHEMA||Object.keys(project).sort().join(',')!=='graph,schema')
    throw new Error('Unsupported clipboard structure. Use Open for a full project.');
  const {graph}=validateProject(project);
  if(!graph.atoms.length)throw new Error('The copied structure is empty.');
  checkStereo(graph);
  return graph;
}

export function copyStructure(graph,{atoms,bonds}){
  const keep=new Set(atoms),chosen=new Set(bonds);
  const selectedBonds=graph.bonds.filter(b=>chosen.has(b.id));
  if(selectedBonds.length!==chosen.size)throw new Error('Select the structure again.');
  // A bond selected by itself represents its two endpoints. Once atoms are
  // selected, only bonds inside that atom set belong to the copy.
  if(!keep.size)for(const b of selectedBonds){keep.add(b.begin);keep.add(b.end);}
  if(!keep.size)throw new Error('Select atoms or a bond to copy.');
  const removed=graph.atoms.filter(a=>!keep.has(a.id)).map(a=>a.id);
  if(graph.atoms.length-removed.length!==keep.size)throw new Error('Select the structure again.');
  const cut=new Set();
  for(const b of graph.bonds){
    if(keep.has(b.begin)!==keep.has(b.end))cut.add(keep.has(b.begin)?b.begin:b.end);
  }
  const fragment=deleteEntities(graph,{atomIds:removed}).graph;
  let omittedStereo=graph.atoms.some(a=>cut.has(a.id)&&a.chiralTag)||
    graph.bonds.some(b=>keep.has(b.begin)&&!keep.has(b.end)&&[1,2,6].includes(b.direction));
  const original=new Map(graph.bonds.map(b=>[b.id,b]));
  const affectedDouble=new Set();
  for(const b of graph.bonds){
    if(b.order===2&&(cut.has(b.begin)||cut.has(b.end))){
      affectedDouble.add(b.begin);
      affectedDouble.add(b.end);
    }
  }
  for(const b of fragment.bonds){
    const previous=original.get(b.id);
    const changedDouble=b.order===2&&(cut.has(b.begin)||cut.has(b.end));
    if(changedDouble&&(previous.stereo||previous.stereoAtoms?.length)){
      b.stereo=0;
      b.stereoAtoms=[];
      omittedStereo=true;
    }
    // Wedges describe their narrow end. Slash directions on neighboring
    // single bonds can otherwise recreate a configuration lost at the cut.
    if(([1,2,6].includes(b.direction)&&cut.has(b.begin))||
       (b.direction===5&&changedDouble)||
       ([3,4].includes(b.direction)&&(affectedDouble.has(b.begin)||affectedDouble.has(b.end)))){
      b.direction=0;
      omittedStereo=true;
    }
  }
  const text=JSON.stringify({schema:PROJECT_SCHEMA,graph:fragment});
  readStructure(text);
  return {text,omittedStereo,atomCount:fragment.atoms.length};
}

export function initializeStructureCommands({document:doc,canvas,getSnapshot,getSelection,setSelection,
  isSelect,isBusy,getPasteTarget,insert,convertMol,notify}){
  const button=id=>doc.getElementById(id);
  let reading=false,epoch=0;
  const blocked=()=>isBusy()||!!doc.querySelector('dialog[open]');
  function focused(event){
    const target=doc.activeElement;
    return !event.defaultPrevented&&!event.isComposing&&isSelect()&&!blocked()&&
      (target===canvas||target?.matches('[data-tool="select"]'))&&
      !event.target.isContentEditable&&!event.target.closest?.('input,textarea,select,[contenteditable],dialog');
  }
  function refresh(){
    const selection=getSelection();
    button('select-all-button').disabled=isBusy();
    button('copy-structure-button').disabled=isBusy()||!(selection.atoms.length||selection.bonds.length);
    button('copy-mol-button').disabled=button('copy-structure-button').disabled;
    button('paste-structure-button').disabled=isBusy()||reading;
  }
  function selectAll(){
    if(blocked())return;
    const {graph}=getSnapshot().document;
    setSelection(graph.atoms.map(a=>a.id),graph.bonds.map(b=>b.id));
    canvas.focus();
  }
  async function copy(data,asMol=false){
    try{
      const source=getSnapshot();
      const fragment=copyStructure(source.document.graph,getSelection());
      const text=asMol?await convertMol(readStructure(fragment.text),source):fragment.text;
      if(data)data.setData('text/plain',text);
      else{
        try{await navigator.clipboard.writeText(text);}
        catch{throw new Error('Clipboard write unavailable. Focus the drawing and press Ctrl+C.');}
      }
      const count=fragment.atomCount;
      notify('Copied '+count+(count===1?' atom.':' atoms.')+
        (fragment.omittedStereo?' Omitted stereo annotations affected by the cut.':''),fragment.omittedStereo);
    }catch(error){notify(error.message,true);}
  }
  async function paste(data){
    if(reading||blocked())return;
    const source=getSnapshot(),ticket=++epoch;
    reading=true;refresh();
    try{
      // Freeze the drawing position before a clipboard prompt or MOL conversion.
      const target=getPasteTarget();
      let text;
      if(data)text=data.getData('text/plain');
      else{
        try{text=await navigator.clipboard.readText();}
        catch{throw new Error('Clipboard read unavailable. Focus the drawing and press Ctrl+V.');}
      }
      if(ticket!==epoch)return;
      if(blocked()||getSnapshot().revision!==source.revision||(!data&&doc.activeElement!==canvas))
        throw new Error('The drawing or focus changed. Paste again.');
      await insert(clipboardInput(text),source,target);
    }catch(error){if(ticket===epoch)notify(error.message,true);}
    finally{if(ticket===epoch){reading=false;refresh();}}
  }
  function cancel(){epoch++;reading=false;refresh();}
  doc.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&reading)cancel();
    if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||
       event.key.toLowerCase()!=='a'||!focused(event))return;
    event.preventDefault();
    selectAll();
  });
  // Native copy/paste events carry the user-authorized data transfer even on
  // WebView hosts where the asynchronous clipboard API is unavailable.
  doc.addEventListener('copy',event=>{
    if(!focused(event)||!event.clipboardData)return;
    event.preventDefault();
    void copy(event.clipboardData);
  });
  doc.addEventListener('paste',event=>{
    const data=event.clipboardData;
    if(!focused(event)||!data||data.files?.length||Array.from(data.items||[]).some(i=>i.kind==='file'))return;
    if(!Array.from(data.types).includes('text/plain'))return;
    event.preventDefault();
    void paste(data);
  });
  button('select-all-button').onclick=selectAll;
  button('copy-structure-button').onclick=()=>{canvas.focus();void copy();};
  button('copy-mol-button').onclick=()=>{canvas.focus();void copy(null,true);};
  button('paste-structure-button').onclick=()=>{canvas.focus();void paste();};
  refresh();
  return {refresh,cancel};
}
