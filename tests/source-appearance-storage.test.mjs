import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateProject,createDocumentStore} from '../public/modules/document.mjs';
import {createSourceAppearance,projectWithAuthoredEvidence,verifySourceAppearance,sourceAppearanceStatus,legacyProjectCopy} from '../public/modules/source-appearance.mjs';
const fixture=JSON.parse(readFileSync(new URL('./source-appearance-storage-fixture.json',import.meta.url)));
const e=fixture.evidence;
const project=()=>validateProject({schema:'nivram/1',graph:e.basis.graph,style:e.basis.style});
const evidence=()=>Buffer.from(JSON.stringify(e));
const original=()=>Buffer.from(fixture.png,'base64');
const region={id:'region-01',role:'region',producer:'pixel bounds',bounds:[4,7,41,20],status:'observed',dependencies:[]};
const captured=()=>createSourceAppearance(project(),{...e.source,method:'image ingestion',background:'unknown'},[region]);
const paired=()=>projectWithAuthoredEvidence(captured(),evidence());
const admit=p=>verifySourceAppearance(p,{sourceBytes:original(),evidenceBytes:evidence()});
test('legacy files stay v1; optional source record and explicit legacy copy preserve/edit independently',()=>{
 const old=project(),p=captured(),q=validateProject(JSON.parse(JSON.stringify(p)));
 assert.equal(old.schema,'nivram/1');assert.equal(Object.hasOwn(old,'sourceAppearance'),false);
 assert.deepEqual(q,p);assert.deepEqual(q.graph,old.graph);assert.equal(sourceAppearanceStatus(q).eligible,false);
 const copy=legacyProjectCopy(q);assert.deepEqual(copy,old);copy.graph.atoms[0].x=99;assert.equal(q.graph.atoms[0].x,0);
 assert.throws(()=>validateProject({...old,sourceAppearance:p.sourceAppearance}));assert.throws(()=>validateProject({...old,schema:'nivram/2'}));
});
test('reopen has no trust; separate original and authored evidence grant only this immutable record',async()=>{
 const p=paired(),handle=await admit(p);
 assert.deepEqual(p.sourceAppearance.observations[0],region);assert.equal(p.sourceAppearance.source.background,'unknown');
 assert.equal(p.sourceAppearance.authoredSource.background,'opaque-white');assert.equal(p.sourceAppearance.observations.length,5);
 assert.equal(sourceAppearanceStatus(p,handle).eligible,true);
 assert.equal(sourceAppearanceStatus(p,{eligible:true}).eligible,false);
 assert.equal(sourceAppearanceStatus(JSON.parse(JSON.stringify(p))).eligible,false);
 assert.deepEqual(projectWithAuthoredEvidence(p,evidence()),p);
 const bytes=original();bytes[bytes.length-6]^=1;
 await assert.rejects(verifySourceAppearance(p,{sourceBytes:bytes,evidenceBytes:evidence()}),/SHA/);
 const e2=structuredClone(e);e2.observations[0].baseline=18;
 await assert.rejects(verifySourceAppearance(p,{sourceBytes:original(),evidenceBytes:Buffer.from(JSON.stringify(e2))}));
 const counterfeit=structuredClone(p);counterfeit.sourceAppearance.observations[1].emSize=9;
 assert.equal(sourceAppearanceStatus(counterfeit,handle).eligible,false);
});
test('stored stale lineage survives ordinary edits, undo/redo and recreating the same identifier',async()=>{
 const p=paired(),h=await admit(p),st=createDocumentStore(p);
 const edit=structuredClone(p);edit.graph.atoms[0].x+=2;
 let now=st.commit(edit).document;assert.deepEqual(now.sourceAppearance.stale,['atom:a']);assert.equal(now.sourceAppearance.revision,p.sourceAppearance.revision+1);
 assert.equal(sourceAppearanceStatus(now,h).eligible,false);
 const retained=structuredClone(now);retained.graph.atoms[0].x-=2;now=st.commit(retained).document;
 assert.deepEqual(now.sourceAppearance.stale,['atom:a']);
 st.commit(st.historyTarget(),{mode:'undo'});st.commit(st.historyTarget(),{mode:'undo'});
 assert.equal(sourceAppearanceStatus(st.getSnapshot().document,h).eligible,true);
 st.commit(st.historyTarget(true),{mode:'redo'});assert.equal(sourceAppearanceStatus(st.getSnapshot().document,h).eligible,false);
 st.commit(st.historyTarget(),{mode:'undo'});
 const deleted=structuredClone(p);deleted.graph.atoms.pop();st.commit(deleted);
 const added=structuredClone(st.getSnapshot().document);added.graph.atoms.push(structuredClone(e.basis.graph.atoms[1]));
 const fork=st.commit(added).document;assert.deepEqual(fork.sourceAppearance.stale,['atom:b','coverage']);
 assert.deepEqual(fork.sourceAppearance.observations,p.sourceAppearance.observations);assert.equal(st.historyState().canRedo,false);
 assert.equal(sourceAppearanceStatus(fork,h).eligible,false);
 assert.throws(()=>st.commit(p,{mode:'undo'}),/history entry/);
});
test('unchanged appearance during width/view changes; reloaded file does not inherit departing session invalidations',async()=>{
 const p=paired(),h=await admit(p),st=createDocumentStore(p);
 const wide=structuredClone(p);wide.export.width=350;st.commit(wide);assert.equal(sourceAppearanceStatus(st.getSnapshot().document,h).eligible,true);
 const recolor=structuredClone(wide);recolor.style.color=false;assert.deepEqual(st.commit(recolor).document.sourceAppearance.stale,['style']);
 const reopened=st.commit(p,{replaceDocument:true}).document;assert.deepEqual(reopened,p);
 assert.equal(sourceAppearanceStatus(reopened).eligible,false);
});
test('ordinary edits cannot drop or rewrite the original evidence; a deliberate replacement may change context',()=>{
 const p=paired(),st=createDocumentStore(p);
 assert.throws(()=>st.commit(legacyProjectCopy(p)),/cannot discard/);
 for(const mutate of [a=>a.observations.shift(),a=>a.observations[0].bounds[0]++,a=>a.source.method='other']){
   const q=structuredClone(p);mutate(q.sourceAppearance);assert.throws(()=>st.commit(q),/cannot/);
 }
 assert.deepEqual(st.getSnapshot().document,p);
 assert.equal(st.commit(legacyProjectCopy(p),{replaceDocument:true}).document.schema,'nivram/1');
});
test('appearance parser rejects malformed, unknown, stale or ambiguous associations and mismatch-proof replay',async()=>{
 for(const mutate of [
  r=>r.version=2,r=>r.source.width=1.5,r=>r.source.crop[2]=90,r=>r.source.sha256='x',r=>r.authoredSource=null,
  r=>r.observations.push(r.observations[0]),r=>r.observations[0].bounds=[0,0,-1,3],r=>r.observations[1].atomId='missing',
  r=>r.observations[1].dependencies=[],r=>r.observations[1].resource='file:///font',r=>r.stale=['atom:bogus'],
 ]){ const p=paired();mutate(p.sourceAppearance);assert.throws(()=>validateProject(p)); }
 const wrong=structuredClone(e);wrong.source.crop=[1,0,47,28];
 assert.throws(()=>projectWithAuthoredEvidence(captured(),Buffer.from(JSON.stringify(wrong))));
 const sparse=structuredClone(e);sparse.observations.pop();const data=Buffer.from(JSON.stringify(sparse));
 const p=projectWithAuthoredEvidence(project(),data);const h=await verifySourceAppearance(p,{sourceBytes:original(),evidenceBytes:data});assert.equal(sourceAppearanceStatus(p,h).eligible,false);
});
