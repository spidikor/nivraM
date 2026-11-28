import {legacyProjectCopy} from './source-appearance.mjs';
import {downloadBlob} from './export.mjs';

export function mountSourceAppearanceControls({editor,token,getName,notify}){
  const $=id=>document.getElementById(id);
  const panel=$('source-appearance-panel');
  const native=()=>window.pywebview?.api;
  function refresh(){
    panel.hidden=editor.getSnapshot().document.schema!=='nivram/2';
    $('export-button').textContent=panel.hidden?'Export PNG':'Export requested-width PNG';
    $('export-svg-button').textContent=panel.hidden?'Export SVG artwork':'Export requested-width SVG';
  }
  editor.subscribe(refresh);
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
