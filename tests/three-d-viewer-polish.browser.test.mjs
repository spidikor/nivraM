import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {testBrowser} from './browser-session.mjs';
import {createSlowRotation} from '../public/modules/three-d-display.mjs';

test('Slow Rotate integrates 15 degrees per second of active animation',()=>{
  for(const hz of [30,60,120,144]){
    let tick,angle=0;
    const rotation=createSlowRotation({requestFrame:callback=>(tick=callback,1),cancelFrame:()=>{},
      step:radians=>angle+=radians,canRun:()=>true});
    assert(rotation.start());
    for(let i=0;i<=2*hz;i++)tick(1000*i/hz);
    assert(Math.abs(angle*180/Math.PI-30)<1e-9);
    tick(3600);
    assert(Math.abs(angle*180/Math.PI-31.5)<1e-9,'A suspended frame is capped at 100 ms');
    rotation.stop();
  }
});

function molecule(large){
  const atoms=large?Array.from({length:128},(_,i)=>[Math.cos(i*.4)*8,Math.sin(i*.4)*8,i*.15,'C']):
    [[0,0,0,'N'],[-1,.5,.3,'H'],[-1,-.5,-.4,'H'],[1.3,.3,.2,'C'],[2.5,-.1,-.3,'O']];
  const bonds=large?atoms.slice(1).map((_,i)=>[i+1,i+2]):[[1,2],[1,3],[1,4],[4,5]];
  const field=value=>String(value).padStart(3);
  return Buffer.from(['Viewer fixture',' '.repeat(20)+'3D','',
    field(atoms.length)+field(bonds.length)+'  0  0  0  0            999 V2000',
    ...atoms.map(([x,y,z,element])=>[x,y,z].map(v=>v.toFixed(4).padStart(10)).join('')+' '+element.padEnd(3)+' 0  0  0  0  0  0  0  0  0  0  0  0'),
    ...bonds.map(([a,b])=>field(a)+field(b)+'  1  0  0  0  0'),'M  END',''].join('\n'));
}
async function openViewer(browser,dpr){
  const page=await browser.newPage({viewport:{width:1280,height:800},deviceScaleFactor:dpr});
  const publicDir=new URL('../public/',import.meta.url);
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='http://localhost')return route.abort();
    if(url.pathname==='/api/status')return route.fulfill({json:{version:'viewer-test'}});
    const file=new URL('.'+(url.pathname==='/'?'/index.html':url.pathname),publicDir);
    if(!file.href.startsWith(publicDir.href))return route.abort();
    try{
      let body=await readFile(file);
      // Keep the production markup and styles. Mount only the 3D entrypoint.
      if(url.pathname==='/')body=body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
      await route.fulfill({body,contentType:file.pathname.endsWith('.mjs')?'text/javascript':file.pathname.endsWith('.css')?'text/css':'text/html'});
    }catch{await route.fulfill({status:404});}
  });
  await page.goto('http://localhost');
  await page.evaluate(async()=>{await import('/modules/supplied-3d-viewer.mjs');});
  await page.locator('#supplied-3d-open').click();
  return page;
}
async function loadModel(page,large=false){
  await page.locator('#supplied-3d-file').setInputFiles({name:'fixture.mol',mimeType:'chemical/x-mdl-molfile',buffer:molecule(large)});
  await page.waitForFunction(count=>document.querySelector('#supplied-3d-scene').getAttribute('aria-label').includes('Canonical source: '+count+' atoms'),large?128:5);
}
async function center(locator){
  const r=await locator.boundingBox();assert(r);return {x:r.x+r.width/2,y:r.y+r.height/2};
}
async function pixels(page,png){
  return page.evaluate(async bytes=>{
    const image=await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
    const context=new OffscreenCanvas(image.width,image.height).getContext('2d');
    context.drawImage(image,0,0);
    const rgba=context.getImageData(0,0,image.width,image.height).data;
    image.close();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',rgba)));
  },Array.from(png));
}
test('headless viewer keeps picking, orbit, vector density and dialog controls usable',async t=>{
  const browser=await testBrowser(t);
  for(const dpr of [1,1.25,2]){
    const page=await openViewer(browser,dpr);
    const dialog=page.locator('#supplied-3d-dialog'),scene=page.locator('#supplied-3d-scene');
    assert(await page.locator('#supplied-3d-close').evaluate(e=>document.activeElement===e));
    await page.keyboard.press('Tab');
    assert(await page.locator('#supplied-3d-generate').evaluate(e=>document.activeElement===e));
    assert.equal(await page.locator('#supplied-3d-rotate').isChecked(),false);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#supplied-3d-status').textContent!=='No supplied 3D file loaded.');
    assert(await page.locator('#supplied-3d-status').isVisible());
    await loadModel(page);
    const label=scene.locator('[data-atom="1"] text');
    assert.equal(await label.textContent(),'NH₂');
    for(const width of [1280,480,960]){
      await page.setViewportSize({width,height:width===480?540:800});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const m=await label.evaluate(e=>{
        const s=e.ownerSVGElement,ctm=s.getScreenCTM(),cs=getComputedStyle(e);
        const viewport=s.getBoundingClientRect(),dialog=s.closest('dialog');
        return {dpr:devicePixelRatio,size:parseFloat(cs.fontSize)*ctm.a,sx:ctm.a,sy:ctm.d,width:viewport.width,
          height:viewport.height,select:cs.userSelect,paint:cs.paintOrder,pixels:s.querySelectorAll('canvas,image').length,
          overflow:dialog.scrollWidth-dialog.clientWidth,round:getComputedStyle(s.querySelector('line')).strokeLinecap};
      });
      assert.equal(m.dpr,dpr);assert.equal(m.sx,m.sy);assert(m.size>=11.9);assert.equal(m.select,'none');
      assert.equal(m.pixels,0);assert.equal(m.round,'round');assert.match(m.paint,/stroke/);assert(m.overflow<=1);
      assert(m.width<=width&&m.height<=360);assert(m.width*m.height*dpr*dpr<1500000);
      await dialog.evaluate(e=>{e.scrollTop=0;});
      const action=await page.locator('#supplied-3d-generate').boundingBox(),box=await dialog.boundingBox();
      assert(action.y-box.y<85);assert(action.y+action.height<box.y+box.height);
      assert(await page.locator('#supplied-3d-status').isVisible());
      const summary=dialog.getByText('Generation limits',{exact:true});
      await summary.focus();await page.keyboard.press('Enter');
      assert(await summary.evaluate(e=>e.parentElement.open));
      await page.keyboard.press('Enter');assert.equal(await summary.evaluate(e=>e.parentElement.open),false);
    }
    await scene.scrollIntoViewIfNeeded();
    const orbitCheck=await scene.evaluate(svg=>{
      const atoms=[...svg.querySelectorAll('[data-atom]')];
      const lines=[...svg.querySelectorAll('line')];
      const center=atom=>{
        const circle=atom.querySelector('circle');
        return {x:circle.cx.baseVal.value,y:circle.cy.baseVal.value};
      };
      const closest=(x,y)=>atoms.slice().sort((a,b)=>
        Math.hypot(center(a).x-x,center(a).y-y)-Math.hypot(center(b).x-x,center(b).y-y))[0];
      const ends=lines.map(line=>[closest(line.x1.baseVal.value,line.y1.baseVal.value),
        closest(line.x2.baseVal.value,line.y2.baseVal.value)]);
      let checked=0,violations=0;
      for(let step=0;step<48;step++){
        for(const [i,line] of lines.entries()){
          if(+line.getAttribute('stroke-width')===0)continue;
          for(const [j,atom] of ends[i].entries()){
            const x=line.getAttribute('x'+(j+1)),y=line.getAttribute('y'+(j+1));
            const box=atom.querySelector('text').getBBox(),p=center(atom);
            if(Math.hypot(x-p.x,y-p.y)<13||
              (x>box.x-1&&x<box.x+box.width+1&&y>box.y-1&&y<box.y+box.height+1))violations++;
            checked++;
          }
        }
        svg.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
      }
      return {checked,violations};
    });
    assert(orbitCheck.checked>40);
    assert.equal(orbitCheck.violations,0,'Projected strokes must clear their endpoint labels during orbit');
    await page.locator('[data-3d-action="fit"]').click();
    await scene.scrollIntoViewIfNeeded();
    await scene.evaluate(s=>{
      window.atomClicks=[];s.addEventListener('click',e=>{const g=e.target.closest('[data-atom]');if(g)window.atomClicks.push(g.dataset.atom);});
    });
    await label.click();
    assert.deepEqual(await page.evaluate(()=>window.atomClicks),['1']);
    const start=await center(label),other=await center(scene.locator('[data-atom="4"] text'));
    const nitrogen=scene.locator('[data-atom="1"] circle');
    const position=()=>nitrogen.evaluate(e=>[e.cx.baseVal.value,e.cy.baseVal.value]);
    const before=await position();
    // A selection placed elsewhere in the dialog must survive viewport orbit.
    const selection=await page.evaluate(()=>{
      const range=document.createRange();range.selectNodeContents(document.querySelector('#supplied-3d-description'));
      const s=getSelection();s.removeAllRanges();s.addRange(range);return s.toString();
    });
    await page.mouse.move(start.x,start.y);await page.mouse.down();
    await page.mouse.move(other.x,other.y,{steps:8});
    const bounds=await scene.boundingBox();await page.mouse.move(bounds.x+6,bounds.y-8,{steps:4});await page.mouse.up();
    assert.notDeepEqual(await position(),before);
    assert.equal(await page.evaluate(()=>getSelection().toString()),selection);
    assert.deepEqual(await page.evaluate(()=>window.atomClicks),['1']);
    const after=await position();await page.mouse.move(start.x,start.y);assert.deepEqual(await position(),after);
    // A completed orbit ending on the original label must not activate it.
    const home=page.locator('[data-3d-action="fit"]');await home.click();await scene.scrollIntoViewIfNeeded();
    const origin=await center(label);await page.mouse.move(origin.x,origin.y);await page.mouse.down();
    await page.mouse.move(origin.x+20,origin.y);await page.mouse.move(origin.x,origin.y);await page.mouse.up();
    assert.deepEqual(await page.evaluate(()=>window.atomClicks),['1']);
    await page.mouse.down();await page.mouse.move(origin.x+18,origin.y);
    await scene.evaluate(s=>s.dispatchEvent(new PointerEvent('pointercancel',{pointerId:1,bubbles:true})));
    const cancelled=await position();await page.mouse.move(origin.x+39,origin.y);await page.mouse.up();assert.deepEqual(await position(),cancelled);
    await label.click();assert.deepEqual(await page.evaluate(()=>window.atomClicks),['1','1']);
    await scene.focus();const preKey=await position();await page.keyboard.press('ArrowRight');assert.notDeepEqual(await position(),preKey);
    // Real live-scene allowlist, rasterizer, metadata writer and download path.
    const output=page.waitForEvent('download',{timeout:6000});
    await page.locator('#supplied-3d-export-png').click();
    const download=await output;
    assert.equal(await download.failure(),null);
    const png=await readFile(await download.path());
    assert.equal(png.subarray(1,4).toString(),'PNG');assert.equal(png.readUInt32BE(16),1280);assert.equal(png.readUInt32BE(20),800);
    const recovered=await page.evaluate(async bytes=>{
      const {extractThreeDRecord,validateThreeDRecord}=await import('/modules/three-d-png.mjs');
      const record=await extractThreeDRecord(Uint8Array.from(bytes));
      await validateThreeDRecord(record);return record.molText;
    },Array.from(png));
    assert.equal(recovered,molecule(false).toString());
    if(dpr===1.25){
      await page.setViewportSize({width:480,height:540});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const compact=page.waitForEvent('download');
      await page.locator('#supplied-3d-export-png').click();
      const second=await readFile(await (await compact).path());
      assert.deepEqual(await pixels(page,second),await pixels(page,png),'PNG lettering and bonds use fixed export geometry');
      await page.setViewportSize({width:960,height:800});
    }
    await page.locator('#supplied-3d-file').setInputFiles({name:'invalid.mol',mimeType:'chemical/x-mdl-molfile',buffer:Buffer.from('bad input')});
    await page.waitForFunction(()=>document.querySelector('#supplied-3d-status').classList.contains('supplied-3d-error'));
    assert.match(await page.locator('#supplied-3d-status').textContent(),/Previous view is retained/);
    assert.equal(await label.textContent(),'NH₂');
    await loadModel(page,true);
    assert.equal(await scene.locator('circle').count(),128);assert.equal(await scene.locator('line').count(),127);
    const first=await scene.locator('g text').first().elementHandle();
    for(let i=0;i<5;i++)await page.locator('[data-3d-action="right"]').click();
    assert(await first.evaluate(e=>e.isConnected));
    await page.keyboard.press('Escape');assert.equal(await dialog.isVisible(),false);
    assert(await page.locator('#supplied-3d-open').evaluate(e=>document.activeElement===e));
    await page.close();
  }
});

