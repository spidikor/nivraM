import {legacyProjectCopy,projectWithAuthoredEvidence,verifySourceAppearance,sourceAppearanceStatus} from './source-appearance.mjs';
import {exportSourceSize} from './source-size-export.mjs';
import {downloadBlob} from './export.mjs';

function base64(bytes){
  const parts=[];
  for(let i=0;i<bytes.length;i+=32768)parts.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
  return btoa(parts.join(''));
}

export function mountSourceAppearanceControls({editor,token,getName,notify}){
  const $=id=>document.getElementById(id), panel=$('source-appearance-panel');
  const status=$('source-appearance-status'), preview=$('source-preview-dialog'), img=$('source-preview-image');
  const original=$('source-original'), evidence=$('source-evidence'), attest=$('source-attest');
  const native=()=>window.pywebview?.api;
  let verified=null,job=null,previewUrl=null,lastRevision=editor.getSnapshot().revision;
  function closePreview(){
    if(preview.open)preview.close();
    if(previewUrl)URL.revokeObjectURL(previewUrl);
    previewUrl=null;img.removeAttribute('src');
  }
  function clear(){
    job?.abort();job=null;verified=null;closePreview();
  }
  function refresh(message){
    const project=editor.getSnapshot().document;
    const appearance=project.sourceAppearance;
    panel.hidden=project.schema!=='nivram/2';
    $('export-button').textContent=panel.hidden?'Export PNG':'Export requested-width PNG';
    $('export-svg-button').textContent=panel.hidden?'Export SVG artwork':'Export requested-width SVG';
    if(panel.hidden)return;
    const bound=sourceAppearanceStatus(project,verified?.trust);
    const eligible=Boolean(verified&&bound.eligible);
    const [, ,w,h]=appearance.source.crop;
    status.textContent=message||(eligible?'Original crop verified at '+w+' × '+h+' pixels.':
      'Appearance unverified. '+bound.reason+' Original crop: '+w+' × '+h+' pixels.');
    for(const id of ['source-png','source-svg','source-preview'])$(id).disabled=!eligible||Boolean(job);
    $('source-verify').disabled=Boolean(job)||!attest.checked||!original.files.length||
      !evidence.files.length||typeof native()?.verify_source_raster!=='function';
    $('source-legacy').disabled=Boolean(job);
  }
  function resetFiles(){original.value='';evidence.value='';attest.checked=false;}
  function cancel(){clear();resetFiles();refresh();}
  function active(task,revision){
    if(task.signal.aborted||job!==task||editor.getSnapshot().revision!==revision)throw new Error('Verification expired. Review the current drawing again.');
  }
  for(const input of [original,evidence,attest])input.addEventListener('change',()=>{clear();refresh();});
  editor.subscribe(({revision})=>{
    if(revision!==lastRevision){lastRevision=revision;cancel();}else refresh();
  });
  window.addEventListener('pywebviewready',()=>refresh());
  window.addEventListener('nivram-close-review',cancel);
  window.addEventListener('nivram-document-opening',cancel);
  $('source-verify').onclick=async()=>{
    clear();
    const task=new AbortController();job=task;
    const {document:project,revision}=editor.getSnapshot();
    try{
      if(!attest.checked||!native()?.verify_source_raster)throw new Error('The local Windows verifier and independent evidence are required.');
      const src=original.files[0],proof=evidence.files[0];
      if(!src||src.size>20*1024*1024||!proof||proof.size>2000000)throw new Error('Select a PNG up to 20 MiB and evidence up to 2 MB.');
      refresh('Checking the original crop and chemical vector artwork…');
      const [sourceBytes,evidenceBytes]=await Promise.all([src,proof].map(async f=>new Uint8Array(await f.arrayBuffer())));
      const paired=projectWithAuthoredEvidence(project,evidenceBytes);
      const trust=await verifySourceAppearance(paired,{sourceBytes,evidenceBytes});
      const bound=sourceAppearanceStatus(paired,trust);
      if(!bound.eligible)throw new Error(bound.reason);
      active(task,revision);
      const options={trust,token,signal:task.signal};
      const png=await exportSourceSize(paired,'png',{...options,includeMetadataVariants:true});
      const svg=await exportSourceSize(paired,'svg',options);
      active(task,revision);
      const pngBytes=new Uint8Array(await png.blob.arrayBuffer());
      const receipt=await native().verify_source_raster(base64(sourceBytes),base64(pngBytes),bound.source.sha256,bound.frame,bound.source.background,token);
      active(task,revision);
      if(!receipt?.identical||receipt.sha256!==bound.source.sha256||JSON.stringify(receipt.crop)!==JSON.stringify(bound.frame)||
         receipt.width!==png.width||receipt.height!==png.height||receipt.comparedPixels!==png.width*png.height||receipt.channels!=='RGBA8'||
         svg.width!==png.width||svg.height!==png.height)throw new Error('Chemical vector artwork differs from the original crop at its recorded origin.');
      editor.setSourceAppearance(paired,revision);
      verified={trust,png,svg};
      job=null;refresh();
    }catch(error){if(job===task){job=null;refresh('Appearance unverified. '+error.message);}}
  };
  for(const format of ['png','svg']){
    $('source-'+format).onclick=()=>{
      if(!verified||!sourceAppearanceStatus(editor.getSnapshot().document,verified.trust).eligible)return;
      const blob=format==='png'&&$('remove-chemistry-metadata').checked?verified.png.withoutCoordinates:verified[format].blob;
      if(!blob){notify('The selected metadata variant is unavailable.',true);return;}
      downloadBlob(blob,getName()+'-source.'+format);
    };
  }
  $('source-preview').onclick=()=>{
    if(!verified||!sourceAppearanceStatus(editor.getSnapshot().document,verified.trust).eligible)return;
    closePreview();
    const {blob,width,height}=verified.png,dpr=window.devicePixelRatio||1;
    previewUrl=URL.createObjectURL(blob);img.src=previewUrl;
    Object.assign(img.style,{width:width/dpr+'px',height:height/dpr+'px',maxWidth:'none',display:'block'});
    $('source-preview-size').textContent=width+' × '+height+' source pixels. Display scale '+dpr+' device pixels per CSS pixel.';
    preview.showModal();
    const box=img.getBoundingClientRect();
    $('source-preview-size').textContent+=' Measured '+box.width+' × '+box.height+' CSS pixels. Native display alignment unverified.';
  };
  $('source-preview-close').onclick=closePreview;
  preview.addEventListener('close',()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;});
  $('source-legacy').onclick=async()=>{
    try{
      const project=legacyProjectCopy(editor.getSnapshot().document);
      if(native()?.save_legacy_copy){
        const result=await native().save_legacy_copy(project,token);
        if(result.status==='cancelled')return;
        if(result.status!=='saved')throw new Error(result.message||'Legacy copy could not be saved.');
        notify('Legacy copy saved.');
      }else{
        downloadBlob(new Blob([JSON.stringify(project,null,2)],{type:'application/json'}),getName()+'-legacy.nivram');
        notify('Legacy copy prepared for download.');
      }
    }catch(error){notify(error.message,true);}
  };
  refresh();
}
