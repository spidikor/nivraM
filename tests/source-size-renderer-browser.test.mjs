import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {productionEditor} from './editor-browser-fixture.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const python=process.env.NIVRAM_PYTHON??path.resolve(root,'../venv/Scripts/python.exe');

async function ownedBrowser(t){
  const {chromium}=createRequire(import.meta.url)('playwright');
  const server=await chromium.launchServer({headless:true,host:'127.0.0.1',
    ...(process.env.NIVRAM_BROWSER_EXECUTABLE?{executablePath:process.env.NIVRAM_BROWSER_EXECUTABLE}:{})});
  const child=server.process();
  let browser;
  t.after(async()=>{
    try{
      if(browser){for(const context of browser.contexts())await context.close();await browser.close();}
    }finally{
      const closing=server.close();
      const graceful=await Promise.race([closing.then(()=>true),delay(8000,false,{ref:false})]);
      if(!graceful)await server.kill();
      await closing;
      if(child.exitCode===null&&child.signalCode===null)await once(child,'exit');
      assert.ok(child.exitCode!==null||child.signalCode!==null,'Owned browser process must exit');
      t.diagnostic(`Owned headless browser PID ${child.pid} exited; graceful shutdown: ${graceful}.`);
    }
  });
  browser=await chromium.connect(server.wsEndpoint());return browser;
}

test('source-size chemical SVG and PNG retain the authored frame, absolute color, and alpha',{timeout:180000},async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'nivram-source-frame-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const run=spawnSync(python,['-B','-c',"import runpy,sys;sys.argv=['fixture',sys.argv[1]];runpy.run_path('tests/source_size_fixture.py',run_name='__main__')",dir],
    {cwd:root,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.ifError(run.error);assert.equal(run.status,0,run.stderr);
  const page=await productionEditor(t,{launchBrowser:ownedBrowser});
  for(const mode of ['opaque','transparent','connected']){
    const inputs=await Promise.all(['appearance.nivram','original.png','evidence.json','original-crop.png'].map(async name=>(await readFile(path.join(dir,mode,name))).toString('base64')));
    const report=await page.evaluate(async ([p,original,evidence,crop])=>{
      const {sourceSizeScene,exportSourceSize,sourceInspectionScale}=await import('/modules/source-size-export.mjs');
      const {validateProject}=await import('/modules/document.mjs');
      const {verifySourceAppearance}=await import('/modules/source-appearance.mjs');
      const decode=s=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0));
      const json=s=>JSON.parse(new TextDecoder().decode(decode(s)));
      const project=validateProject(json(p)), initial=JSON.stringify(project);
      const sourceBytes=decode(original),evidenceBytes=decode(evidence);
      const trust=await verifySourceAppearance(project,{sourceBytes,evidenceBytes});
      const token=document.querySelector('meta[name*="token"]').content;
      const options={trust,token};
      const scene=await sourceSizeScene(project,options);
      const svg=await exportSourceSize(project,'svg',options),png=await exportSourceSize(project,'png',{...options,includeMetadataVariants:true});
      async function raster(blob){
        const img=new Image(),url=URL.createObjectURL(blob);
        try{
          img.src=url;await img.decode();
          const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;
          const ctx=c.getContext('2d',{colorSpace:'srgb'});ctx.drawImage(img,0,0);
          return ctx.getImageData(0,0,c.width,c.height).data;
        }finally{URL.revokeObjectURL(url);}
      }
      const [a,b,oracle]=await Promise.all([raster(svg.blob),raster(png.blob),raster(new Blob([decode(crop)],{type:'image/png'}))]);
      const strippedPixels=await raster(png.withoutCoordinates);
      async function coordinateChunks(blob){
        const raw=await blob.arrayBuffer(),view=new DataView(raw),bytes=new Uint8Array(raw);
        let hits=0;
        for(let pos=8;pos+12<=bytes.length;){
          const size=view.getUint32(pos);
          if(view.getUint32(pos+4)===0x69545874){
            const text=bytes.subarray(pos+8,pos+8+size),end=text.indexOf(0);
            if(end>=0&&new TextDecoder().decode(text.subarray(0,end))==='nivraM Coordinates')hits++;
          }
          pos+=12+size;
        }
        return hits;
      }
      const metadata=await Promise.all([coordinateChunks(png.blob),coordinateChunks(png.withoutCoordinates)]);
      function mismatches(x,y){let n=0;for(let i=0;i<x.length;i+=4)if(x[i]!==y[i]||x[i+1]!==y[i+1]||x[i+2]!==y[i+2]||x[i+3]!==y[i+3])n++;return n;}
      const failures=[];
      const edited=structuredClone(project);edited.graph.atoms[0].charge=1;
      for(const [doc,opts] of [[project,{token}],[edited,options]]){
        try{await sourceSizeScene(doc,opts);failures.push('unexpected success');}catch(error){failures.push(error.message);}
      }
      const shifted=json(evidence),wrong=structuredClone(project);
      shifted.observations[1].origin[0]+=10;
      wrong.sourceAppearance.observations=structuredClone(shifted.observations);
      try{
        const bad=await verifySourceAppearance(wrong,{sourceBytes,evidenceBytes:new TextEncoder().encode(JSON.stringify(shifted))});
        await sourceSizeScene(wrong,{trust:bad,token});failures.push('unexpected success');
      }catch(error){failures.push(error.message);}
      return {size:[png.width,png.height],lengths:[a.length,b.length,oracle.length],parity:mismatches(a,b),svgOracle:mismatches(a,oracle),pngOracle:mismatches(b,oracle),
        metadata,strippedPixelDifference:mismatches(b,strippedPixels),corner:[...a.slice(0,4)],immutable:initial===JSON.stringify(project),failures,exact:scene.svg===await svg.blob.text(),
        safe:!/<(?:image|text|script)\b|href=|data:image|url\(/i.test(scene.svg),scale:sourceInspectionScale(156,426,312,852,2)};
    },inputs);
    const width=mode==='connected'?640:312;
    assert.deepEqual(report.size,[width,852]);
    assert.deepEqual(report.lengths,Array(3).fill(width*852*4));
    assert.equal(report.parity,0);assert.equal(report.svgOracle,0);assert.equal(report.pngOracle,0);
    assert.deepEqual(report.metadata,[1,0]);assert.equal(report.strippedPixelDifference,0);
    assert.deepEqual(report.corner,mode==='transparent'?[0,0,0,0]:[255,255,255,255]);
    assert.ok(report.immutable&&report.safe&&report.exact);
    assert.deepEqual(report.scale,{x:1,y:1,physicalVerified:false});
    assert.match(report.failures[0],/original PNG|evidence/i);assert.match(report.failures[1],/stale|revision/i);
    assert.match(report.failures[2],/placement disagrees/);
    t.diagnostic(JSON.stringify({mode,...report}));
  }
});