test('an unrelated atom passes behind and in front of a crossing bond during orbit',async t=>{
  const browser=await testBrowser(t),page=await openViewer(browser,1.25);
  const mol=['Depth fixture',' '.repeat(20)+'3D','','  3  1  0  0  0  0            999 V2000',
    '   -2.0000    0.0000    1.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
    '    2.0000    0.0000    1.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
    '    0.0000    0.0000   -1.0000 O   0  0  0  0  0  0  0  0  0  0  0  0',
    '  1  2  1  0  0  0  0','M  END',''].join('\n');
  await page.locator('#supplied-3d-file').setInputFiles({name:'depth.mol',mimeType:'chemical/x-mdl-molfile',buffer:Buffer.from(mol)});
  const scene=page.locator('#supplied-3d-scene');
  await scene.locator('[data-atom="3"]').waitFor();
  const inFront=()=>scene.evaluate(svg=>{
    const line=svg.querySelector('line'),oxygen=svg.querySelector('[data-atom="3"]');
    return !!(line.compareDocumentPosition(oxygen)&Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(await inFront(),false);
  await scene.focus();
  for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
  assert.equal(await scene.locator('line').getAttribute('stroke-width'),'0');
  for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
  assert.equal(await scene.locator('line').getAttribute('stroke-width'),'3');
  assert.equal(await inFront(),true);
});
